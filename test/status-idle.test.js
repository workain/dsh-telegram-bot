/**
 * hc#2239: status.json must not be rewritten while nothing but `updatedAt`
 * changes. A Host bundling this plugin treats any write under DSH_HOME as
 * activity, so a token-less retry loop that rewrote the file every ~5-20 s
 * kept the Host awake forever.
 */
import './setup-home.js'
import assert from 'node:assert/strict'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import test, { mock } from 'node:test'
import { STATUS_DIR } from '../src/constants.js'
import { publishStatus, runtimeStatus } from '../src/status.js'
import { makeHost } from './fakes.js'

const STATUS_FILE = join(STATUS_DIR, 'status.json')

/** Count writes to status.json by wrapping the built-in fs/promises export. */
const originalWriteFile = fsPromises.writeFile
let statusWrites = 0
fsPromises.writeFile = async (path, ...rest) => {
  if (String(path) === STATUS_FILE) statusWrites += 1
  return originalWriteFile(path, ...rest)
}
syncBuiltinESMExports()

/** Let pending promise chains and fs callbacks settle without using timers. */
async function flush(rounds = 20) {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

/** Flush until `done()` holds (real fs I/O may need many turns), then settle. */
async function flushUntil(done, limit = 5000) {
  for (let i = 0; i < limit && !done(); i += 1) await new Promise((resolve) => setImmediate(resolve))
  await flush(50)
}

test('repeated identical publishes write status.json once', async () => {
  const before = statusWrites
  await publishStatus({ state: 'idle', detail: 'unit-test idle' })
  const firstUpdatedAt = runtimeStatus.updatedAt
  assert.equal(statusWrites - before, 1)
  await new Promise((resolve) => setTimeout(resolve, 5))
  for (let i = 0; i < 5; i += 1) await publishStatus({ state: 'idle', detail: 'unit-test idle' })
  assert.equal(statusWrites - before, 1, 'a publish that only refreshes updatedAt must not write')
  assert.equal(runtimeStatus.updatedAt, firstUpdatedAt, 'updatedAt marks the last real change')

  await publishStatus({ state: 'idle', detail: 'unit-test idle 2' })
  assert.equal(statusWrites - before, 2, 'a real change is still written')
  const onDisk = JSON.parse(await fsPromises.readFile(STATUS_FILE, 'utf8'))
  assert.equal(onDisk.detail, 'unit-test idle 2')
})

test('token-less start plus retries writes status.json at most twice', async () => {
  const host = makeHost()
  let resolveCalls = 0
  const credentials = { resolve: async () => { resolveCalls += 1; return undefined } }
  const get = host.ctx.get
  host.ctx.get = (name) => (name === 'credentials' ? credentials : get(name))
  delete process.env.TELEGRAM_TEST_NO_TOKEN
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const before = statusWrites
    const { apply } = await import('../src/index.js')
    apply(host.ctx, {
      enabled: true,
      tokenRef: 'TELEGRAM_TEST_NO_TOKEN',
      allowedUsers: ['42'],
      allowedChats: ['100'],
      cwd: '/tmp/default-workspace',
      language: 'en',
    })
    await flushUntil(() => resolveCalls >= 1)
    const RETRIES = 6
    for (let i = 0; i < RETRIES; i += 1) {
      mock.timers.tick(5000)
      await flushUntil(() => resolveCalls >= i + 2)
    }
    assert.ok(resolveCalls >= RETRIES, `start was retried (token resolved ${resolveCalls} times)`)
    const writes = statusWrites - before
    assert.ok(writes >= 1 && writes <= 2, `status.json written ${writes} times across ${resolveCalls} starts`)
    const onDisk = JSON.parse(await fsPromises.readFile(STATUS_FILE, 'utf8'))
    assert.equal(onDisk.state, 'idle')
    assert.equal(onDisk.detail, 'TELEGRAM_BOT_TOKEN is not configured')
  } finally {
    host.cleanup()
    mock.timers.reset()
  }
})
