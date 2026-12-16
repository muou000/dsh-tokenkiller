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

export const CASES = [
  {
    name: 'git-status',
    tool: 'bash', command: 'git status', text: gitStatus,
    facts: [
      ['branch and tracking state', 'main...origin/main, ahead 2'],
      ['modified file count', '40'],
      ['untracked file count', '12'],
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
      ['file is longer than what was shown', '900 lines in total, only the head and tail are shown'],
      ['how to read the rest', 'call read again with offset=100'],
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
