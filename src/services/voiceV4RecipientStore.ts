import { idbKeyValueDb, type AtomicKeyValueDb } from './passcode/passcodeWrapStore'

const CURRENT = 'current'
const EOA = /^0x[0-9a-f]{40}$/
export const MAX_VOICE_V4_RECIPIENTS = 256

type Scope = { eoa: string; generation: number }
type RecipientAccounts = Record<string, [string, number][]>
type RecipientDocument = { active: Scope | null; accounts: RecipientAccounts }
type RecipientSnapshot = { scope: Scope; entries: Map<string, number>; nextExpiry?: number }

function invalidRecord(): never {
  throw new Error('voice_v4_recipient_record_invalid')
}

function scopeOf(eoa: unknown, generation: unknown): Scope {
  if (typeof eoa !== 'string' || !EOA.test(eoa) ||
      typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) invalidRecord()
  return {eoa, generation}
}

function recipientsOf(raw: unknown, now: number): Map<string, number> {
  if (!Array.isArray(raw) || raw.length > MAX_VOICE_V4_RECIPIENTS) invalidRecord()
  const result = new Map<string, number>()
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' ||
        !/^[0-9a-f]{16}$/.test(entry[0]) || !Number.isSafeInteger(entry[1])) invalidRecord()
    const [id, expiresAt] = entry
    if (now <= expiresAt) result.set(id, Math.max(expiresAt, result.get(id) ?? 0))
  }
  return result
}

function recipientCount(accounts: RecipientAccounts): number {
  return Object.values(accounts).reduce((count, entries) => count + entries.length, 0)
}

function documentOf(raw: unknown, now: number): RecipientDocument {
  if (raw === undefined) return {active: null, accounts: {}}
  if (!raw || typeof raw !== 'object') invalidRecord()
  if ('eoa' in raw && 'entries' in raw) {
    // The r14 document shares the same key and is migrated in the next transaction.
    const active = scopeOf(raw.eoa, 1)
    const entries = recipientsOf(raw.entries, now)
    return {active, accounts: entries.size ? {[active.eoa]: [...entries]} : {}}
  }
  const {active, accounts} = raw as Partial<RecipientDocument>
  if (!active || !accounts || typeof accounts !== 'object' || Array.isArray(accounts)) invalidRecord()
  const current = scopeOf(active.eoa, active.generation)
  const unexpired: RecipientAccounts = {}
  for (const [eoa, stored] of Object.entries(accounts)) {
    if (!EOA.test(eoa)) invalidRecord()
    const entries = recipientsOf(stored, now)
    if (entries.size) unexpired[eoa] = [...entries]
  }
  if (recipientCount(unexpired) > MAX_VOICE_V4_RECIPIENTS) invalidRecord()
  return {active: current, accounts: unexpired}
}

function snapshotOf(raw: unknown, now: number): RecipientSnapshot {
  const {active, accounts} = documentOf(raw, now)
  if (!active) invalidRecord()
  let nextExpiry: number | undefined
  for (const entries of Object.values(accounts)) {
    for (const [, expiry] of entries) nextExpiry = Math.min(nextExpiry ?? expiry, expiry)
  }
  return {scope: active, entries: new Map(accounts[active.eoa]), nextExpiry}
}

/** The active tab scope and all unexpired account partitions share one origin-local transaction. */
export function createVoiceV4RecipientStore(db: AtomicKeyValueDb) {
  async function updateCurrent(
    scope: Scope, now: number, change?: (accounts: RecipientAccounts) => boolean,
  ): Promise<RecipientSnapshot | null> {
    let accepted = false
    const saved = await db.update(CURRENT, raw => {
      const document = documentOf(raw, now)
      const {active} = document
      if (active?.eoa !== scope.eoa || active.generation !== scope.generation) {
        throw new Error('voice_v4_recipient_scope_changed')
      }
      accepted = change ? change(document.accounts) : true
      return document
    })
    return accepted ? snapshotOf(saved, now) : null
  }

  return {
    async activate(eoa: string, now: number): Promise<RecipientSnapshot> {
      const saved = await db.update(CURRENT, raw => {
        const document = documentOf(raw, now)
        if (document.active?.eoa !== eoa) {
          document.active = scopeOf(eoa, (document.active?.generation ?? 0) + 1)
        }
        return document
      })
      return snapshotOf(saved, now)
    },
    read(scope: Scope, now: number) {
      return updateCurrent(scope, now)
    },
    add(scope: Scope, ids: readonly string[], expiresAt: number, now: number) {
      return updateCurrent(scope, now, accounts => {
        const existing = accounts[scope.eoa]
        const next = new Map(existing)
        for (const id of ids) next.set(id, Math.max(next.get(id) ?? 0, expiresAt))
        // Keep every account's unexpired callbacks when a new call exceeds the origin-wide cap.
        if (recipientCount(accounts) - (existing?.length ?? 0) + next.size > MAX_VOICE_V4_RECIPIENTS) return false
        accounts[scope.eoa] = [...next]
        return true
      })
    },
  }
}

// Opening the migrated document with an r14 client fails at the database version check.
export const voiceV4RecipientStore = createVoiceV4RecipientStore(
  idbKeyValueDb('beamio-voice-recipients-v1', {version: 2, openTimeoutMs: 2_000}),
)
