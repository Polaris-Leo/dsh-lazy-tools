// Runs before importing plugin code, even for a single spec. Each fork owns its cwd.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll } from 'vitest'

const original = process.cwd()
for (const key of Object.keys(process.env)) {
  if (!/^(PATH|SystemRoot|ComSpec|PATHEXT|LANG|LC_ALL|TZ|NODE_ENV|VITEST(?:_.*)?)$/i.test(key)) {
    delete process.env[key]
  }
}
const root = mkdtempSync(join(realpathSync(tmpdir()), 'lazy-tools-test-'))
afterAll(() => {
  process.chdir(original)
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})
function directory(name: string) {
  const dir = join(root, name)
  mkdirSync(dir, { mode: 0o700 })
  if (realpathSync(dir) !== dir) throw Error('Unexpected test directory')
  return dir
}
const home = directory('user')
const tmp = directory('tmp')
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp,
  APPDATA: directory('roaming'), LOCALAPPDATA: directory('local'),
  DSH_HOME: directory('dsh'), DSH_TELEMETRY_DISABLED: '1',
})
process.chdir(directory('project'))
