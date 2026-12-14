const FAIL_MARKER = /\b(?:error|fatal|failed|failure|panic|exception)\b|\[exit code:\s*[1-9]\d*\]/i
const RECALL_MARKER = /\[rtk:\s*(\d+)\s+chars(?:,\s*(\d+)\s+bytes)?;/i
const MAX_PENDING_CALLS = 512

function emptyCommand(name) {
  return { name, calls: 0, largeOutputs: 0, compressed: 0, skippedFailures: 0, skippedCapacity: 0, inputBytes: 0, outputBytes: 0 }
}

function recordSchema(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('dsh-tokenkiller: invalid statistics projection')
  if (!Number.isSafeInteger(value.inheritedEventCount) || value.inheritedEventCount < 0) throw new TypeError('dsh-tokenkiller: invalid inherited event count')
  for (const key of ['calls', 'largeOutputs', 'compressed', 'skippedFailures', 'skippedCapacity', 'inputBytes', 'outputBytes']) {
    if (!Number.isSafeInteger(value[key]) || value[key] < 0) throw new TypeError('dsh-tokenkiller: invalid statistics counter ' + key)
  }
  if (!Array.isArray(value.commands) || !Array.isArray(value.pendingCalls)) throw new TypeError('dsh-tokenkiller: invalid statistics collections')
  return value
}

function viewSchema(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('dsh-tokenkiller: invalid statistics view')
  return value
}

function normalizeCategory(toolName, argsText) {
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
  return toolName.toLowerCase()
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

function updateCommand(commands, category, update) {
  const index = commands.findIndex(item => item.name === category)
  const previous = index < 0 ? emptyCommand(category) : commands[index]
  const next = { ...previous, ...update }
  if (index < 0) commands.push(next)
  else commands[index] = next
  return next
}

function finishResult(state, event, thresholdChars) {
  const message = event.data?.message
  const callId = message?.toolCallId
  if (typeof callId !== 'string') return state
  const pendingIndex = state.pendingCalls.findIndex(call => call.callId === callId)
  if (pendingIndex < 0) return state
  const pending = state.pendingCalls[pendingIndex]
  const text = textOf(message)
  const actualBytes = bytesOf(text)
  const marker = RECALL_MARKER.exec(text)
  const originalChars = marker ? Number(marker[1]) : Array.from(text).length
  const originalBytes = marker && marker[2] ? Number(marker[2]) : (marker ? originalChars * 4 : actualBytes)
  const isError = message.isError === true || event.data?.error !== undefined || FAIL_MARKER.test(text)
  const large = originalChars > thresholdChars
  const commandUpdate = {
    calls: 1,
    largeOutputs: large ? 1 : 0,
    compressed: marker ? 1 : 0,
    skippedFailures: large && isError && !marker ? 1 : 0,
    skippedCapacity: large && !marker && !isError ? 1 : 0,
    inputBytes: originalBytes,
    outputBytes: actualBytes,
  }
  const commands = state.commands.map(item => item.name === pending.category ? {
    ...item,
    calls: item.calls + commandUpdate.calls,
    largeOutputs: item.largeOutputs + commandUpdate.largeOutputs,
    compressed: item.compressed + commandUpdate.compressed,
    skippedFailures: item.skippedFailures + commandUpdate.skippedFailures,
    skippedCapacity: item.skippedCapacity + commandUpdate.skippedCapacity,
    inputBytes: item.inputBytes + commandUpdate.inputBytes,
    outputBytes: item.outputBytes + commandUpdate.outputBytes,
  } : item)
  if (!commands.some(item => item.name === pending.category)) commands.push({ ...emptyCommand(pending.category), ...commandUpdate })
  const pendingCalls = state.pendingCalls.slice()
  pendingCalls.splice(pendingIndex, 1)
  return {
    ...state,
    calls: state.calls + 1,
    largeOutputs: state.largeOutputs + commandUpdate.largeOutputs,
    compressed: state.compressed + commandUpdate.compressed,
    skippedFailures: state.skippedFailures + commandUpdate.skippedFailures,
    skippedCapacity: state.skippedCapacity + commandUpdate.skippedCapacity,
    inputBytes: state.inputBytes + originalBytes,
    outputBytes: state.outputBytes + actualBytes,
    commands,
    pendingCalls,
  }
}

export function createStatsProjection(thresholdChars = 8000) {
  return {
    key: 'tokenkillerStats',
    stateVersion: 100000 + Math.min(thresholdChars, 2147483647),
    stateSchema: { parse: recordSchema },
    init(_header, inheritedEventCount) {
      return {
        inheritedEventCount: Number(inheritedEventCount) || 0,
        calls: 0, largeOutputs: 0, compressed: 0, skippedFailures: 0, skippedCapacity: 0, inputBytes: 0, outputBytes: 0,
        commands: [], pendingCalls: [],
      }
    },
    apply(state, event) {
      if (event.seq < state.inheritedEventCount) return state
      if (event.type === 'tool/call' && isShellTool(event.data?.name)) {
        const pendingCalls = state.pendingCalls.filter(call => call.callId !== event.data.callId)
        pendingCalls.push({ callId: event.data.callId, category: normalizeCategory(event.data.name, event.data.arguments) })
        if (pendingCalls.length > MAX_PENDING_CALLS) pendingCalls.splice(0, pendingCalls.length - MAX_PENDING_CALLS)
        return { ...state, pendingCalls }
      }
      // PTC records nested shell calls as completed dispatch events instead of tool/call + tool/result.
      if (event.type === 'tool/ptc-dispatch' && isShellTool(event.data?.name)) {
        const dispatch = event.data
        const callId = dispatch.subCallId ?? dispatch.rootCallId
        if (typeof callId !== 'string') return state
        const pendingCalls = state.pendingCalls.filter(call => call.callId !== callId)
        pendingCalls.push({ callId, category: normalizeCategory(dispatch.name, dispatch.arguments) })
        const pendingState = { ...state, pendingCalls }
        return finishResult(pendingState, {
          data: {
            message: {
              toolCallId: callId,
              content: dispatch.content,
              isError: dispatch.isError === true,
            },
            error: dispatch.error,
          },
        }, thresholdChars)
      }
      if (event.type === 'tool/result') return finishResult(state, event, thresholdChars)
      return state
    },
    wire: {
      viewSchema: { parse: viewSchema },
      view(state) {
        const savedBytes = Math.max(0, state.inputBytes - state.outputBytes)
        return {
          calls: state.calls, largeOutputs: state.largeOutputs, compressed: state.compressed,
          skippedFailures: state.skippedFailures, skippedCapacity: state.skippedCapacity,
          inputBytes: state.inputBytes, outputBytes: state.outputBytes,
          estimatedBytesSaved: savedBytes, estimatedTokensSaved: Math.floor(savedBytes / 4),
          commands: state.commands.map(item => ({ ...item, estimatedBytesSaved: Math.max(0, item.inputBytes - item.outputBytes) }))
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
