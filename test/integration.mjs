import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { createStatsProjection } from '../stats-projection.js'
import { filterCommandOutput } from '../command-filters.js'
import { SPEC_FILTERS, applySpec, matchSpec } from '../filter-specs.js'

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
// --- adaptive threshold, adapter attribution and configuration guards ---
const inertCtx = () => ({
  tools: { register() {} },
  sessionProjections: { async register() { return { dispose() {} } } },
  effect() {},
  on() {},
})
assert.throws(() => apply(inertCtx(), { adaptiveThresholdChars: -1 }), /adaptiveThresholdChars/)
assert.throws(() => apply(inertCtx(), { adaptiveGainRatio: 2 }), /adaptiveGainRatio/)

const handlers2 = []
const tools2 = new Map()
apply({
  tools: { register(definition) { tools2.set(definition.name, definition) } },
  sessionProjections: { async register() { return { dispose() {} } } },
  effect() {},
  on(_event, handler) { handlers2.push(handler) },
}, {})
const accept = async () => ({ kind: 'accept' })
const gitExec = { name: 'pwsh', arguments: { command: 'git status' }, agent: { id: 'agent-a' } }
const bigStatus = ['## main...origin/main', ...Array.from({ length: 120 }, (_, i) => ' M src/module-' + i + '.ts')].join('\n')
assert.ok(bigStatus.length > 2000 && bigStatus.length < 8000, 'sample sits between the adaptive and full thresholds')
const medium = await handlers2[0](gitExec, { isError: false, content: [{ type: 'text', text: bigStatus }], value: { exitCode: 0 } }, accept)
assert.ok(medium.content, 'a command adapter may shorten an output below thresholdChars')
const mediumText = medium.content[0].text
assert.ok(mediumText.length < bigStatus.length / 2)
assert.ok(mediumText.includes('[rtk/git-status: '), 'the marker names the adapter that ran')
const mediumMatch = /rtk_recall id=([^\s]+)\]/.exec(mediumText)
assert.ok(mediumMatch, 'adaptive compression stays recoverable')
const recalledMedium = await tools2.get('rtk_recall').execute({ id: mediumMatch[1] }, gitExec)
assert.equal(recalledMedium.totalChars, bigStatus.length)
assert.equal(recalledMedium.text.slice(0, 40), bigStatus.slice(0, 40))

const prose = Array.from({ length: 70 }, (_, i) => 'note line ' + i + ' describes something unrelated to commands').join('\n')
const plain = await handlers2[0]({ name: 'pwsh', arguments: { command: 'echo note' }, agent: { id: 'agent-a' } }, { isError: false, content: [{ type: 'text', text: prose }], value: { exitCode: 0 } }, accept)
assert.equal(plain.content, undefined, 'outputs without an adapter are untouched below thresholdChars')

const smallStatus = ['## main', ' M a.ts', '?? b.txt'].join('\n')
const small = await handlers2[0](gitExec, { isError: false, content: [{ type: 'text', text: smallStatus }], value: { exitCode: 0 } }, accept)
assert.equal(small.content, undefined, 'tiny outputs are left alone')

const mediumStats = createStatsProjection(8000, 2000)
let stateM = mediumStats.init({}, 0)
stateM = mediumStats.apply(stateM, { seq: 0, type: 'tool/call', data: { name: 'pwsh', callId: 'm1', arguments: '{"command":"git status"}' } })
stateM = mediumStats.apply(stateM, { seq: 1, type: 'tool/result', surfaceOp: 'append', data: { message: { source: { kind: 'tool', callId: 'm1' }, isError: false, content: medium.content } } })
assert.equal(stateM.largeOutputs, 0)
assert.equal(stateM.mediumOutputs, 1)
assert.equal(stateM.mediumCompressed, 1)
const mediumView = mediumStats.wire.view(stateM)
assert.equal(mediumView.unreduced, 0)
assert.ok(mediumView.estimatedBytesSaved > 1500)
assert.equal(mediumView.commands[0].unreduced, 0)

const idleArgs = { command: 'echo hi' }
let stateIdle = mediumStats.init({}, 0)
stateIdle = mediumStats.apply(stateIdle, { seq: 0, type: 'tool/call', data: { name: 'pwsh', callId: 'i1', arguments: JSON.stringify(idleArgs) } })
stateIdle = mediumStats.apply(stateIdle, { seq: 1, type: 'tool/result', surfaceOp: 'append', data: { message: { source: { kind: 'tool', callId: 'i1' }, isError: false, content: [{ type: 'text', text: prose }] } } })
assert.equal(mediumStats.wire.view(stateIdle).unreduced, 1, 'unreduced counts long outputs that stayed raw')

// --- the always-present tool schema stays small ---
const recallTool = registeredTools.get('rtk_recall')
const schemaBytes = Buffer.byteLength(JSON.stringify(recallTool))
assert.ok(schemaBytes <= 620, 'rtk_recall schema is ' + schemaBytes + ' bytes; it rides in every request, keep it terse')
assert.equal(recallTool.parameters.required[0], 'id')
// --- modal git status with unmerged paths is summarised, not passed through ---
const unmergedStatus = ['On branch master', 'You have unmerged paths.', '  (fix conflicts and run "git commit")', '',
  'Unmerged paths:', '  (use "git add <file>..." to mark resolution)',
  '\tboth modified:   src/a.js', '\tboth modified:   src/b.js', '\tboth modified:   src/c.js'].join('\n')
const unmergedResult = filterCommandOutput('bash', { command: 'git status' }, unmergedStatus)
assert.equal(unmergedResult.adapter, 'git-status')
assert.ok(unmergedResult.text.includes('Unmerged (3)'), 'unmerged files are grouped')
assert.ok(unmergedResult.text.includes('You have unmerged paths.'), 'the conflict notice survives')

// --- CRLF output is normalised once and credited to its own adapter ---
const crlfText = Array.from({ length: 40 }, (_, i) => 'line ' + i + ' of output').join('\r\n')
const crlfResult = filterCommandOutput('bash', { command: 'echo sample' }, crlfText)
assert.equal(crlfResult.adapter, 'newlines')
assert.ok(!crlfResult.text.includes('\r'))
// --- port listings and diff context handling ---
const portRows = [
  'State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process',
  'LISTEN 0      128    0.0.0.0:5000      0.0.0.0:*    users:((\"node\",pid=100,fd=20))',
  'LISTEN 0      128    0.0.0.0:5001      0.0.0.0:*    users:((\"node\",pid=101,fd=21))',
  'LISTEN 0      128    0.0.0.0:5432      0.0.0.0:*    users:((\"postgres\",pid=102,fd=22))',
].join('\n')
const portResult = filterCommandOutput('bash', { command: 'ss -tlnp' }, portRows)
assert.equal(portResult.adapter, 'port-list')
assert.ok(portResult.text.includes('0.0.0.0:5000 0.0.0.0:* node pid=100'))
assert.ok(portResult.text.includes('postgres pid=102'))
assert.ok(!portResult.text.includes('fd=20'), 'file descriptors are dropped')

const contextLines = Array.from({ length: 20 }, (_, i) => ' unchanged context line ' + i).join('\n')
const longDiff = ['diff --git a/x.ts b/x.ts', '@@ -1,30 +1,30 @@', contextLines, '-const old = 1', '+const fresh = 1'].join('\n')
const diffResult = filterCommandOutput('bash', { command: 'git diff' }, longDiff)
assert.equal(diffResult.adapter, 'git-diff')
assert.ok(diffResult.text.includes('20 unchanged diff lines omitted'), 'long context runs collapse')
assert.ok(diffResult.text.includes('+const fresh = 1'), 'changed lines are kept')

const tinyDiff = ['diff --git a/x.ts b/x.ts', '@@ -1 +1 @@', '-old', '+new', ' tail'].join('\n')
assert.equal(filterCommandOutput('bash', { command: 'git diff' }, tinyDiff), null, 'a one-line-context diff is left alone')
// --- file-like tools get line windows with an actionable gap hint ---
const fileLines = Array.from({ length: 900 }, (_, i) => String(i + 1).padStart(4, ' ') + '\tconst value' + i + ' = compute(' + i + ')').join('\n')
const readExec = { name: 'read', arguments: { file_path: 'src/big.ts' }, agent: { id: 'agent-a' } }
const readDecision = await handlers2[0](readExec, { isError: false, content: [{ type: 'text', text: fileLines }] }, accept)
assert.ok(readDecision.content, 'a large file read is windowed')
const readText = readDecision.content[0].text
assert.ok(readText.includes('read the gap with offset='), 'the marker says how to re-read the gap')
assert.ok(readText.length <= 5200)
assert.ok(readText.includes('const value0'), 'the head is kept')
assert.ok(readText.includes('const value899'), 'the tail is kept')
const readRecall = /rtk_recall id=([^\s]+)\]/.exec(readText)
const restoredRead = await tools2.get('rtk_recall').execute({ id: readRecall[1] }, readExec)
assert.equal(restoredRead.totalChars, Array.from(fileLines).length)

const smallRead = await handlers2[0]({ name: 'read', arguments: { file_path: 'src/small.ts' }, agent: { id: 'agent-a' } }, { isError: false, content: [{ type: 'text', text: 'short file' }] }, accept)
assert.equal(smallRead.content, undefined, 'small reads are untouched')

// --- run_code results: log windows keep diagnostics, JSON payloads stay intact ---
const runLogText = Array.from({ length: 420 }, (_, i) => 'case-' + i + ' passed in 12ms').join('\n')
  + '\nerror: 3 assertions failed during migration\n'
  + Array.from({ length: 240 }, (_, i) => 'cleanup step ' + i + ' finished').join('\n')
const runExec = { name: 'run_code', arguments: {}, agent: { id: 'agent-a' } }
const runDecision = await handlers2[0](runExec, { isError: false, content: [{ type: 'text', text: runLogText }] }, accept)
assert.ok(runDecision.content, 'a large run_code log is windowed')
const runText = runDecision.content[0].text
assert.ok(runText.includes('error: 3 assertions failed'), 'diagnostics survive the window')
assert.ok(runText.includes('re-run the inner call'))
const jsonBody = JSON.stringify({ items: Array.from({ length: 600 }, (_, i) => ({ id: i, name: 'item-' + i })) }, null, 2)
assert.ok(jsonBody.length > 8000)
const jsonDecision = await handlers2[0](runExec, { isError: false, content: [{ type: 'text', text: jsonBody }] }, accept)
assert.ok(jsonDecision.content, 'a large JSON payload is compacted, not windowed')
const jsonText = jsonDecision.content[0].text
const reparsed = JSON.parse(jsonText)
assert.equal(reparsed.items.length, 600, 'every entry survives')
assert.equal(reparsed.items[599].name, 'item-599')
assert.ok(typeof reparsed._rtk === 'string' && reparsed._rtk.includes('rtk_recall id='), 'the marker travels inside the payload')
assert.ok(jsonText.length < jsonBody.length)

const truncatedJson = '{"entries":[' + JSON.stringify({ id: 1 }).repeat(400) + ',"unterminated":"' + 'x'.repeat(9000)
const truncatedDecision = await handlers2[0](runExec, { isError: false, content: [{ type: 'text', text: truncatedJson }] }, accept)
assert.equal(truncatedDecision.content, undefined, 'unparseable structured payloads are left alone')

const longStrings = JSON.stringify({ entries: Array.from({ length: 120 }, (_, i) => ({ id: 'e' + i, description: 'description '.repeat(40) })) })
assert.ok(longStrings.length > 8000)
const longDecision = await handlers2[0](runExec, { isError: false, content: [{ type: 'text', text: longStrings }] }, accept)
assert.ok(longDecision.content, 'long string values are shortened')
const longReparsed = JSON.parse(longDecision.content[0].text)
assert.equal(longReparsed.entries.length, 120)
assert.ok(longReparsed.entries[0].description.includes('[+'))
assert.ok(longDecision.content[0].text.length < longStrings.length / 2)

// --- repeated 2-4 line cycles collapse as one block ---
const cycle = ['alpha step started', 'beta step finished'].join('\n')
const cyclic = Array.from({ length: 40 }, () => cycle).join('\n')
const cyclicResult = filterCommandOutput('bash', { command: 'run-job' }, cyclic)
assert.equal(cyclicResult.adapter, 'repeats-blocks')
assert.ok(cyclicResult.text.includes('[x40 repeated 2-line blocks]'))
assert.ok(cyclicResult.text.length < cyclic.length / 10)

// --- command adapters: success one-liners, failure evidence, evidence-verified compression ---
assert.ok(SPEC_FILTERS.length >= 30)
assert.equal(matchSpec('git status'), null, 'structured rewrites keep their own adapter')
assert.equal(matchSpec(''), null)
for (const spec of SPEC_FILTERS) {
  const sample = 'aaaaaaaaaaaaaaaaaaaa'
  assert.ok(applySpec(spec, sample).length <= sample.length, spec.name + ' must never grow output')
}

const pushOk = 'To https://github.com/me/repo.git\n   abc1234..def5678  main -> main'
const pushCompressed = filterCommandOutput('bash', { command: 'git push origin main' }, pushOk)
assert.equal(pushCompressed.adapter, 'git-push')
assert.equal(pushCompressed.text, 'git push: ok')
const pushRejected = 'To https://github.com/me/repo.git\n ! [rejected]        main -> main (non-fast-forward)\nerror: failed to push some refs to https://github.com/me/repo.git'
assert.equal(filterCommandOutput('bash', { command: 'git push origin main' }, pushRejected), null, 'rejected pushes are never rewritten')

const noisyBuild = ['   Compiling a v1.0.0 (D:\\code)', ...Array.from({ length: 80 }, (_, i) => '   Compiling crate-' + i + ' v0.' + i + '.0'),
  'error[E0308]: mismatched types', '  --> src/main.rs:3:5', '    Finished dev profile in 1.2s'].join('\n')
const buildExec = { name: 'pwsh', arguments: { command: 'cargo build' }, agent: { id: 'agent-a' } }
const buildDecision = await handlers2[0](buildExec, { isError: true, content: [{ type: 'text', text: noisyBuild }], value: { exitCode: 1 } }, accept)
assert.ok(buildDecision.content, 'a failing build is shortened when its diagnostics survive')
const buildText = buildDecision.content[0].text
assert.ok(buildText.includes('error[E0308]'), 'compile errors are preserved verbatim')
assert.ok(buildText.includes('src/main.rs:3:5'))
assert.ok(buildText.length < noisyBuild.length / 2)

const head = Array.from({ length: 120 }, (_, i) => 'operation ' + i + ' completed without any remarks at all').join('\n')
const tail = Array.from({ length: 80 }, (_, i) => 'followup ' + i + ' finished cleanly').join('\n')
const withMidError = head + '\nerror: disk quota exceeded\n' + tail
assert.ok(withMidError.length > 8000)
const logExec = { name: 'pwsh', arguments: { command: 'do-something' }, agent: { id: 'agent-a' } }
const logDecision = await handlers2[0](logExec, { isError: true, content: [{ type: 'text', text: withMidError }], value: { exitCode: 1 } }, accept)
assert.ok(logDecision.content, 'evidence-preserving trimming shortens a failing log')
assert.ok(logDecision.content[0].text.includes('error: disk quota exceeded'), 'the diagnostic line survives trimming')
assert.ok(logDecision.content[0].text.length <= 5200, 'the trimmed log stays inside maxOutputChars')

// When every diagnostic line cannot fit, the whole result stays raw instead of losing evidence.
const hugeDiagnostics = Array.from({ length: 40 }, (_, i) => 'error: failure reason ' + i + ' ' + 'x'.repeat(400)).join('\n')
  + '\n' + Array.from({ length: 400 }, (_, i) => 'noise line ' + i).join('\n')
const hugeDecision = await handlers2[0]({ ...logExec, arguments: { command: 'run-diagnostics' } }, { isError: true, content: [{ type: 'text', text: hugeDiagnostics }], value: { exitCode: 1 } }, accept)
assert.equal(hugeDecision.content, undefined, 'compression that cannot keep every diagnostic is refused')

console.log('dsh-tokenkiller integration tests passed')
