import { DEFAULT_FILTER_PIPELINE, FILTER_METHODS, filterCommandOutput } from './command-filters.js'

const DEFAULTS = {
  thresholdChars: 8000,
  maxOutputChars: 5000,
  maxStoredChars: 1000000,
  maxStoredResults: 100,
  recallPageChars: 20000,
  toolNames: 'bash,pwsh',
  filterPipeline: DEFAULT_FILTER_PIPELINE,
}

export const name = 'dsh-tokenkiller'
export const inject = ['tools']

const OMIT_MARKER = String.fromCharCode(10, 10) + '[... output omitted ...]' + String.fromCharCode(10, 10)
const TEXT_SCHEMA = { type: 'string' }
const COMMAND_STATS_SCHEMA = {
  type: 'object',
  properties: {
    command: TEXT_SCHEMA,
    calls: { type: 'integer' },
    largeOutputs: { type: 'integer' },
    compressed: { type: 'integer' },
    skippedFailures: { type: 'integer' },
    skippedCapacity: { type: 'integer' },
    inputBytes: { type: 'integer' },
    outputBytes: { type: 'integer' },
    estimatedBytesSaved: { type: 'integer' },
  },
  required: ['command', 'calls', 'largeOutputs', 'compressed', 'skippedFailures', 'skippedCapacity', 'inputBytes', 'outputBytes', 'estimatedBytesSaved'],
  additionalProperties: false,
}
const STATS_SCHEMA = {
  type: 'object',
  properties: {
    calls: { type: 'integer' }, compressed: { type: 'integer' }, originalBytes: { type: 'integer' }, outputBytes: { type: 'integer' },
    estimatedBytesSaved: { type: 'integer' }, estimatedTokensSaved: { type: 'integer' }, skippedFailures: { type: 'integer' },
    skippedCapacity: { type: 'integer' }, storedResults: { type: 'integer' }, commands: { type: 'array', items: COMMAND_STATS_SCHEMA },
  },
  required: ['calls', 'compressed', 'originalBytes', 'outputBytes', 'estimatedBytesSaved', 'estimatedTokensSaved', 'skippedFailures', 'skippedCapacity', 'storedResults', 'commands'],
  additionalProperties: false,
}
const MAX_TRACKED_AGENTS = 256
const MAX_TRACKED_COMMANDS = 100

function ownerOf(exec) {
  return exec.agent?.id ?? 'standalone'
}

function hasStructuredShellFailure(name, value) {
  if (name !== 'bash' && name !== 'pwsh') return false
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return value.kind === 'promoted'
    || (typeof value.exitCode === 'number' && value.exitCode !== 0)
    || (typeof value.signal === 'string' && value.signal.length > 0)
    || value.timedOut === true
    || value.aborted === true
    || (typeof value.stopped === 'string' && value.stopped.length > 0)
    || value.sandbox?.denied === true
    || value.sandbox?.runnerFailed === true
}

function assertConfig(config) {
  const resolved = { ...DEFAULTS, ...config }
  for (const key of ['thresholdChars', 'maxOutputChars', 'maxStoredChars', 'maxStoredResults', 'recallPageChars']) {
    if (!Number.isSafeInteger(resolved[key]) || resolved[key] < 0) {
      throw new TypeError(`dsh-tokenkiller: ${key} must be a non-negative safe integer`)
    }
  }
  if (resolved.thresholdChars < 512 || resolved.maxOutputChars < 256 || resolved.recallPageChars < 256) {
    throw new TypeError('dsh-tokenkiller: thresholdChars must be at least 512; maxOutputChars and recallPageChars must be at least 256')
  }
  if (resolved.maxOutputChars >= resolved.thresholdChars) {
    throw new TypeError('dsh-tokenkiller: maxOutputChars must be smaller than thresholdChars')
  }
  if (typeof resolved.toolNames !== 'string') throw new TypeError('dsh-tokenkiller: toolNames must be a comma-separated string')
  if (typeof resolved.filterPipeline !== 'string') throw new TypeError('dsh-tokenkiller: filterPipeline must be a comma-separated string')
  const pipelineMethods = resolved.filterPipeline.split(',').map(name => name.trim()).filter(Boolean)
  const unsupportedMethods = pipelineMethods.filter(name => !FILTER_METHODS.has(name))
  if (unsupportedMethods.length) throw new TypeError('dsh-tokenkiller: unsupported filter methods: ' + unsupportedMethods.join(', '))
  return {
    ...resolved,
    allowedTools: new Set(resolved.toolNames.split(',').map(name => name.trim().toLowerCase()).filter(Boolean)),
    pipelineMethods,
  }
}

function codePoints(text) {
  return Array.from(text)
}

function lineAwareHead(points, budget) {
  const end = Math.min(points.length, budget)
  const minimum = Math.floor(end * 0.65)
  for (let i = end - 1; i >= minimum; i--) {
    if (points[i] === String.fromCharCode(10)) return i + 1
  }
  return end
}

function lineAwareTail(points, budget) {
  const start = Math.max(0, points.length - budget)
  const maximum = Math.min(points.length, start + Math.floor(budget * 0.35))
  for (let i = start; i < maximum; i++) {
    if (points[i] === String.fromCharCode(10)) return i + 1
  }
  return start
}

/** Trim long text while retaining every non-text block and its order. */
export function compressContent(content, maxOutputChars, recallId, originalChars) {
  const total = content.reduce((sum, block) => sum + (block.type === 'text' ? codePoints(block.text).length : 0), 0)
  if (total <= maxOutputChars) return null

  const notice = String.fromCharCode(10, 10) + `[rtk: ${originalChars} chars; restore with rtk_recall id=${recallId}]` + String.fromCharCode(10, 10)
  const available = Math.max(0, maxOutputChars - codePoints(notice).length - codePoints(OMIT_MARKER).length)
  const points = codePoints(content.filter(block => block.type === 'text').map(block => block.text).join(''))
  const removeStart = lineAwareHead(points, Math.floor(available * 0.68))
  const removeEnd = lineAwareTail(points, available - Math.floor(available * 0.68))
  if (removeStart >= removeEnd) return null

  const output = []
  let consumed = 0
  let markerInserted = false
  for (const block of content) {
    if (block.type !== 'text') {
      output.push(block)
      continue
    }
    const blockPoints = codePoints(block.text)
    const start = consumed
    const end = start + blockPoints.length
    const headEnd = Math.min(blockPoints.length, Math.max(0, removeStart - start))
    const tailStart = Math.min(blockPoints.length, Math.max(0, removeEnd - start))
    const intersects = start < removeEnd && end > removeStart
    const marker = intersects && !markerInserted ? OMIT_MARKER + notice : ''
    if (marker) markerInserted = true
    const text = blockPoints.slice(0, headEnd).join('') + marker + blockPoints.slice(tailStart).join('')
    if (text.length > 0) output.push({ ...block, text })
    consumed = end
  }
  return markerInserted ? output : null
}

function renderJson(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

function registerJsonTool(ctx, definition) {
  const { resultSchema, ...tool } = definition
  ctx.tools.register({
    ...tool,
    output: { schema: resultSchema, render: (_args, value) => renderJson(value) },
  })
}

export function apply(ctx, rawConfig = {}) {
  const config = assertConfig(rawConfig)
  const originals = new Map()
  const stats = new Map()
  const instanceId = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  let nextId = 1
  let storedChars = 0

  const statsFor = owner => {
    let value = stats.get(owner)
    if (!value) {
      if (stats.size >= MAX_TRACKED_AGENTS) stats.delete(stats.keys().next().value)
      value = { calls: 0, compressed: 0, originalBytes: 0, outputBytes: 0, skippedFailures: 0, skippedCapacity: 0, commands: new Map() }
    }
    stats.delete(owner)
    stats.set(owner, value)
    return value
  }

  const commandStatsFor = (ownerStats, exec) => {
    const raw = ['command', 'cmd', 'script', 'commandLine'].map(key => exec.arguments?.[key]).find(value => typeof value === 'string') ?? ''
    const detected = raw.match(/\b(git|gh|cargo|go|npm|pnpm|yarn|bun|pytest|ruff|pip|python|docker|kubectl|terraform|aws|dotnet|mvn|gradle|rg|grep|find|ls)\b(?:\s+([a-z][\w-]*))?/i)
    const fallback = raw.trim().split(/\s+/, 1)[0].split(/[\\/]/).pop() ?? ''
    const key = detected ? (detected[1] + (detected[2] ? ' ' + detected[2] : '')).toLowerCase() : fallback.toLowerCase() || exec.name
    let value = ownerStats.commands.get(key)
    if (!value && ownerStats.commands.size >= MAX_TRACKED_COMMANDS) return ownerStats.commands.get('(other)') ?? (() => { const entry = { calls: 0, largeOutputs: 0, compressed: 0, skippedFailures: 0, skippedCapacity: 0, inputBytes: 0, outputBytes: 0 }; ownerStats.commands.set('(other)', entry); return entry })()
    if (!value) { value = { calls: 0, largeOutputs: 0, compressed: 0, skippedFailures: 0, skippedCapacity: 0, inputBytes: 0, outputBytes: 0 }; ownerStats.commands.set(key, value) }
    return value
  }

  const permitted = exec => {
    const name = exec.name.toLowerCase()
    return config.allowedTools.has('*') ? !name.startsWith('rtk_') : config.allowedTools.has(name)
  }

  const statsSnapshot = owner => {
    const current = statsFor(owner)
    const estimatedBytesSaved = Math.max(0, current.originalBytes - current.outputBytes)
    return {
      calls: current.calls, compressed: current.compressed, originalBytes: current.originalBytes, outputBytes: current.outputBytes,
      estimatedBytesSaved, estimatedTokensSaved: Math.floor(estimatedBytesSaved / 4),
      skippedFailures: current.skippedFailures, skippedCapacity: current.skippedCapacity,
      storedResults: [...originals.values()].filter(item => item.owner === owner).length,
      commands: [...current.commands].map(([command, value]) => ({ command, ...value, estimatedBytesSaved: Math.max(0, value.inputBytes - value.outputBytes) })).sort((a, b) => b.estimatedBytesSaved - a.estimatedBytesSaved),
    }
  }

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (decision.kind !== 'accept' || Object.hasOwn(decision, 'value') || exec.agent === undefined || !permitted(exec)) return decision
    if (exec.arguments?.run_in_background === true) return decision

    const owner = ownerOf(exec)
    const currentContent = decision.content ?? result.content
    if (!Array.isArray(currentContent)) return decision
    const statsValue = statsFor(owner)
    statsValue.calls++
    const commandStats = commandStatsFor(statsValue, exec)
    commandStats.calls++
    const text = currentContent.filter(block => block.type === 'text').map(block => block.text).join('')
    const originalChars = codePoints(text).length
    const beforeBytes = Buffer.byteLength(text, 'utf8')
    commandStats.inputBytes += beforeBytes
    commandStats.outputBytes += beforeBytes
    if (originalChars > config.thresholdChars) commandStats.largeOutputs++
    if (result.isError) {
      statsValue.skippedFailures++
      commandStats.skippedFailures++
      return decision
    }
    if (originalChars <= config.thresholdChars) return decision

    const lower = text.toLowerCase()
    const exitMarker = lower.lastIndexOf('[exit code:')
    const exitCode = exitMarker >= 0 ? Number.parseInt(lower.slice(exitMarker + 11).trim(), 10) : 0
    const statusMarkers = ['[killed by signal:', '[timed out after ', '[stopped:', '[sandbox:', '[still running after ']
    const failureWords = ['error', 'fatal', 'failed', 'failure', 'panic', 'exception']
    if (hasStructuredShellFailure(exec.name, result.value)
      || (Number.isFinite(exitCode) && exitCode !== 0)
      || statusMarkers.some(marker => lower.includes(marker))
      || failureWords.some(word => lower.includes(word))) {
      statsValue.skippedFailures++
      commandStats.skippedFailures++
      return decision
    }
    if (originals.size >= config.maxStoredResults || storedChars + originalChars > config.maxStoredChars) {
      statsValue.skippedCapacity++
      commandStats.skippedCapacity++
      return decision
    }

    const id = `rtk-${instanceId}-${String(nextId++).padStart(6, '0')}`
    const commandFiltered = currentContent.length === 1 && currentContent[0].type === 'text'
      ? filterCommandOutput(exec.name, exec.arguments, text, config.pipelineMethods)
      : null
    const candidateContent = commandFiltered === null
      ? currentContent
      : [{ ...currentContent[0], text: commandFiltered }]
    let compressed = compressContent(candidateContent, config.maxOutputChars, id, originalChars)
    if (!compressed && commandFiltered !== null) {
      const notice = String.fromCharCode(10, 10) + '[rtk: ' + originalChars + ' chars; restore with rtk_recall id=' + id + ']' + String.fromCharCode(10, 10)
      if (codePoints(commandFiltered + notice).length <= config.maxOutputChars) {
        compressed = [{ ...currentContent[0], text: commandFiltered + notice }]
      }
    }
    if (!compressed) compressed = compressContent(currentContent, config.maxOutputChars, id, originalChars)
    if (!compressed) return decision

    originals.set(id, { owner, text, originalChars })
    storedChars += originalChars
    const afterText = compressed.filter(block => block.type === 'text').map(block => block.text).join('')
    const afterBytes = Buffer.byteLength(afterText, 'utf8')
    statsValue.compressed++
    statsValue.originalBytes += beforeBytes
    statsValue.outputBytes += afterBytes
    commandStats.outputBytes += afterBytes - beforeBytes
    commandStats.compressed++
    return { ...decision, content: compressed }
  }, true)

  registerJsonTool(ctx, {
    name: 'rtk_stats',
    description: 'Show this agent’s in-memory RTK compression totals and estimated input-token savings. Counters reset on plugin reload; entries for agents beyond the 256-agent limit are evicted.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    resultSchema: STATS_SCHEMA,
    execute: async (_args, exec) => {
      return statsSnapshot(ownerOf(exec))
    },
  })

  registerJsonTool(ctx, {
    name: 'rtk_gain',
    description: 'Show this agent session’s estimated output savings and command breakdown.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    resultSchema: STATS_SCHEMA,
    execute: async (_args, exec) => statsSnapshot(ownerOf(exec)),
  })

  registerJsonTool(ctx, {
    name: 'rtk_discover',
    description: 'List observed commands whose large outputs were not compressed.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    resultSchema: { type: 'object', properties: { commands: { type: 'array', items: COMMAND_STATS_SCHEMA } }, required: ['commands'], additionalProperties: false },
    execute: async (_args, exec) => ({ commands: statsSnapshot(ownerOf(exec)).commands.filter(command => command.largeOutputs > command.compressed) }),
  })

  registerJsonTool(ctx, {
    name: 'rtk_recall',
    description: 'Recover a page of original text from a compressed result. Use the id in its RTK marker and repeat with nextOffset until complete.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Recovery id from the RTK marker.' },
        offset: { type: 'integer', minimum: 0, description: 'Code-point offset; use nextOffset from the preceding page.' },
        limit: { type: 'integer', minimum: 1, description: `Maximum ${config.recallPageChars} characters per page.` },
      },
      required: ['id'],
      additionalProperties: false,
    },
    resultSchema: {
      type: 'object',
      properties: {
        id: TEXT_SCHEMA,
        text: TEXT_SCHEMA,
        offset: { type: 'integer' },
        totalChars: { type: 'integer' },
        nextOffset: { type: 'integer', description: 'Next page offset; -1 means the output is complete.' },
      },
      required: ['id', 'text', 'offset', 'totalChars', 'nextOffset'],
      additionalProperties: false,
    },
    execute: async (args, exec) => {
      if (typeof args.id !== 'string') throw new TypeError('rtk_recall: id is required')
      const entry = originals.get(args.id)
      if (!entry || entry.owner !== ownerOf(exec)) {
        throw new Error('Original output is unavailable in this agent session. The plugin may have reloaded or the id may belong to another agent.')
      }
      const points = codePoints(entry.text)
      const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? Math.min(args.offset, points.length) : 0
      const requestedLimit = Number.isSafeInteger(args.limit) && args.limit > 0 ? args.limit : config.recallPageChars
      const end = Math.min(points.length, offset + Math.min(requestedLimit, config.recallPageChars))
      return {
        id: args.id,
        text: points.slice(offset, end).join(''),
        offset,
        totalChars: points.length,
        nextOffset: end < points.length ? end : -1,
      }
    },
  })
}
