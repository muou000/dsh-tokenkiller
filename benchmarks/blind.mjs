// Blind fidelity gate: emit the questions a reader must be able to answer from the
// compressed output only, then check the answers that come back.
// Usage:
//   node benchmarks/blind.mjs --emit                 write out/questions.json and out/answers.json template
//   node benchmarks/blind.mjs --check [answers.json]  verify answers against the expected facts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CASES, PRESSURE_CASES } from './cases.mjs'
import { REAL_CASES } from './real.mjs'

const outDir = join(import.meta.dirname, 'out')
mkdirSync(outDir, { recursive: true })
const ALL = CASES.concat(PRESSURE_CASES, REAL_CASES)

const normalize = text => String(text).toLowerCase().replace(/[|()\[\]{}<>:"'`]/g, ' ').replace(/\s+/g, ' ').trim()
const expectedParts = answer => String(answer).split(/,\s*|\s+(?:vs\.?|->)\s+/i).map(normalize).filter(Boolean)

function emit() {
  const questions = ALL.map(item => ({
    case: item.name,
    file: item.name + '.compressed.txt',
    questions: item.facts.map(([question], index) => ({ id: item.name + ':' + index, question })),
  }))
  const answers = Object.fromEntries(ALL.map(item => [item.name, item.facts.map(() => '')]))
  writeFileSync(join(outDir, 'questions.json'), JSON.stringify(questions, null, 2) + '\n')
  writeFileSync(join(outDir, 'answers.json'), JSON.stringify(answers, null, 2) + '\n')
  process.stdout.write('wrote ' + ALL.length + ' cases to ' + outDir + '\n')
  process.stdout.write('questions: out/questions.json, answers template: out/answers.json\n')
}

function check(file) {
  const answers = JSON.parse(readFileSync(file, 'utf8'))
  let asked = 0
  let passed = 0
  const failures = []
  for (const item of ALL) {
    const given = answers[item.name]
    item.facts.forEach(([question, answer], index) => {
      asked++
      const reply = Array.isArray(given) ? given[index] : undefined
      const text = normalize(reply ?? '')
      const parts = expectedParts(answer)
      const ok = text.length > 0 && parts.every(part => text.includes(part))
      if (ok) passed++
      else failures.push(item.name + ' :: ' + question + ' :: expected "' + answer + '" got "' + String(reply ?? '(missing)').slice(0, 120) + '"')
    })
  }
  process.stdout.write('blind gate: ' + passed + '/' + asked + ' facts recovered\n')
  for (const failure of failures) process.stdout.write('  FAIL ' + failure + '\n')
  process.exit(passed === asked ? 0 : 1)
}

const checkIndex = process.argv.indexOf('--check')
if (process.argv.includes('--emit')) emit()
else if (checkIndex >= 0) check(process.argv[checkIndex + 1] || join(outDir, 'answers.json'))
else process.stdout.write('usage: node benchmarks/blind.mjs --emit | --check [answers.json]\n')
