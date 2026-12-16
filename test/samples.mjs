// Realistic command output samples used to measure compression gains.
// Sizes cover the adaptive band (2k-8k bytes) and oversized output beyond it.

const repeat = (count, make) => Array.from({ length: count }, (_, i) => make(i))
const block = (...parts) => parts.flat().join('\n')
const pad = (value, width) => String(value).padEnd(width, ' ')

function gitStatus(modified, untracked) {
  return block('## main...origin/main [ahead 2]',
    repeat(modified, i => ' M src/features/module-' + i + '/index.ts'),
    repeat(untracked, i => '?? scratch/debug-' + i + '.md'))
}

function gitDiff(count) {
  const body = []
  for (let file = 0; file < 4; file++) {
    body.push(block('diff --git a/src/file-' + file + '.ts b/src/file-' + file + '.ts',
      'index ' + file + 'a2b3c4..' + file + 'd5e6f7',
      '--- a/src/file-' + file + '.ts',
      '+++ b/src/file-' + file + '.ts',
      '@@ -' + file + ',7 +' + file + ',9 @@ export function handler(value) {'))
    for (let i = 0; i < count; i++) {
      body.push(i % 6 === 0 ? '+  const added' + i + ' = value * ' + i : '   const context' + i + ' = compute(value)')
    }
  }
  return body.join('\n')
}

function gitLog(count) {
  return block(repeat(count, i => block(
    'commit ' + (i.toString(16).padStart(7, 'a')) + 'b9c0d1e2f3a4',
    'Author: Developer ' + i + ' <dev' + i + '@example.com>',
    'Date:   Mon Dec ' + (i % 28 + 1) + ' 10:00:00 2026 +0800',
    '',
    '    fix: adjust handler number ' + i + ' for the new pipeline',
    '    also keep the migration note')))
}

function npmInstall(count) {
  return block(
    'npm warn deprecated inflight@1.0.6: This module is not supported, and leaks memory.',
    'npm warn deprecated glob@7.2.3: Glob versions prior to v9 are no longer supported',
    repeat(count, i => pad('[/]', 6) + ' extracting ' + i + ' packages ' + (i % 100) + '%'),
    '',
    'added 812 packages, and audited 813 packages in 24s',
    '',
    '110 packages are looking for funding',
    'run npm fund for details',
    '',
    'found 0 vulnerabilities')
}

function pytestPassing(count) {
  return block(
    '============================= test session starts ==============================',
    'platform win32 -- Python 3.12.4, pytest-8.2.1, pluggy-1.5.0',
    'rootdir: D:\\code\\project',
    'collected ' + count + ' items',
    '',
    repeat(count, i => 'tests/test_module.py::test_case_' + i + ' PASSED [ ' + (i % 100) + '%]'),
    '',
    '============================= ' + count + ' passed in 3.42s ==============================')
}

function pytestFailing() {
  return block(
    '============================= test session starts ==============================',
    'collected 40 items',
    '',
    'tests/test_api.py::test_create PASSED [  2%]',
    'tests/test_api.py::test_create_duplicate FAILED [  5%]',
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
}

function tscErrors(count) {
  return block(
    '> project@1.0.0 typecheck',
    '> tsc --noEmit',
    '',
    repeat(count, i => 'src/modules/mod-' + i + '.ts(' + (i + 3) + ',' + (i % 20 + 1) + '): error TS2322: Type string is not assignable to type number.'),
    '',
    'Found ' + count + ' errors in ' + Math.ceil(count / 4) + ' files.')
}

function cargoBuild(count) {
  return block(
    repeat(count, i => '   Compiling crate-' + i + ' v0.' + i + '.0 (D:\\code\\project\\crates\\crate-' + i + ')'),
    'warning: unused variable: context',
    '  --> src/lib.rs:42:9',
    '   |',
    '42 |     let context = 1;',
    '   |         ^^^^^^^ help: if this is intentional, prefix it with an underscore',
    '   |',
    '    Finished dev profile [unoptimized + debuginfo] target(s) in 31.24s')
}

function powershellTable(count) {
  return block(
    '    Directory: D:\\code\\project\\dist',
    '',
    'Mode    LastWriteTime Length Name',
    '',
    [pad('Name', 40), pad('Length', 10), pad('LastWriteTime', 24), pad('Mode', 8)].join('  '),
    '  ' + [pad('----', 40), pad('------', 10), pad('-------------', 24), pad('----', 8)].join('  '),
    repeat(count, i => [pad('module-' + i + '.bundle.js', 40), pad(12000 + i * 37, 10), pad('12/0' + (i % 9 + 1) + '/2026  10:2' + (i % 10), 24), pad('-a---', 8)].join('  ')))
}

function childItemRecursive(count) {
  return block(repeat(count, i => block(
    '    Directory: D:\\code\\project\\src\\feature-' + i,
    '',
    'Mode                 LastWriteTime         Length Name',
    '----                 -------------         ------ ----',
    '-a---          ' + (12 - i % 12) + '/0' + (i % 9 + 1) + '/2026     10:22           4184 index.ts',
    '-a---          ' + (12 - i % 12) + '/0' + (i % 9 + 1) + '/2026     10:22           1902 helper.ts')))
}

function rgMatches(count) {
  return block(repeat(count, i => 'src/modules/feature-' + (i % 24) + '/handler.ts:' + (i * 3 + 7) + ':    const value' + i + ' = resolve(item' + i + ')'))
}

function prettyJson(entries) {
  const payload = { name: 'project', version: '1.2.3', private: true, dsh: { profile: { bundles: [] } }, dependencies: {} }
  for (let i = 0; i < entries; i++) payload.dependencies['@scope/package-' + i] = '1.' + i + '.0'
  return JSON.stringify(payload, null, 2)
}

function minifiedBundle(count) {
  return block('var a=1;' + repeat(count, i => 'function f' + i + '(a,b){return a+b*' + i + '}').join(';'))
}

function repeatedLog(count) {
  return block(repeat(count, () => '[12:00:00] INFO  worker: heartbeat ok, queue empty, retry=0'))
}

function dockerPs(count) {
  return block(
    [pad('CONTAINER ID', 12), pad('IMAGE', 24), pad('COMMAND', 20), pad('CREATED', 14), pad('STATUS', 12), pad('PORTS', 18), 'NAMES'].join('   '),
    repeat(count, i => [pad((i.toString(16).padStart(6, '0') + 'aa' + i).slice(0, 12), 12),
      pad('registry.local/app-' + i + ':latest', 24),
      pad('"/entrypoint.sh"', 20),
      pad((i + 2) + ' hours ago', 14),
      pad('Up ' + (i + 2) + ' hours', 12),
      pad('0.0.0.0:' + (30000 + i) + '->8080/tcp', 18),
      'app-' + i].join('   ')),
    '')
}

function kubectlPods(count) {
  return block('NAME                            READY   STATUS             RESTARTS   AGE',
    repeat(count, i => pad('app-' + i + '-7d9f8b6c5-' + (i.toString(36) + 'xx').slice(0, 5), 32) + '1/1     Running            ' + (i % 4) + '          ' + (i + 2) + 'd'))
}

function terraformPlan(count) {
  return block(
    repeat(count, i => i % 5 === 4
      ? block('  # aws_instance.web[' + i + '] will be updated in-place',
        '  ~ resource "aws_instance" "web" {',
        '      ~ instance_type = "t3.small" -> "t3.medium"',
        '    }')
      : block('  # aws_s3_bucket.logs[' + i + '] will be created',
        '  + resource "aws_s3_bucket" "logs" {',
        '      + bucket = "logs-' + i + '"',
        '    }')),
    '',
    'Plan: ' + Math.ceil(count / 5) + ' to add, 0 to change, ' + Math.floor(count / 5) + ' to change, 0 to destroy.')
}

function ghRunLog(count) {
  return block(repeat(count, i => block(
    '2026-12-16T09:' + pad(i % 60, 2) + ':12.4829204Z ##[group]Run actions/checkout@v4',
    '2026-12-16T09:' + pad(i % 60, 2) + ':12.4830912Z Syncing repository: owner/project',
    '2026-12-16T09:' + pad(i % 60, 2) + ':12.4835104Z [command]git config --local gc.auto 0')))
}

function pythonTraceback() {
  return block(
    'Traceback (most recent call last):',
    '  File "D:\\code\\project\\main.py", line 4, in <module>',
    '    main()',
    '  File "D:\\code\\project\\main.py", line 2, in main',
    '    return 1 / 0',
    'ZeroDivisionError: division by zero')
}

export const SAMPLES = [
  { name: 'git-status-40', tool: 'bash', command: 'git status', text: gitStatus(40, 12) },
  { name: 'git-status-160', tool: 'bash', command: 'git status', text: gitStatus(160, 40) },
  { name: 'git-diff-4files', tool: 'bash', command: 'git diff', text: gitDiff(60) },
  { name: 'git-log-40', tool: 'bash', command: 'git log', text: gitLog(40) },
  { name: 'npm-install-progress', tool: 'bash', command: 'npm install', text: npmInstall(200) },
  { name: 'pytest-passing-120', tool: 'bash', command: 'pytest tests', text: pytestPassing(120) },
  { name: 'pytest-failing', tool: 'bash', command: 'pytest tests', text: pytestFailing() },
  { name: 'tsc-errors-60', tool: 'bash', command: 'npx tsc --noEmit', text: tscErrors(60) },
  { name: 'cargo-build-80', tool: 'bash', command: 'cargo build', text: cargoBuild(80) },
  { name: 'pwsh-format-table-40', tool: 'pwsh', command: 'Get-ChildItem dist | Format-Table -AutoSize | Out-String -Width 200', text: powershellTable(40) },
  { name: 'pwsh-childitem-recursive', tool: 'pwsh', command: 'Get-ChildItem -Recurse src | Select-Object Mode,LastWriteTime,Length,Name', text: childItemRecursive(30) },
  { name: 'rg-matches-300', tool: 'bash', command: 'rg resolve src', text: rgMatches(300) },
  { name: 'package-json-pretty', tool: 'bash', command: 'cat package.json', text: prettyJson(60) },
  { name: 'minified-bundle-30k', tool: 'bash', command: 'cat dist/app.min.js', text: minifiedBundle(700) },
  { name: 'repeated-log-200', tool: 'bash', command: 'tail -n 200 app.log', text: repeatedLog(200) },
  { name: 'docker-ps-20', tool: 'bash', command: 'docker ps', text: dockerPs(20) },
  { name: 'kubectl-pods-25', tool: 'bash', command: 'kubectl get pods', text: kubectlPods(25) },
  { name: 'terraform-plan-60', tool: 'bash', command: 'terraform plan', text: terraformPlan(60) },
  { name: 'gh-run-log-40', tool: 'bash', command: 'gh run view 1234 --log', text: ghRunLog(40) },
  { name: 'python-traceback', tool: 'bash', command: 'python main.py', text: pythonTraceback() },
  { name: 'tiny-git-status', tool: 'bash', command: 'git status', text: block('## main', ' M a.ts', '?? b.txt') },
  { name: 'tiny-echo', tool: 'bash', command: 'echo hi', text: 'hi' },
  { name: 'prose-3000', tool: 'bash', command: 'echo note', text: block(repeat(70, i => 'note line ' + i + ' describes something unrelated to commands')) },
]
