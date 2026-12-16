const FAIL_MARKER = /\b(?:error|fatal|failed|failure|panic|exception)\b|\[exit code:\s*[1-9]\d*\]/i
const RECALL_MARKER = /\[rtk(?:\/[a-z0-9-]+)?:\s*(\d+)\s+chars(?:,\s*(\d+)\s+bytes)?;/i
const MAX_PENDING_CALLS = 512
// Use a separate range from every earlier checkpoint layout, even with a custom threshold.
const STATS_VERSION_BASE = 2 ** 36

const ZERO = {
  calls: 0, largeOutputs: 0, mediumOutputs: 0, compressed: 0, mediumCompressed: 0, skippedFailures: 0, skippedCapacity: 0,
  inputBytes: 0, outputBytes: 0, toolOutputBytesSaved: 0, modelContextBytesSaved: 0, ptcSelectionBytesSaved: 0,
}

function validCount(n) {
  return Number.isSafeInteger(n) && n >= 0
}

function recordSchema(value) {
  if (!validCount(value?.inheritedEventCount) || !Array.isArray(value.commands) || !Array.isArray(value.pendingCalls)
    || !Array.isArray(value.pendingPtc) || value.pendingPtc.length > MAX_PENDING_CALLS) {
    throw new TypeError('dsh-tokenkiller: invalid statistics projection')
  }
  for (const row of [value, ...value.commands]) {
    if (!Object.keys(ZERO).every(key => validCount(row[key]))) throw new TypeError('dsh-tokenkiller: invalid statistics counter')
  }
  for (const group of value.pendingPtc) {
    if (typeof group.rootCallId !== 'string' || !Array.isArray(group.items) || !group.items.every(item =>
      typeof item.category === 'string' && validCount(item.inputBytes) && validCount(item.outputBytes))) {
      throw new TypeError('dsh-tokenkiller: invalid PTC statistics')
    }
  }
  return value
}

function viewSchema(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('dsh-tokenkiller: invalid statistics view')
  return value
}

export function normalizeCategory(toolName, argsText) {
  let command = ''
  try {
    const args = typeof argsText === 'string' ? JSON.parse(argsText) : argsText
    for (const key of ['command', 'cmd', 'script', 'commandLine']) {
      if (typeof args?.[key] === 'string') { command = args[key]; break }
    }
  } catch { /* malformed arguments still receive a safe tool-only category */ }
  const patterns = [
    /\bgit\s+(status|diff|log|show|stash|branch|ls-tree)\b/i,
    /\bgh\s+(pr|issue|repo|run|release)\b/i,
    /\bcargo\s+(test|build|check|clippy|fmt)\b/i,
    /\bgo\s+(test|build|vet|fmt)\b/i,
    /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(test|build|lint|typecheck|check)\b/i,
    /\b(?:pytest|vitest|jest|ruff|eslint|mypy|tsc|golangci-lint)\b/i,
    /\b(?:rg|grep|find|ls|dir|tree|wc)\b/i,
    /\b(?:docker|kubectl|terraform|aws|dotnet|mvn|gradle)\s+[a-z][\w-]*\b/i,
  ]
  for (const pattern of patterns) {
    const match = command.match(pattern)
    if (match) return match[0].trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 48)
  }
  return fallbackCategory(toolName, command)
}

// Unrecognised commands still get a useful bucket: the executable plus its first
// subcommand, so statistics and discovery name the tool that produced the bytes.
function fallbackCategory(toolName, command) {
  const segment = (command.split(/[;&|\n]/)[0] ?? '').trim()
  if (!segment) return toolName.toLowerCase()
  const tokens = segment.split(/\s+/).filter(Boolean)
  const base = value => value.replace(/^["']|["']$/g, '').split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase()
  const head = base(tokens[0])
  const second = tokens[1] && !tokens[1].startsWith('-') ? base(tokens[1]) : ''
  return (second ? head + ' ' + second : head).slice(0, 48) || toolName.toLowerCase()
}

function isShellTool(name) {
  return name === 'bash' || name === 'pwsh'
}

function textOf(message) {
  return Array.isArray(message?.content) ? message.content.filter(block => block?.type === 'text').map(block => block.text).join('') : ''
}

function bytesOf(text) {
  return Buffer.byteLength(text, 'utf8')
}

function increment(target, delta) {
  for (const [key, value] of Object.entries(delta)) target[key] += value
}

// Only mutate fresh copies. The host can keep older snapshots and checkpoint mid-program.
function addMetrics(next, category, delta) {
  increment(next, delta)
  const index = next.commands.findIndex(item => item.name === category)
  const item = index < 0 ? { name: category, ...ZERO } : { ...next.commands[index] }
  increment(item, delta)
  if (index < 0) next.commands.push(item)
  else next.commands[index] = item
}

function recordResult(state, category, result, thresholdChars, adaptiveThreshold, rootCallId) {
  const text = textOf(result)
  const outputBytes = bytesOf(text)
  const match = RECALL_MARKER.exec(text)
  const chars = match && Number(match[1])
  const bytes = match && Number(match[2] ?? chars * 4)
  const marker = validCount(chars) && validCount(bytes) && bytes >= outputBytes && chars <= bytes && bytes <= chars * 4
  const originalChars = marker ? chars : Array.from(text).length
  const inputBytes = marker ? bytes : outputBytes
  // Thresholds are byte budgets, so classification uses bytes for both paths.
  const originalSize = marker ? bytes : outputBytes
  const isError = result.isError === true || FAIL_MARKER.test(text)
  const large = originalSize > thresholdChars
  const medium = !large && originalSize > adaptiveThreshold
  const toolOutputBytesSaved = Math.max(0, inputBytes - outputBytes)
  const next = { ...state, commands: state.commands.slice() }
  addMetrics(next, category, {
    calls: 1, largeOutputs: large ? 1 : 0, mediumOutputs: medium ? 1 : 0,
    compressed: marker ? 1 : 0, mediumCompressed: medium && marker ? 1 : 0,
    skippedFailures: large && isError && !marker ? 1 : 0,
    skippedCapacity: large && !marker && !isError ? 1 : 0,
    inputBytes, outputBytes, toolOutputBytesSaved,
    modelContextBytesSaved: rootCallId === undefined ? toolOutputBytesSaved : 0,
  })
  if (rootCallId === undefined) return next

  // Store only per-category sizes. Never copy shell output into a projection checkpoint.
  const pending = state.pendingPtc.slice()
  const index = pending.findIndex(group => group.rootCallId === rootCallId)
  const items = index < 0 ? [] : pending[index].items.slice()
  const i = items.findIndex(item => item.category === category)
  if (i < 0) items.push({ category, inputBytes, outputBytes })
  else items[i] = { category, inputBytes: items[i].inputBytes + inputBytes, outputBytes: items[i].outputBytes + outputBytes }
  if (index < 0) pending.push({ rootCallId, items })
  else pending[index] = { rootCallId, items }
  if (pending.length > MAX_PENDING_CALLS) pending.shift()
  next.pendingPtc = pending
  return next
}

function settlePtc(state, callId, message) {
  const index = state.pendingPtc.findIndex(group => group.rootCallId === callId)
  if (index < 0) return state
  const pendingPtc = state.pendingPtc.slice()
  const [{ items }] = pendingPtc.splice(index, 1)
  const next = { ...state, pendingPtc }
  // An interrupted program can discard all its output without selecting anything.
  if (message.isError) return next
  const outerBytes = bytesOf(textOf(message))
  const input = items.reduce((sum, item) => sum + item.inputBytes, 0)
  const output = items.reduce((sum, item) => sum + item.outputBytes, 0)
  const context = Math.max(0, input - outerBytes)
  const selection = Math.max(0, output - outerBytes)
  if (!context && !selection) return next

  // Count the outer response once. Split shared bytes proportionally, rounding cumulative
  // shares so the command rows sum exactly to the root's savings.
  next.commands = state.commands.slice()
  const compressed = input - output
  const extra = Math.max(0, outerBytes - output)
  let shown = 0
  let reduced = 0
  let allocatedSelection = 0
  let allocatedContext = 0
  for (const item of items) {
    shown += item.outputBytes
    reduced += item.inputBytes - item.outputBytes
    const selectionToDate = output ? Math.round(selection * (shown / output)) : 0
    // Extra text (e.g. other tool results) can offset some of the compression.
    const contextToDate = extra > 0 ? Math.round(context * (reduced / compressed)) : reduced + selectionToDate
    addMetrics(next, item.category, {
      modelContextBytesSaved: contextToDate - allocatedContext,
      ptcSelectionBytesSaved: selectionToDate - allocatedSelection,
    })
    allocatedContext = contextToDate
    allocatedSelection = selectionToDate
  }
  return next
}

export function createStatsProjection(thresholdChars = 8000, adaptiveThreshold = 2000) {
  return {
    key: 'tokenkillerStats',
    stateVersion: STATS_VERSION_BASE + Math.min(thresholdChars, 2147483647),
    stateSchema: { parse: recordSchema },
    init(_header, inheritedEventCount) {
      return {
        inheritedEventCount: Number(inheritedEventCount) || 0,
        ...ZERO,
        commands: [], pendingCalls: [], pendingPtc: [],
      }
    },
    apply(state, event) {
      if (event.seq < state.inheritedEventCount) return state
      if (event.type === 'step/end' && (state.pendingPtc.length || state.pendingCalls.length)) {
        return { ...state, pendingPtc: [], pendingCalls: [] }
      }
      if (event.type === 'tool/call' && isShellTool(event.data?.name)) {
        const pendingCalls = state.pendingCalls.filter(call => call.callId !== event.data.callId)
        pendingCalls.push({ callId: event.data.callId, category: normalizeCategory(event.data.name, event.data.arguments) })
        if (pendingCalls.length > MAX_PENDING_CALLS) pendingCalls.splice(0, pendingCalls.length - MAX_PENDING_CALLS)
        return { ...state, pendingCalls }
      }
      // PTC records nested shell calls as completed dispatch events instead of tool/call + tool/result.
      if (event.type === 'tool/ptc-dispatch' && isShellTool(event.data?.name)) {
        const dispatch = event.data
        const category = normalizeCategory(dispatch.name, dispatch.arguments)
        if (typeof dispatch.rootCallId !== 'string') return state
        return recordResult(state, category, dispatch, thresholdChars, adaptiveThreshold, dispatch.rootCallId)
      }
      if (event.type === 'tool/result' && event.surfaceOp === 'append') {
        const message = event.data.message
        const callId = message.source?.callId
        if (typeof callId !== 'string') return state
        const index = state.pendingCalls.findIndex(call => call.callId === callId)
        if (index >= 0) {
          const pendingCalls = state.pendingCalls.slice()
          const [pending] = pendingCalls.splice(index, 1)
          return recordResult({ ...state, pendingCalls }, pending.category, message, thresholdChars, adaptiveThreshold)
        }
        return settlePtc(state, callId, message)
      }
      return state
    },
    wire: {
      viewSchema: { parse: viewSchema },
      view(state) {
        const savedBytes = state.modelContextBytesSaved
        const unreduced = Math.max(0, state.largeOutputs + state.mediumOutputs - state.compressed)
        return {
          calls: state.calls, largeOutputs: state.largeOutputs, mediumOutputs: state.mediumOutputs, compressed: state.compressed,
          mediumCompressed: state.mediumCompressed, unreduced,
          skippedFailures: state.skippedFailures, skippedCapacity: state.skippedCapacity,
          inputBytes: state.inputBytes, outputBytes: state.outputBytes,
          toolOutputBytesSaved: state.toolOutputBytesSaved, modelContextBytesSaved: state.modelContextBytesSaved, ptcSelectionBytesSaved: state.ptcSelectionBytesSaved,
          estimatedBytesSaved: savedBytes, estimatedTokensSaved: Math.floor(savedBytes / 4),
          commands: state.commands.map(item => ({
            ...item,
            estimatedBytesSaved: item.modelContextBytesSaved,
            unreduced: Math.max(0, item.largeOutputs + item.mediumOutputs - item.compressed),
          }))
            .sort((a, b) => b.estimatedBytesSaved - a.estimatedBytesSaved),
        }
      },
      summary: true,
    },
  }
}

export function reduceStatsProjection(events, inheritedEventCount = 0) {
  const projection = createStatsProjection()
  let state = projection.init(undefined, inheritedEventCount)
  for (const event of events) state = projection.apply(state, event)
  return projection.wire.view(state)
}
