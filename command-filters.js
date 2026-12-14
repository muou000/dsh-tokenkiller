const ANSI_ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/g
const FAILURE_MARKERS = [
  /\[exit code:\s*[1-9]\d*\]/i,
  /\b(error|fatal error|failed|failure|panic|exception)\b/i,
  /\b(tests? failed|build failed|compilation failed)\b/i,
]
export const DEFAULT_FILTER_PIPELINE = 'strip-ansi,compact-json,drop-progress,collapse-passing-tests,collapse-repeated-lines,collapse-blank-lines'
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
  const isTestCommand = /(?:^|[;&|\s])(?:cargo\s+test|go\s+test|pytest|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|vitest|jest)(?:\s|$)/i.test(command)
  if (!isTestCommand) return lines

  const passLine = /^(?:test[ ]+.+[ ]+[.][.][.][ ]+ok|test[ ].*[ ]+(?:PASSED|PASS|OK)|[✓✔√][ ]+.+|PASS[ ]+.+|.+[(][0-9]+([.][0-9]+)?(?:ms|s)[)])$/i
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

/** Apply conservative, command-aware reductions. The caller keeps the raw text for recall. */
export function filterCommandOutput(_toolName, args, text, pipeline = DEFAULT_FILTER_PIPELINE) {
  if (typeof text !== 'string' || !text) return null
  if (hasFailure(text)) return null

  const command = commandText(args)
  let result = text
  for (const method of pipeline) {
    if (method === 'strip-ansi') result = result.replace(ANSI_ESCAPE, '')
    else if (method === 'compact-json') result = compactJson(result)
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
