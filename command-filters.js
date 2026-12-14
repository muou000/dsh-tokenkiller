const ANSI_ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/g
const FAILURE_MARKERS = [
  /\[exit code:\s*[1-9]\d*\]/i,
  /\b(error|fatal error|failed|failure|panic|exception)\b/i,
  /\b(tests? failed|build failed|compilation failed)\b/i,
]
export const DEFAULT_FILTER_PIPELINE = 'strip-ansi,compact-json,command-smart,drop-progress,collapse-passing-tests,collapse-repeated-lines,collapse-blank-lines'
export const FILTER_METHODS = new Set(DEFAULT_FILTER_PIPELINE.split(','))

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
  return /(?:^|[;&|\s])(?:cargo\s+test|go\s+test|pytest|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|vitest|jest|rspec|playwright)(?:\s|$)/i.test(command)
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
    if (repeats > 0) result.push(`[${repeats + 1} identical lines; see rtk_recall for original output]`)
    repeats = 0
    result.push(line)
    previous = line.trim() ? line : null
  }
  if (repeats > 0) result.push(`[${repeats + 1} identical lines; see rtk_recall for original output]`)
  return result
}

function summarizePassingTests(lines, command) {
  const isTestCommand = testCommand(command)
  if (!isTestCommand) return lines

  const passLine = /^(?:test[ ]+.+[ ]+[.][.][.][ ]+ok|test[ ].*[ ]+(?:PASSED|PASS|OK)(?:[ ]+\[[0-9]+%\])?|[✓✔√][ ]+.+|PASS[ ]+.+|ok[ ]+\S+[ ]+[0-9.]+s|.+[(][0-9]+([.][0-9]+)?(?:ms|s)[)])$/i
  const retained = []
  let removed = 0
  for (const line of lines) {
    if (passLine.test(line.trim())) removed++
    else retained.push(line)
  }
  if (removed) {
    const summary = `[${removed} passing test detail lines collapsed; use rtk_recall to inspect]`
    const summaryIndex = retained.findIndex(line => /(?:passed|tests [0-9]+|test result: ok|^ok .+ [0-9.]+s$)/i.test(line))
    retained.splice(summaryIndex < 0 ? retained.length : summaryIndex, 0, summary)
  }
  return retained
}

function compactGitDiff(text) {
  const output = []
  const changedFiles = new Set()
  let context = 0
  const flush = () => {
    if (context > 0) output.push(' ' + context + ' unchanged diff lines omitted')
    context = 0
  }
  const lines = text.split('\n')
  if (!lines.some(line => line.startsWith('diff --git '))) return text
  for (const line of lines) {
    if (line.startsWith(' ')) { context++; continue }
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
  if (!lines.some(line => /^On branch /.test(line)) || !lines.some(line => /^(?:Changes to be committed|Changes not staged for commit|Untracked files):$/.test(line))) return text
  const output = []
  const groups = new Map()
  let current = ''
  for (const line of lines) {
    if (/^(?:On branch |Your branch )/.test(line)) { output.push(line); continue }
    const heading = line.match(/^(Changes to be committed|Changes not staged for commit|Untracked files):$/)
    if (heading) { current = heading[1]; if (!groups.has(current)) groups.set(current, []); continue }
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

function groupDiagnostics(text) {
  const groups = new Map()
  let currentFile = ''
  let recognized = 0
  const summaries = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const located = line.match(/^(.+):(\d+):(\d+):\s*(.*)$/)
    if (located) {
      const entries = groups.get(located[1]) ?? []
      const detail = located[4].match(/^([A-Z]+\d+)\s+(.*)$/i)
      entries.push(located[2] + ':' + located[3] + (detail ? ' [' + detail[1] + ']: ' + detail[2] : ': ' + located[4]))
      groups.set(located[1], entries)
      recognized++
      currentFile = ''
      continue
    }
    const parenthesized = line.match(/^(.+)\((\d+),(\d+)\):\s*(warning|error|info)\s+([A-Z]+\d+):\s*(.*)$/i)
    if (parenthesized) {
      const file = parenthesized[1]
      const entries = groups.get(file) ?? []
      entries.push(parenthesized[2] + ':' + parenthesized[3] + ' ' + parenthesized[4].toLowerCase() + ' [' + parenthesized[5] + ']: ' + parenthesized[6])
      groups.set(file, entries)
      recognized++
      currentFile = ''
      continue
    }
    const header = line.match(/^([^\s].*\.(?:c|cc|cpp|cs|go|h|hpp|java|js|jsx|kt|m|md|php|py|rb|rs|scala|sh|sql|ts|tsx|vue))\s*$/i)
    if (header) { currentFile = header[1]; continue }
    const nested = line.match(/^\s+(\d+):(\d+)\s+(warning|error|info)\s+([^\s]+)\s+(.*)$/i)
    if (nested && currentFile) {
      const entries = groups.get(currentFile) ?? []
      entries.push(nested[1] + ':' + nested[2] + ' ' + nested[3].toLowerCase() + ' [' + nested[4] + ']: ' + nested[5])
      groups.set(currentFile, entries)
      recognized++
      continue
    }
    if (/^(?:Found \d+ (?:errors?|warnings?|diagnostics?)|\s*✖ \d+ problems?\b|\d+ (?:errors?|warnings?|diagnostics?) found)\b/i.test(line)) { summaries.push(line.trim()); continue }
    return text
  }
  if (recognized < 2 || groups.size < 2) return text
  return [...groups].map(([file, entries]) => file + ' (' + entries.length + ' diagnostics)\n' + entries.map(entry => '  ' + entry).join('\n')).concat(summaries).join('\n')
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
  if (lines.length < 120) return text
  const extensions = new Map()
  for (const line of lines) {
    const name = line.trim().split(/[\\/]/).pop() ?? ''
    const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '[no extension]'
    extensions.set(extension, (extensions.get(extension) ?? 0) + 1)
  }
  const sampleEach = 12
  return ['[' + lines.length + ' listing rows; showing first and last ' + sampleEach + '; complete output available with rtk_recall]',
    ...lines.slice(0, sampleEach), '... ' + Math.max(0, lines.length - sampleEach * 2) + ' rows omitted ...', ...lines.slice(-sampleEach),
    'By extension: ' + [...extensions].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([extension, count]) => extension + ' ' + count).join(', ')].join('\n')
}

function commandSmart(text, command) {
  if (/git\s+status\b/i.test(command)) return compactGitStatus(text)
  if (/git\s+diff\b/i.test(command)) return compactGitDiff(text)
  if (/git\s+log\b/i.test(command)) return compactGitLog(text)
  if (/\b(?:ruff|eslint|golangci-lint|mypy|tsc|clippy|cargo\s+check|go\s+vet)\b/i.test(command)) return groupDiagnostics(text)
  const container = compactContainerTable(text, command)
  if (container !== text) return container
  if (/\brg\b.*(?:--json|--json-seq)|\bgrep\b.*(?:--null|-Z)/i.test(command)) return text
  if (/\b(?:rg|grep)\b/i.test(command)) return groupSearchMatches(text)
  if (/\b(?:ls|dir|tree|find)\b/i.test(command)) return summarizeListing(text)
  return text
}

/** Apply conservative, command-aware reductions. The caller keeps the raw text for recall. */
export function filterCommandOutput(_toolName, args, text, pipeline = DEFAULT_FILTER_PIPELINE) {
  if (typeof text !== 'string' || !text) return null
  const command = commandText(args)
  const safeFailureOutput = canFilterFailedTestOutput(args, text) || canFilterFailedDiagnostics(args, text)
  if (hasFailure(text) && !safeFailureOutput) return null
  let result = text
  for (const method of pipeline) {
    if (method === 'strip-ansi') result = result.replace(ANSI_ESCAPE, '')
    else if (method === 'compact-json') result = compactJson(result)
    else if (method === 'command-smart') result = commandSmart(result, command)
    else if (method === 'drop-progress' && /\b(npm|pnpm|yarn|bun|cargo|pip|docker|kubectl)\b/i.test(command)) {
      result = result.split(/\r?\n/).filter(line => !/^\s*(?:[-\\|/ ]+\s*)?(?:\d{1,3}%|download(?:ing)?\s+\S+\s+\d+(?:\.\d+)?%|progress\s*:?\s*\d+(?:\.\d+)?%)\s*$/i.test(line)).join('\n')
    } else if (method === 'collapse-passing-tests') {
      result = summarizePassingTests(result.split(/\r?\n/), command).join('\n')
    } else if (method === 'collapse-repeated-lines') {
      result = collapseRepeatedLines(result.replace(/\r/g, '\n').split('\n')).join('\n')
    } else if (method === 'collapse-blank-lines') {
      result = result.replace(/\n{3,}/g, '\n\n')
    }
  }
  result = result.trim()
  return result.length < text.length ? result : null
}
