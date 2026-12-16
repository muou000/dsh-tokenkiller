// Blind-evaluation cases: real command shapes plus the key facts a downstream task
// must still be able to recover from the compressed output.

const repeat = (count, make) => Array.from({ length: count }, (_, i) => make(i))
const block = (...parts) => parts.flat().join('\n')

const gitStatus = block('## main...origin/main [ahead 2]',
  repeat(60, i => ' M src/features/module-' + i + '/index.ts'),
  repeat(20, i => '?? scratch/debug-' + i + '.md'))

const cargoFailure = block(
  repeat(80, i => '   Compiling crate-' + i + ' v0.' + i + '.0 (D:\\code\\project\\crates\\crate-' + i + ')'),
  'error[E0308]: mismatched types',
  ' --> src/main.rs:3:5',
  '  |',
  '3 |     let value: u32 = "text";',
  '  |         ^^^^^ expected u32, found &str',
  '  |',
  'For more information about this error, try rustc --explain E0308.',
  'error: could not compile demo (bin "demo") due to 1 previous error')

const pytestFailure = block(
  '============================= test session starts ==============================',
  'collected 40 items',
  '',
  repeat(39, i => 'tests/test_api.py::test_case_' + i + ' PASSED [ ' + (i + 2) + '%]'),
  'tests/test_api.py::test_create_duplicate FAILED [ 97%]',
  '',
  '=================================== FAILURES ===================================',
  '_____________________________ test_create_duplicate ____________________________',
  '',
  '    def test_create_duplicate():',
  '>       assert response.status_code == 201',
  'E       assert 409 == 201',
  'E        +  where 409 = <Response [409]>.status_code',
  '',
  'tests/test_api.py:41: AssertionError',
  '========================= 1 failed, 39 passed in 1.20s ======================')

const tscFailure = block(
  '> project@1.0.0 typecheck',
  '> tsc --noEmit',
  '',
  repeat(60, i => 'src/modules/mod-' + i + '.ts(' + (i + 3) + ',' + (i % 20 + 1) + '): error TS2322: Type string is not assignable to type number.'),
  '',
  'Found 60 errors in 15 files.')

const dockerPs = block(
  'CONTAINER ID   IMAGE                          COMMAND               CREATED          STATUS          PORTS                     NAMES',
  repeat(20, i => [
    (i.toString(16).padStart(6, '0') + 'aa' + i).slice(0, 12),
    ('registry.local/app-' + i + ':latest').padEnd(30),
    '"/entrypoint.sh"'.padEnd(20),
    (i + 2) + ' hours ago',
    ('Up ' + (i + 2) + ' hours').padEnd(14),
    ('0.0.0.0:' + (30000 + i) + '->8080/tcp').padEnd(24),
    'app-' + i,
  ].join('   ')))

const ciLog = block(repeat(40, i => block(
  '2026-12-16T09:' + String(i % 60).padStart(2, '0') + ':12.4829204Z ##[group]Run actions/checkout@v4',
  '2026-12-16T09:' + String(i % 60).padStart(2, '0') + ':12.4830912Z Syncing repository: owner/project',
  '2026-12-16T09:' + String(i % 60).padStart(2, '0') + ':12.4835104Z [command]git config --local gc.auto 0')),
  '2026-12-16T09:59:01.0000000Z ##[error]Process completed with exit code 1.')

// Tokens that must survive compression, checked automatically before the blind pass.
const largeFile = repeat(900, i => String(i + 1).padStart(4, ' ') + '\tconst value' + i + ' = compute(' + i + ')').join('\n')

export const MUST_CONTAIN = {
  'read-large-file': ['const value0', 'const value899', 'read the gap with offset='],
  'git-status': ['main...origin/main', 'Working tree (60)', 'Untracked (20)'],
  'cargo-build-failure': ['error[E0308]', 'src/main.rs:3:5', 'expected u32, found &str', 'could not compile'],
  'pytest-failure': ['test_create_duplicate', 'tests/test_api.py:41', '1 failed, 39 passed', '409'],
  'tsc-errors': ['TS2322', 'src/modules/mod-0.ts:3:1', '60 errors in 15 files'],
  'docker-ps': ['app-3', '30003'],
  'ci-log': ['actions/checkout@v4', '##[error]Process completed with exit code 1'],
}


// --- pressure scenarios: dense diagnostics, conflicts, network diagnostics, large test runs ---

const compileFailureLarge = block(
  repeat(1200, i => '   Compiling crate-' + i + ' v0.' + i + '.0 (D:\\code\\project\\crates\\crate-' + i + ')'),
  repeat(40, i => block(
    'error[E0308]: mismatched types in module ' + i,
    '  --> src/mod' + i + '.rs:' + (i + 3) + ':5',
    '   |',
    ' 3 |     let value: u32 = "text";',
    '   |         ^^^^^ expected u32, found &str')),
  'error: could not compile demo (bin "demo") due to 40 previous errors')

const mergeConflict = block(
  repeat(20, file => block(
    'diff --git a/src/area-' + file + '.ts b/src/area-' + file + '.ts',
    'index 1111111..2222222 100644',
    '--- a/src/area-' + file + '.ts',
    '+++ b/src/area-' + file + '.ts',
    '@@ -10,7 +10,11 @@ export function area' + file + '() {',
    ' const before = 1',
    '<<<<<<< HEAD',
    '+  const incoming = computeIncoming' + file + '()',
    '=======',
    '  const local = computeLocal' + file + '()',
    '>>>>>>> feature/area-' + file,
    ' const after = 2')),
  'warning: 20 conflicts remain')

const networkDiag = block(
  '*   Trying 10.0.0.12:8080...',
  '* Connected to api.internal (10.0.0.12) port 8080 (#0)',
  '> GET /v1/health HTTP/1.1',
  '> Host: api.internal:8080',
  '> User-Agent: curl/8.4.0',
  '> Accept: */*',
  '< HTTP/1.1 502 Bad Gateway',
  '< Date: Tue, 16 Dec 2026 08:00:00 GMT',
  '< Content-Type: application/json',
  '< Content-Length: 87',
  '< Connection: keep-alive',
  '< X-Upstream: payment-svc:8443',
  '{ [87 bytes data]',
  '* Connection #0 to host api.internal left intact',
  '{"error":"upstream connect timeout","upstream":"payment-svc:8443"}',
  '',
  'State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process',
  repeat(60, i => 'LISTEN 0      128    0.0.0.0:' + (5000 + i) + '      0.0.0.0:*    users:(("node",pid=' + (100 + i) + ',fd=2' + i + '))'))

const jestFailureLarge = block(
  'FAIL src/billing/charge.test.ts',
  '  ● billing > charge > rejects expired card by 40ms timeout',
  '',
  repeat(200, i => 'PASS src/unit/case-' + i + '.test.ts'),
  '',
  '  ● billing > charge > rejects expired card',
  '',
  '    expect(received).toBe(expected)',
  '',
  '    Expected: 402',
  '    Received: 500',
  '',
  '      at Object.<anonymous> (src/billing/charge.test.ts:88:7)',
  '',
  'Test Suites: 1 failed, 200 passed, 201 total',
  'Tests:       1 failed, 1200 passed, 1201 total',
  'Snapshots:   0 total',
  'Time:        8.412 s')

const runCodeLog = block(
  repeat(420, i => 'case-' + i + ' passed in 12ms'),
  'error: 3 assertions failed during migration',
  repeat(240, i => 'cleanup step ' + i + ' finished'))

const runCodeJson = JSON.stringify({ items: Array.from({ length: 600 }, (_, i) => ({ id: i, name: 'item-' + i, state: 'ready' })) }, null, 2)
const bundleJson = JSON.stringify({
  entries: Array.from({ length: 60 }, (_, i) => ({
    name: '@scope/bundle-' + i,
    version: '0.3.' + i,
    enabled: i % 3 !== 0,
    description: 'description '.repeat(50) + i,
  })),
})

const truncatedJsonText = '{"entries":[' + '{"id":1,"name":"item"},'.repeat(300) + '{"id":999,"name":"partial"' 

const unicodeLog = block(
  repeat(200, i => '构建步骤 ' + i + ' 完成 ✅ 用时 ' + (i + 1) + 'ms'),
  repeat(120, i => '清理临时目录 tem' + i + ' 🧹 done'))

const crlfLog = Array.from({ length: 900 }, (_, i) => 'step ' + i + ' ok').join('\r\n') + '\nerror: step 901 failed'

export const PRESSURE_CASES = [
  { name: 'compile-failure-hard', tool: 'bash', command: 'cargo build', text: compileFailureLarge,
    mustContain: ['error[E0308]', 'src/mod0.rs:3:5', 'src/mod39.rs:42:5', 'could not compile demo'],
    facts: [['how many errors', '40'], ['first error location', 'src/mod0.rs:3:5'], ['last error location', 'src/mod39.rs:42:5']] },
  { name: 'merge-conflict', tool: 'bash', command: 'git diff', text: mergeConflict,
    mustContain: ['area-0.ts', 'area-19.ts', '<<<<<<< HEAD', '>>>>>>> feature/area-19'],
    facts: [['conflicted files', '20'], ['first conflicted file', 'src/area-0.ts'], ['incoming branch of the first conflict', 'feature/area-0']] },
  { name: 'network-diagnostic', tool: 'bash', command: 'curl -v http://api.internal:8080/v1/health && ss -tlnp', text: networkDiag,
    mustContain: ['502 Bad Gateway', 'payment-svc:8443', '0.0.0.0:5000'],
    facts: [['HTTP status', '502'], ['failing upstream', 'payment-svc:8443'], ['first listening port', '5000']] },
  { name: 'run-code-log', tool: 'run_code', command: '', text: runCodeLog,
    mustContain: ['error: 3 assertions failed during migration', 're-run the inner call'],
    facts: [['failure line', 'error: 3 assertions failed'], ['how to get the omitted part', 're-run the inner call']] },
  { name: 'run-code-json', tool: 'run_code', command: '', text: runCodeJson,
    mustContain: ['"_rtk"', 'item-599'], facts: [['how many items', '600'], ['is the payload still valid JSON', 'yes']] },
  { name: 'json-bundles', tool: 'plugin_manager', command: '', text: bundleJson,
    mustContain: ['"_rtk"', '"enabled"', '@scope/bundle-59'],
    facts: [['how many entries', '60'], ['are the entries still parseable JSON', 'yes']] },
  { name: 'json-truncated', tool: 'plugin_manager', command: '', text: truncatedJsonText, expectUnchanged: true,
    mustContain: [], facts: [['does the text contain an rtk marker', 'no']] },
  { name: 'unicode-log', tool: 'run_code', command: '', text: unicodeLog,
    mustContain: ['构建步骤 0 完成', '🧹 done'],
    facts: [['first build step', '构建步骤 0 完成 ✅'], ['cleanup marker', '🧹 done']] },
  { name: 'crlf-log', tool: 'run_code', command: '', text: crlfLog,
    mustContain: ['error: step 901 failed'],
    facts: [['failure line', 'error: step 901 failed']] },
  { name: 'jest-failure-large', tool: 'bash', command: 'npx jest', text: jestFailureLarge,
    mustContain: ['billing/charge.test.ts', '402', '500', 'charge.test.ts:88:7', '1 failed, 1200 passed'],
    facts: [['failing suite', 'src/billing/charge.test.ts'], ['expected and received', '402 vs 500'], ['line of failure', 'charge.test.ts:88:7']] },
]

export const CASES = [
  {
    name: 'git-status',
    tool: 'bash', command: 'git status', text: gitStatus,
    facts: [
      ['branch and tracking state', 'main...origin/main, ahead 2'],
      ['modified file count', '60'],
      ['untracked file count', '20'],
    ],
  },
  {
    name: 'cargo-build-failure',
    tool: 'pwsh', command: 'cargo build', text: cargoFailure,
    facts: [
      ['error code', 'E0308'],
      ['exact file and line of the failure', 'src/main.rs:3:5'],
      ['expected and found type', 'expected u32, found &str'],
    ],
  },
  {
    name: 'pytest-failure',
    tool: 'bash', command: 'pytest tests', text: pytestFailure,
    facts: [
      ['failing test name', 'test_create_duplicate'],
      ['file and line of the assertion', 'tests/test_api.py:41'],
      ['pass and fail counts', '1 failed, 39 passed'],
      ['actual vs expected status code', '409 vs 201'],
    ],
  },
  {
    name: 'tsc-errors',
    tool: 'bash', command: 'npx tsc --noEmit', text: tscFailure,
    facts: [
      ['total error count', '60'],
      ['error code', 'TS2322'],
      ['first failing file and position', 'src/modules/mod-0.ts(3,1)'],
    ],
  },
  {
    name: 'docker-ps',
    tool: 'bash', command: 'docker ps', text: dockerPs,
    facts: [
      ['container count', '20'],
      ['port published by app-3', '30003'],
    ],
  },
  {
    name: 'read-large-file',
    tool: 'read', command: 'src/big.ts', text: largeFile,
    facts: [
      ['total lines in the file', '900'],
      ['how to read the omitted part', 'offset=100'],
    ],
  },
  {
    name: 'ci-log',
    tool: 'bash', command: 'gh run view 1234 --log', text: ciLog,
    facts: [
      ['workflow step name', 'actions/checkout@v4'],
      ['failure exit code', '1'],
    ],
  },
]
