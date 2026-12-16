import { applySpec, matchSpec } from './filter-specs.js'

const ANSI_ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/g
const FAILURE_MARKERS = [
  /\[exit code:\s*[1-9]\d*\]/i,
  /\b(error|fatal error|failed|failure|panic|exception)\b/i,
  /\b(tests? failed|build failed|compilation failed)\b/i,
]
export const DEFAULT_FILTER_PIPELINE = 'strip-ansi,compact-json,command-specs,command-smart,compact-table-gaps,truncate-long-lines,drop-progress,collapse-passing-tests,collapse-repeated-lines,collapse-repeated-blocks,collapse-blank-lines'
export const FILTER_METHODS = new Set(DEFAULT_FILTER_PIPELINE.split(','))

const PROGRESS_COMMANDS = /\b(npm|pnpm|yarn|bun|cargo|rustup|pip|pip3|uv|poetry|brew|apt|apt-get|dnf|pacman|gem|composer|docker|kubectl|helm|terraform|aws|rsync|curl|wget|ffmpeg|gradle|gradlew|mvn|make|cmake|ninja|go|dotnet|npx)\b/i
const PROGRESS_LINE = /^\s*(?:[-\\|/ ]+\s*)?(?:\d{1,3}%|download(?:ing)?\s+\S+\s+\d+(?:\.\d+)?%|progress\s*:?\s*\d+(?:\.\d+)?%)\s*$/i
const SPINNER_PROGRESS = /^\s*(?:\[?[-\\|/]\]?)\s+\S.*\d{1,3}\s*%\s*$/i
const WORK_PROGRESS = /\b(?:extracting|resolving|fetching|downloading|installing|building|compiling|unpacking|linking)\b[^\n]{0,80}\d{1,3}\s*%/i
const FAILURE_HINT = /(?:error|fatal|panic|exception|traceback|failed|exit code|warning)/i
const LONG_LINE_LIMIT = 500
const LONG_LINE_MIN_SAVINGS = 200
const LISTING_MIN_LINES = 60

function commandText(args = {}) {
  for (const key of ['command', 'cmd', 'script', 'commandLine']) {
    if (typeof args[key] === 'string') return args[key]
  }
  return ''
}

function hasFailure(text) {
  return FAILURE_MARKERS.some(pattern => pattern.test(text))
}

function testCommand(command) {
  return /(?:^|[;&|\s])(?:cargo\s+test|go\s+test|node\s+(?:--test|test\b)|pytest|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|vitest|jest|rspec|playwright)(?:\s|$)/i.test(command)
}

/** Failed test suites may be summarized only when stable failure records are present. */
export function canFilterFailedTestOutput(args, text) {
  const command = commandText(args)
  return testCommand(command) && /(?:^|\n)(?:\s*(?:FAIL|FAILED|✗|✖|\[FAIL\]|●)|.*\b(?:failed|failure|panic|assertionerror|expect\().*)/im.test(text)
}

/** Only grouped diagnostics with every rendered record preserved may pass through on failure. */
export function canFilterFailedDiagnostics(args, text) {
  const command = commandText(args)
  return /\b(?:ruff|eslint|golangci-lint|mypy|tsc|clippy|cargo\s+check|go\s+vet|build)\b/i.test(command) && groupDiagnostics(text) !== text
}

function compactJson(text) {
  try {
    return JSON.stringify(JSON.parse(text))
  } catch {
    return text
  }
}

function collapseRepeatedLines(lines) {
  const result = []
  let previous = null
  let repeats = 0
  for (const line of lines) {
    if (line.trim() && line === previous) {
      repeats++
      continue
    }
    if (repeats > 0) result.push('[x' + (repeats + 1) + ' identical lines]')
    repeats = 0
    result.push(line)
    previous = line.trim() ? line : null
  }
  if (repeats > 0) result.push('[x' + (repeats + 1) + ' identical lines]')
  return result
}

// Repeating 2-4 line cycles are common in CI and build logs: one timestamped block per
// iteration. Identical single lines are already handled, so cycles start at two lines.
// Cheap numeric fingerprint so non-repeating logs fail the block comparison without
// allocating sub-arrays or comparing long strings.
function lineFingerprint(line) {
  let hash = line.length
  for (let i = 0; i < line.length; i += 7) hash = (hash * 31 + line.charCodeAt(i)) | 0
  return hash
}

function collapseRepeatedBlocks(lines, minRepeats = 3, maxPeriod = 4) {
  const output = []
  const keys = lines.map(lineFingerprint)
  let index = 0
  while (index < lines.length) {
    let matched = false
    for (let period = 2; period <= maxPeriod && index + period * minRepeats <= lines.length; period++) {
      if (keys[index] !== keys[index + period]) continue
      const block = lines.slice(index, index + period)
      if (block.every(line => !line.trim())) break
      let repeats = 1
      while (index + period * (repeats + 1) <= lines.length) {
        const start = index + period * repeats
        let same = true
        for (let offset = 0; offset < period; offset++) {
          if (keys[start + offset] !== keys[index + offset] || lines[start + offset] !== lines[index + offset]) {
            same = false
            break
          }
        }
        if (!same) break
        repeats++
      }
      if (repeats >= minRepeats) {
        output.push(...block)
        output.push('[x' + repeats + ' repeated ' + period + '-line blocks]')
        index += period * repeats
        matched = true
        break
      }
    }
    if (!matched) {
      output.push(lines[index])
      index++
    }
  }
  return output
}

const FAILURE_LINE_HINT = /^\s*(?:✖|✗|×|✕|●|FAIL|FAILED|FATAL|panic:|not ok)/i

function summarizePassingTests(lines, command) {
  const isTestCommand = testCommand(command)
  if (!isTestCommand) return lines

  const passLine = /^(?:test[ ]+.+[ ]+[.][.][.][ ]+ok|test[ ].*[ ]+(?:PASSED|PASS|OK)(?:[ ]+\[[0-9]+%\])?|[✓✔√][ ]+.+|PASS[ ]+.+|ok[ ]+\S+[ ]+[0-9.]+s|.+[(][0-9]+([.][0-9]+)?(?:ms|s)[)]|.+::\S+[ ]+(?:PASSED|PASS|OK)(?:[ ]+\[\s*[0-9]+%\])?)$/i
  const retained = []
  let removed = 0
  for (const line of lines) {
    // A failing case may also carry a timing suffix; it must never be treated as a pass.
    if (FAILURE_LINE_HINT.test(line)) {
      retained.push(line)
      continue
    }
    if (passLine.test(line.trim())) removed++
    else retained.push(line)
  }
  if (removed) {
    const summary = '[' + removed + ' passing detail lines collapsed; rtk_recall for detail]'
    const summaryIndex = retained.findIndex(line => /(?:passed|tests [0-9]+|test result: ok|^ok .+ [0-9.]+s$)/i.test(line))
    retained.splice(summaryIndex < 0 ? retained.length : summaryIndex, 0, summary)
  }
  return retained
}

function compactGitDiff(text) {
  const output = []
  const changedFiles = new Set()
  const pending = []
  // Short context runs are cheaper to keep than to describe: only a run of three or
  // more unchanged lines is replaced by a marker.
  const flush = () => {
    if (pending.length >= 3) output.push(' ' + pending.length + ' unchanged diff lines omitted')
    else output.push(...pending)
    pending.length = 0
  }
  const lines = text.split('\n')
  // Combined (merge) diffs prefix every line with one column per parent, so the ordinary
  // context rule would delete real content. Leave them to the windowing stage instead.
  if (lines.some(line => line.startsWith('diff --cc ') || line.startsWith('diff --combined '))) return text
  if (!lines.some(line => line.startsWith('diff --git '))) return text
  for (const line of lines) {
    if (line.startsWith(' ')) { pending.push(line); continue }
    flush()
    if (line.startsWith('diff --git ')) {
      const file = line.split(' ').at(-1)?.replace(/^b\//, '')
      if (file) changedFiles.add(file)
    }
    output.push(line)
  }
  flush()
  return 'Git diff: ' + changedFiles.size + ' changed files\n' + output.join('\n')
}

function compactGitStatus(text) {
  const lines = text.split('\n').filter(Boolean)
  const present = (entries, label) => {
    const paths = entries.slice(0, 12).map(path => '  ' + path)
    if (entries.length > paths.length) paths.push('  ... ' + (entries.length - paths.length) + ' more paths; use rtk_recall for the full list')
    return label + ' (' + entries.length + '):\n' + paths.join('\n')
  }
  if (lines.some(line => /^(?:[ MADRCU?!][ MADRCU?!] )/.test(line))) {
    const groups = new Map()
    const branch = []
    for (const line of lines) {
      if (/^## /.test(line)) { branch.push(line); continue }
      const code = line.slice(0, 2)
      const path = line.slice(3)
      const label = code === '??' ? 'Untracked' : (code[0] !== ' ' ? 'Staged' : 'Working tree')
      const entries = groups.get(label) ?? []
      entries.push(path)
      groups.set(label, entries)
    }
    const output = [...branch]
    for (const [label, paths] of groups) output.push(present(paths, label))
    return output.join('\n')
  }
  if (!lines.some(line => /^On branch /.test(line)) || !lines.some(line => /^(?:Changes to be committed|Changes not staged for commit|Untracked files|Unmerged paths):$/.test(line))) return text
  const output = []
  const groups = new Map()
  let current = ''
  for (const line of lines) {
    if (/^(?:On branch |Your branch |You have unmerged paths\.|All conflicts fixed)/.test(line)) { output.push(line); continue }
    const heading = line.match(/^(Changes to be committed|Changes not staged for commit|Untracked files|Unmerged paths):$/)
    if (heading) { current = heading[1] === 'Unmerged paths' ? 'Unmerged' : heading[1]; if (!groups.has(current)) groups.set(current, []); continue }
    if (!current || !line.trim() || /^\s*\(use /.test(line)) continue
    groups.get(current).push(line.trim())
  }
  for (const [label, entries] of groups) if (entries.length) output.push(present(entries, label))
  return output.length > 1 ? output.join('\n') : text
}

function compactGitLog(text) {
  const lines = text.split('\n')
  if (!lines.some(line => /^commit [0-9a-f]{7,40}\b/i.test(line))) return text
  const output = []
  let subject = false
  for (const line of lines) {
    if (/^commit [0-9a-f]{7,40}\b/i.test(line)) { output.push(line); subject = true; continue }
    if (!subject || !line.trim() || /^\s*(?:Date|Merge):/.test(line)) continue
    if (/^\s*Author:/.test(line)) { output.push(line.trim()); continue }
    output.push(line.trim())
    subject = false
  }
  return output.join('\n')
}

function groupSearchMatches(text) {
  const groups = new Map()
  for (const line of text.split('\n')) {
    const match = line.match(/^(.+):(\d+):(.*)$/)
    if (!match) continue
    const file = match[1]
    const entries = groups.get(file) ?? []
    entries.push(match[2] + ': ' + match[3])
    groups.set(file, entries)
  }
  if (groups.size < 2) return text
  return [...groups].map(([file, entries]) => file + ' (' + entries.length + ' matches)\n' + entries.map(entry => '  ' + entry).join('\n')).join('\n')
}

/** GitHub Actions logs repeat a timestamp and group marker on every line. */
function compactCiLog(text) {
  const output = []
  for (const line of text.split('\n')) {
    const stripped = line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, '')
    if (/^##\[(?:endgroup|command|section|debug)\]/.test(stripped)) continue
    if (/^##\[group\]/.test(stripped)) { output.push(stripped.replace(/^##\[group\]/, '')); continue }
    if (!stripped.trim()) continue
    output.push(stripped)
  }
  return output.join('\n')
}

export function groupDiagnostics(text) {
  const groups = new Map()
  let currentFile = ''
  let recognized = 0
  let ignored = 0
  const summaries = []
  const messages = new Map()
  const add = (file, location, message) => {
    const entries = groups.get(file) ?? []
    entries.push(location + ' ' + message)
    groups.set(file, entries)
    const locations = messages.get(message) ?? []
    locations.push(file + ':' + location)
    messages.set(message, locations)
    recognized++
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const located = line.match(/^(.+):(\d+):(\d+):\s*(.*)$/)
    if (located) {
      const detail = located[4].match(/^([A-Z]+\d+)\s+(.*)$/i)
      add(located[1], located[2] + ':' + located[3], detail ? ' [' + detail[1] + ']: ' + detail[2] : located[4])
      currentFile = ''
      continue
    }
    const parenthesized = line.match(/^(.+)\((\d+),(\d+)\):\s*(warning|error|info)\s+([A-Z]+\d+):\s*(.*)$/i)
    if (parenthesized) {
      add(parenthesized[1], parenthesized[2] + ':' + parenthesized[3], parenthesized[4].toLowerCase() + ' [' + parenthesized[5] + ']: ' + parenthesized[6])
      currentFile = ''
      continue
    }
    const header = line.match(/^([^\s].*\.(?:c|cc|cpp|cs|go|h|hpp|java|js|jsx|kt|m|md|php|py|rb|rs|scala|sh|sql|ts|tsx|vue))\s*$/i)
    if (header) { currentFile = header[1]; continue }
    const nested = line.match(/^\s+(\d+):(\d+)\s+(warning|error|info)\s+([^\s]+)\s+(.*)$/i)
    if (nested && currentFile) {
      add(currentFile, nested[1] + ':' + nested[2], nested[3].toLowerCase() + ' [' + nested[4] + ']: ' + nested[5])
      continue
    }
    if (/^(?:Found \d+ (?:errors?|warnings?|diagnostics?)|\s*✖ \d+ problems?\b|\d+ (?:errors?|warnings?|diagnostics?) found)\b/i.test(line)) { summaries.push(line.trim()); continue }
    // Decoration around diagnostics (tool banners, progress) may be dropped; unexpected findings abort.
    if (/(?:^|\s)(?:error|warning|failed|panic|fatal)\b/i.test(line)) return text
    if (++ignored > 40) return text
  }
  if (recognized < 2 || groups.size < 2) return text
  // Repeated messages usually dominate; group by message unless per-file grouping is shorter.
  const heading = recognized + ' diagnostics'
  const perFile = [...groups].map(([file, entries]) => entries.length === 1
    ? '  ' + file + ':' + entries[0]
    : file + ' (' + entries.length + ')\n' + entries.map(entry => '  ' + entry).join('\n'))
  const byMessage = [...messages].map(([message, locations]) => message + ' (' + locations.length + ')\n  '
    + locations.slice(0, 8).join(', ') + (locations.length > 8 ? ', +' + (locations.length - 8) + ' more' : ''))
  const perFileBody = heading + '\n' + perFile.join('\n')
  const groupedBody = heading + '\n' + byMessage.join('\n')
  const chosen = groupedBody.length < perFileBody.length ? groupedBody : perFileBody
  return summaries.length ? chosen + '\n' + summaries.join('\n') : chosen
}

function compactAlignedTable(text, wanted) {
  const lines = text.split('\n')
  const headerIndex = lines.findIndex(line => /\S{2,}/.test(line) && wanted.header.test(line))
  if (headerIndex < 0) return text
  const split = line => line.trim().split(/\s{2,}/).map(value => value.trim())
  const headers = split(lines[headerIndex])
  const normalize = value => value.toLowerCase().replace(/s$/, '')
  const indices = wanted.columns.map(name => headers.findIndex(header => normalize(header) === normalize(name))).filter(index => index >= 0)
  if (indices.length < 3) return text
  const output = [indices.map(index => headers[index]).join('  ')]
  for (const line of lines.slice(headerIndex + 1)) {
    if (!line.trim() || /^[-= ]+$/.test(line)) continue
    const cells = split(line)
    if (cells.length !== headers.length) return text
    output.push(indices.map(index => cells[index]).join('  '))
  }
  return output.length > 1 ? output.join('\n') : text
}

function compactContainerTable(text, command) {
  if (/(?:--format|--json|\s-o\s+json|\s-o=json|\s-o\s+yaml)/i.test(command)) return text
  if (/\bdocker\s+(?:(?:compose\s+)?ps|container\s+ls)\b/i.test(command)) return compactAlignedTable(text, { header: /CONTAINER|NAME|SERVICE/i, columns: ['CONTAINER ID', 'NAME', 'SERVICE', 'STATUS', 'STATE', 'PORTS'] })
  if (/\bdocker\s+images\b/i.test(command)) return compactAlignedTable(text, { header: /REPOSITORY/i, columns: ['REPOSITORY', 'TAG', 'SIZE'] })
  if (/\bkubectl\s+get\s+pods?\b/i.test(command)) return compactAlignedTable(text, { header: /NAME\s+READY/i, columns: ['NAME', 'READY', 'STATUS', 'RESTARTS'] })
  if (/\b(?:docker\s+logs|kubectl\s+logs)\b/i.test(command)) return collapseRepeatedLines(text.split(/\r?\n/).slice(-200)).join('\n')
  return text
}

function summarizeListing(text) {
  const lines = text.split('\n').filter(Boolean)
  if (lines.length < LISTING_MIN_LINES) return text
  const extensions = new Map()
  for (const line of lines) {
    const name = line.trim().split(/[\\/]/).pop() ?? ''
    const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '[no extension]'
    extensions.set(extension, (extensions.get(extension) ?? 0) + 1)
  }
  const sampleEach = 12
  return ['[' + lines.length + ' rows; first/last ' + sampleEach + ' shown; rtk_recall for all]',
    ...lines.slice(0, sampleEach), '... ' + Math.max(0, lines.length - sampleEach * 2) + ' rows omitted ...', ...lines.slice(-sampleEach),
    'By extension: ' + [...extensions].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([extension, count]) => extension + ' ' + count).join(', ')].join('\n')
}

/** Cut very long single lines (minified bundles, embedded blobs) while keeping their head. */
function truncateLongLines(text, limit = LONG_LINE_LIMIT) {
  if (text.length <= limit) return text
  let removed = 0
  const output = text.split('\n').map(line => {
    // A diagnostic can be long (one-line JSON errors, minified stack frames); never cut it.
    if (line.length <= limit || FAILURE_HINT.test(line)) return line
    const dropped = line.length - limit
    removed += dropped
    return line.slice(0, limit) + ' ...[+' + dropped + ' chars]'
  })
  return removed >= LONG_LINE_MIN_SAVINGS ? output.join('\n') : text
}

// Count runs of two or more spaces that sit between non-space characters.
function countColumnGaps(line) {
  let gaps = 0
  let index = line.indexOf('  ')
  while (index >= 0) {
    const before = line.charCodeAt(index - 1)
    const after = line.charCodeAt(index + 2)
    if (before > 32 && after > 32) gaps++
    index = line.indexOf('  ', index + 2)
  }
  return gaps
}

/** Collapse column padding in table-like output; prose and single-column lines keep their shape. */
function compactTableGaps(text) {
  const lines = text.split('\n')
  if (lines.length < 3) return text
  const gaps = lines.map(countColumnGaps)
  let filled = 0
  let tabled = 0
  lines.forEach((line, index) => {
    if (!line.trim()) return
    filled++
    if (gaps[index] >= 2) tabled++
  })
  if (tabled < 3 || tabled * 2 < filled) return text
  return lines.map((line, index) => {
    if (gaps[index] < 2) return line
    const indentation = line.slice(0, line.length - line.trimStart().length)
    return indentation + line.trim().replace(/ {2,}/g, ' ')
  }).join('\n')
}

/** Turn one listening-port row into a compact "local remote state process" form. */
function parsePortRow(line) {
  const ss = line.match(/^\s*(?:LISTEN|ESTAB|UNCONN|SYN-SENT|TIME-WAIT|CLOSE-WAIT|FIN-WAIT-\d)\s+\d+\s+\d+\s+(\S+)\s+(\S+)(?:\s+users:\(\("([^"]+)"(?:,pid=(\d+))?)?/i)
  if (ss) {
    const [, local, peer, process, pid] = ss
    const who = process ? process + (pid ? ' pid=' + pid : '') : ''
    return (local + ' ' + peer + ' ' + who).replace(/\s+/g, ' ').trim()
  }
  const netstat = line.match(/^\s*(TCP|UDP)\s+(\S+)\s+(\S+)\s+([A-Z-]+)\s*(\d+)?\s*$/i)
  if (netstat) {
    const [, protocol, local, remote, state, pid] = netstat
    return protocol + ' ' + local + ' ' + remote + ' ' + state + (pid ? ' pid=' + pid : '')
  }
  return null
}

/** Port listings repeat queues, peer wildcards and fd numbers that carry no routing answer. */
function compactPortList(text) {
  const output = []
  let converted = 0
  for (const line of text.split('\n')) {
    const row = parsePortRow(line)
    if (row === null) { output.push(line); continue }
    converted++
    output.push(row)
  }
  return converted >= 3 ? output.join('\n') : text
}

/** Command-aware reductions. Returns the compacted text with the adapter that produced it. */
function commandSmart(text, command) {
  const wrap = (value, adapter) => (value === text ? null : { text: value, adapter })
  if (/git\s+status\b/i.test(command)) return wrap(compactGitStatus(text), 'git-status')
  if (/git\s+diff\b/i.test(command)) return wrap(compactGitDiff(text), 'git-diff')
  if (/git\s+log\b/i.test(command)) return wrap(compactGitLog(text), 'git-log')
  if (/\b(?:ruff|eslint|golangci-lint|mypy|tsc|clippy|cargo\s+check|go\s+vet)\b/i.test(command)) return wrap(groupDiagnostics(text), 'diagnostics')
  if (/\bgh\s+(?:run|workflow)\b/i.test(command)) return wrap(compactCiLog(text), 'ci-log')
  const container = compactContainerTable(text, command)
  if (container !== text) return { text: container, adapter: 'container-table' }
  if (/\brg\b.*(?:--json|--json-seq)|\bgrep\b.*(?:--null|-Z)/i.test(command)) return null
  if (/\b(?:ss|netstat|lsof)\b/i.test(command)) return wrap(compactPortList(text), 'port-list')
  if (/\b(?:rg|grep)\b/i.test(command)) return wrap(groupSearchMatches(text), 'search-group')
  if (/\b(?:ls|dir|tree|find|Get-ChildItem|gci)\b/i.test(command)) return wrap(summarizeListing(text), 'listing')
  return null
}

function isProgressLine(line) {
  return PROGRESS_LINE.test(line) || SPINNER_PROGRESS.test(line) || WORK_PROGRESS.test(line)
}

function dropProgressLines(text) {
  return text.split(/\r?\n/).filter(line => !isProgressLine(line)).join('\n')
}

/** Apply conservative, command-aware reductions. The caller keeps the raw text for recall. */
export function filterCommandOutput(toolName, args, text, pipeline = DEFAULT_FILTER_PIPELINE, options = {}) {
  if (typeof text !== 'string' || !text) return null
  const methods = Array.isArray(pipeline) ? pipeline : String(pipeline).split(',').map(name => name.trim())
  const command = commandText(args)
  const normalized = text.replace(/\r\n?/g, '\n')
  const safeFailureOutput = canFilterFailedTestOutput(args, text) || canFilterFailedDiagnostics(args, text)
  // The caller may allow failing output through when it proves every failure line survives.
  if (hasFailure(text) && !safeFailureOutput && options.allowFailure !== true) return null
  let result = normalized
  // CRLF to LF is itself a lossless reduction and is credited to its own adapter.
  let best = normalized === text ? { saved: 0, adapter: null } : { saved: text.length - normalized.length, adapter: 'newlines' }
  const apply = (adapter, next) => {
    if (typeof next !== 'string' || next.length >= result.length) return
    const saved = result.length - next.length
    result = next
    if (saved > best.saved) best = { saved, adapter }
  }
  const STRUCTURAL = new Set(['strip-ansi', 'compact-json', 'command-specs', 'command-smart'])
  for (const method of methods) {
    // Well above the output cap the window will discard the middle anyway; running the
    // remaining byte-shavers over megabytes of text only adds latency.
    if (options.budget && result.length > options.budget * 4 && !STRUCTURAL.has(method)) break
    if (method === 'strip-ansi') apply('strip-ansi', result.replace(ANSI_ESCAPE, ''))
    else if (method === 'compact-json') apply('compact-json', compactJson(result))
    else if (method === 'command-specs') {
      const spec = matchSpec(command)
      if (spec) apply(spec.name, applySpec(spec, result))
    } else if (method === 'command-smart') {
      const smart = commandSmart(result, command)
      if (smart) apply(smart.adapter, smart.text)
    } else if (method === 'compact-table-gaps') apply('table-gaps', compactTableGaps(result))
    else if (method === 'truncate-long-lines') apply('long-lines', truncateLongLines(result))
    else if (method === 'drop-progress' && PROGRESS_COMMANDS.test(command)) apply('drop-progress', dropProgressLines(result))
    else if (method === 'collapse-passing-tests') apply('passing-tests', summarizePassingTests(result.split(/\r?\n/), command).join('\n'))
    else if (method === 'collapse-repeated-lines') {
      if (!options.budget || result.length <= options.budget * 12) apply('repeats', collapseRepeatedLines(result.replace(/\r/g, '\n').split('\n')).join('\n'))
    }
    else if (method === 'collapse-repeated-blocks') {
      // Above a few times the output cap the window will discard most of the text anyway,
      // so the whole-file block scan is skipped to keep latency predictable.
      if (!options.budget || result.length <= options.budget * 4) apply('repeats-blocks', collapseRepeatedBlocks(result.split('\n')).join('\n'))
    }
    else if (method === 'collapse-blank-lines') apply('blank-lines', result.replace(/\n{3,}/g, '\n\n'))
  }
  result = result.trim()
  if (best.adapter === null || result.length >= text.length) return null
  return { text: result, adapter: best.adapter }
}
