/** Local runtime diagnostics snapshot. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { STATUS_DIR } from './constants.js'

/** Last published runtime snapshot, mirrored to a local diagnostics file. */
let runtimeStatus = {
  state: 'starting',
  detail: '',
  username: '',
  updatedAt: new Date().toISOString(),
  transport: 'https-ipv4',
  version: '0.4.1-workain.1',
  agentBridge: 'v1',
  codeRevision: 'goal-panel-mirror',
  lastPollAt: 0,
  lastMessageAt: 0,
  lastChatId: null,
  lastFromId: null,
  lastUpdateType: null,
  lastUpdateAt: 0,
  lastOutcome: null,
}

/** The last snapshot actually written, serialized without `updatedAt`. */
let lastWrittenKey

/**
 * Serialize a snapshot for change detection. `updatedAt` is excluded so that a
 * publish which only refreshes the timestamp is recognized as a no-op.
 * @param status - snapshot to serialize.
 * @returns a stable comparison key.
 */
function contentKey(status) {
  const { updatedAt: _updatedAt, ...rest } = status
  return JSON.stringify(rest)
}

/**
 * Persist a local runtime snapshot for diagnostics. This file is intentionally
 * separate from the user settings: status changes must never rewrite the
 * profile patch or trigger a configuration reload.
 *
 * A publish that changes nothing but `updatedAt` is skipped entirely, both in
 * memory and on disk: periodic re-publishes of an unchanged state (a retry
 * loop with no token, a repeating error) must not touch DSH_HOME, or the Host
 * that bundles this plugin can never be considered idle. `updatedAt` therefore
 * means "when the snapshot last changed".
 * @param patch - fields to merge into the current snapshot.
 * @returns resolves after the best-effort write.
 */
async function publishStatus(patch) {
  const next = { ...runtimeStatus, ...patch }
  const key = contentKey(next)
  if (key === lastWrittenKey) return
  runtimeStatus = { ...next, updatedAt: new Date().toISOString() }
  lastWrittenKey = key
  try {
    await mkdir(STATUS_DIR, { recursive: true })
    await writeFile(join(STATUS_DIR, 'status.json'), JSON.stringify(runtimeStatus, null, 2) + '\n', { mode: 0o600 })
  } catch {
    // Diagnostics must never take the runtime down. Forget the key so the
    // next publish retries the write instead of treating it as a no-op.
    lastWrittenKey = undefined
  }
}

export { runtimeStatus, publishStatus }
