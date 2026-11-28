import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

// The installed CLI emits a Markdown introduction before its ambient declaration.
// Keep that saved contract as review evidence, not a second hand-maintained API.
const input = '.amp/in/plugin-api.d.ts'
const output = '.amp/in/typecheck-plugin-contract.d.ts'
const source = readFileSync(input, 'utf8')
const start = source.indexOf("declare module '@ampcode/plugin'")
if (start < 0) throw new Error(`No plugin declaration in ${input}; save amp plugins show-docs there first`)
mkdirSync('.amp/in', { recursive: true })
writeFileSync(output, source.slice(start))
try {
  console.log(`Installed API contract SHA-256 ${createHash('sha256').update(source).digest('hex')}`)
  const result = Bun.spawnSync([process.execPath, 'node_modules/typescript/bin/tsc', '--noEmit', '--strict', '--skipLibCheck', '--target', 'esnext', '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'bun', output, 'amp-guard/index.ts', 'tests/checkpoint.test.ts', 'tests/hooks.test.ts', 'scripts/typecheck.ts'], { stdout: 'inherit', stderr: 'inherit' })
  process.exitCode = result.exitCode
} finally { rmSync(output, { force: true }) }
