import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { createStatsProjection } from '../stats-projection.js'

const handlers = []
const registeredTools = new Map()
let stats
const ctx = {
  tools: { register(definition) { registeredTools.set(definition.name, definition) } },
  sessionProjections: { async register(definition) { stats = definition; return { dispose() {} } } },
  effect() {},
  on(event, handler) { assert.equal(event, 'tools/post-execute'); handlers.push(handler) },
}
apply(ctx, { thresholdChars: 512, maxOutputChars: 300, recallPageChars: 256 })
assert.equal(handlers.length, 1)
assert.ok(registeredTools.has('rtk_recall'))
assert.equal(stats.key, 'tokenkillerStats')
assert.notEqual(createStatsProjection().stateVersion, 108000, 'discard pre-PTC checkpoints')

const original = ('line with useful output\n').repeat(100)
const exec = { name: 'bash', arguments: { command: 'printf long-output' }, agent: { id: 'agent-a' } }
const result = { isError: false, content: [{ type: 'text', text: original }], value: { exitCode: 0 } }
const decision = await handlers[0](exec, result, async () => ({ kind: 'accept' }))
assert.equal(decision.kind, 'accept')
const compressed = decision.content.filter(block => block.type === 'text').map(block => block.text).join('')
assert.ok(compressed.length < original.length)
const match = /rtk_recall id=([^\s]+)\]/.exec(compressed)
assert.ok(match, 'compressed output must contain a recall id')
const recalled = await registeredTools.get('rtk_recall').execute({ id: match[1], offset: 0, limit: 256 }, exec)
assert.equal(recalled.text, Array.from(original).slice(0, 256).join(''))
assert.equal(recalled.totalChars, Array.from(original).length)
assert.ok(recalled.nextOffset > 0)
const replacement = { kind: 'accept', value: { stdout: 'redacted' } }
assert.equal(await handlers[0](exec, result, async () => replacement), replacement)

let state = stats.init({}, 0)
state = stats.apply(state, { seq: 0, type: 'tool/call', data: { name: 'bash', callId: 'call-1', arguments: JSON.stringify(exec.arguments) } })
const message = { role: 'tool', toolCallId: 'call-1', source: { kind: 'tool', callId: 'call-1' }, content: decision.content, isError: false }
state = stats.apply(state, { seq: 1, type: 'tool/result', surfaceOp: 'append', data: { message } })
assert.equal(state.calls, 1)
assert.equal(state.largeOutputs, 1)
assert.equal(state.compressed, 1)
assert.ok(stats.wire.view(state).estimatedBytesSaved > 0)

const failed = await handlers[0]({ ...exec, agent: { id: 'agent-a' } }, { isError: true, content: [{ type: 'text', text: original }], value: { exitCode: 1 } }, async () => ({ kind: 'accept', content: [{ type: 'text', text: original }] }))
assert.equal(failed.content[0].text, original)
const bgExec = { ...exec, arguments: { ...exec.arguments, run_in_background: true } }
const backgroundSkipped = await handlers[0](bgExec, { isError: false, content: [{ type: 'text', text: original }], value: { exitCode: 0 } }, async () => ({ kind: 'accept', content: [{ type: 'text', text: original }] }))
assert.equal(backgroundSkipped.content[0].text, original)
await assert.rejects(() => registeredTools.get('rtk_recall').execute({ id: match[1] }, { ...exec, agent: { id: 'agent-b' } }), /unavailable/)

const dispatch = { rootCallId: 'root', parentCallId: 'root', subCallId: 'root:ptc:1', name: 'pwsh', arguments: { command: 'git status' } }
let ptc = stats.init({}, 1)
const completed = { type: 'tool/ptc-dispatch', data: { ...dispatch, isError: false, content: decision.content } }
assert.equal(stats.apply(ptc, { ...completed, seq: 0 }), ptc, 'skip inherited events')
assert.equal(stats.apply(ptc, { seq: 1, type: 'tool/ptc-dispatch-start', data: dispatch }), ptc)
ptc = stats.apply(ptc, { ...completed, seq: 2 })
ptc = stats.apply(ptc, { seq: 3, type: 'tool/ptc-dispatch', data: {
  ...dispatch, subCallId: 'root:ptc:2', isError: false, content: [{ type: 'text', text: 'ok' }],
} })
const outer = { ...message, source: { kind: 'tool', callId: 'root' }, toolCallId: 'root' }
ptc = stats.apply(ptc, { seq: 4, type: 'tool/result', surfaceOp: 'append', data: { message: outer } })
assert.equal(ptc.pendingPtc.length, 0)
const view = stats.wire.view(ptc)
assert.equal(view.calls, 2)
assert.equal(view.compressed, 1)
assert.equal(view.commands[0].name, 'git status')
assert.equal(view.commands[0].calls, 2)
assert.equal(view.toolOutputBytesSaved, view.inputBytes - view.outputBytes)
const toolDelta = Buffer.byteLength(original) - Buffer.byteLength(compressed)
assert.equal(view.modelContextBytesSaved, toolDelta + Buffer.byteLength('ok'))
assert.equal(view.ptcSelectionBytesSaved, 2)
assert.equal(view.estimatedBytesSaved, view.modelContextBytesSaved)
assert.equal(view.estimatedTokensSaved, Math.floor(view.modelContextBytesSaved / 4))
assert.equal(state.toolOutputBytesSaved, toolDelta)
assert.equal(state.modelContextBytesSaved, toolDelta)
assert.equal(state.ptcSelectionBytesSaved, 0)
assert.notEqual(createStatsProjection().stateVersion, 2 ** 32 + 8000)

const start = stats.apply(stats.init({}, 0), { ...completed, seq: 0 })
assert.equal(start.modelContextBytesSaved, 0)
assert.equal(start.toolOutputBytesSaved, toolDelta)
assert.ok(!JSON.stringify(start).includes('line with useful output'))
assert.ok(!JSON.stringify(start).includes(match[1]))
const restored = stats.stateSchema.parse(JSON.parse(JSON.stringify(start)))
function finish(ptc, text, callId = 'root', isError = false) {
  const message = { source: { kind: 'tool', callId }, isError, content: [{ type: 'text', text }] }
  return stats.apply(ptc, { seq: 5, type: 'tool/result', surfaceOp: 'append', data: { message } })
}
for (const text of [compressed, '共 100 行', '', original, original + ' extra', compressed + ' extra']) {
  const settled = finish(restored, text)
  const size = Buffer.byteLength(text)
  assert.equal(settled.toolOutputBytesSaved, toolDelta)
  assert.equal(settled.modelContextBytesSaved, Math.max(0, Buffer.byteLength(original) - size))
  assert.equal(settled.ptcSelectionBytesSaved, Math.max(0, Buffer.byteLength(compressed) - size))
  assert.equal(finish(settled, text), settled, 'ignore duplicate outer results')
  assert.equal(settled.pendingPtc.length, 0)
}
assert.equal(finish(restored, '', 'root', true).modelContextBytesSaved, 0)
assert.equal(restored.pendingPtc.length, 1, 'never mutate the checkpoint')
assert.equal(stats.apply(restored, { seq: 6, type: 'step/end' }).pendingPtc.length, 0)

function plainDispatch(rootCallId, text) {
  return { seq: 1, type: 'tool/ptc-dispatch', data: { ...dispatch, rootCallId, parentCallId: rootCallId,
    subCallId: rootCallId + ':ptc:2', arguments: { command: 'npm test' }, isError: false, content: [{ type: 'text', text }] } }
}
const mixed = stats.apply(restored, plainDispatch('root', '你好'))
const parallel = stats.apply(mixed, plainDispatch('other', '0123456789'))
const first = finish(parallel, '123', 'other')
assert.equal(first.pendingPtc.length, 1)
assert.equal(first.ptcSelectionBytesSaved, 7)
assert.equal(first.modelContextBytesSaved, 7)
for (const text of ['合并摘要', compressed + '0123456789', original + original]) {
  const final = finish(first, text)
  assert.equal(final.modelContextBytesSaved, 7 + Math.max(0, Buffer.byteLength(original + '你好') - Buffer.byteLength(text)))
  assert.equal(final.ptcSelectionBytesSaved, 7 + Math.max(0, Buffer.byteLength(compressed + '你好') - Buffer.byteLength(text)))
  for (const key of ['toolOutputBytesSaved', 'modelContextBytesSaved', 'ptcSelectionBytesSaved']) {
    assert.equal(final.commands.reduce((sum, row) => sum + row[key], 0), final[key])
  }
  assert.equal(final.calls, 3)
}
console.log('dsh-tokenkiller integration tests passed')
