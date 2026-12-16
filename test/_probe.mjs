import { createConfig, decideCompression } from '../index.js'
const config = createConfig({})
const text = Array.from({ length: 900 }, (_, i) => String(i + 1).padStart(4, ' ') + '\tconst value' + i + ' = compute(' + i + ')').join('\n')
console.log('input bytes', Buffer.byteLength(text))
const selection = decideCompression({ toolName: 'read', args: { file_path: 'src/big.ts' }, content: [{ type: 'text', text }], value: undefined, isError: false, config, recallId: 'probe-1' })
if (!selection) { console.log('no compression'); process.exit(0) }
const out = selection.content.map(b => b.text).join('')
console.log('output bytes', Buffer.byteLength(out), 'adapter', selection.adapter)
console.log(out.slice(0, 160))
console.log('...')
console.log(out.slice(-260))
