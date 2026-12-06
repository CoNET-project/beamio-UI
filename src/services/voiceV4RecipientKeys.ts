import type { V4Channel } from '../../vendor/conet-chat-sdk/dist/voice-v4.js'
import { MAX_VOICE_V4_RECIPIENTS, voiceV4RecipientStore } from './voiceV4RecipientStore'

type RecipientChannel = Pick<V4Channel, 'tempPgpArmor' | 'tempPgpFpr'>
type RecipientScope = Awaited<ReturnType<typeof voiceV4RecipientStore.activate>>['scope']
const knownRecipients = new Map<string, Map<string, number>>()
let account: string | undefined
let accountGeneration = 0
let activation: Promise<RecipientScope | null> | undefined
let storageQueue: Promise<unknown> = Promise.resolve()
let cleanupTimer: ReturnType<typeof setTimeout> | undefined

const EOA = /^0x[0-9a-f]{40}$/
const usesOriginStore = (): boolean => typeof document !== 'undefined' || typeof indexedDB !== 'undefined'
const accountIsCurrent = (eoa: string): boolean => EOA.test(eoa) && (account === undefined || eoa === account)

function queueStorage<T>(work: () => Promise<T>): Promise<T> {
  const queued = storageQueue.then(work, work)
  storageQueue = queued
  return queued
}

function replaceKnownRecipients(eoa: string, next: Map<string, number>): Map<string, number> {
  let held = knownRecipients.get(eoa)
  if (!held) {
    held = new Map()
    knownRecipients.set(eoa, held)
  }
  held.clear()
  for (const [id, expiry] of next) held.set(id, expiry)
  return held
}

function scheduleCleanup(eoa: string, nextExpiry?: number): void {
  clearTimeout(cleanupTimer)
  cleanupTimer = undefined
  if (nextExpiry === undefined) return
  const delay = Math.min(2_147_483_647, Math.max(0, nextExpiry - Date.now() + 1))
  cleanupTimer = setTimeout(() => {
    cleanupTimer = undefined
    void loadVoiceV4Recipients(eoa, Date.now()).catch(() => undefined)
  }, delay)
}

function activateStorage(eoa: string): Promise<RecipientScope | null> {
  const generation = accountGeneration
  const pending = queueStorage(() => voiceV4RecipientStore.activate(eoa, Date.now()))
    .then(snapshot => {
      if (generation !== accountGeneration) return null
      replaceKnownRecipients(eoa, snapshot.entries)
      scheduleCleanup(eoa, snapshot.nextExpiry)
      return snapshot.scope
    }, () => null)
  activation = pending
  void pending.then(ok => { if (!ok && activation === pending) activation = undefined })
  return pending
}

export function switchVoiceV4RecipientAccount(eoa: string | undefined): void {
  const next = typeof eoa === 'string' && EOA.test(eoa) ? eoa : undefined
  // A confirmed account selects the active partition. An empty profile can be a reload or lock.
  if (account === next) return
  account = next
  accountGeneration++
  knownRecipients.clear()
  clearTimeout(cleanupTimer)
  cleanupTimer = undefined
  activation = undefined
  if (next && usesOriginStore()) void activateStorage(next)
}

function readyOriginScope(eoa: string): Promise<RecipientScope | null> {
  return account === eoa ? activation ?? activateStorage(eoa) : Promise.resolve(null)
}

export async function loadVoiceV4Recipients(eoa: string, now: number): Promise<ReadonlyMap<string, number> | undefined> {
  if (!accountIsCurrent(eoa)) return undefined
  if (!usesOriginStore()) return knownVoiceV4Recipients(eoa, now)
  const generation = accountGeneration
  const scope = await readyOriginScope(eoa)
  if (!scope || generation !== accountGeneration) throw new Error('voice_v4_recipient_storage_unavailable')
  return queueStorage(async () => {
    if (generation !== accountGeneration) throw new Error('voice_v4_recipient_scope_changed')
    const snapshot = await voiceV4RecipientStore.read(scope, now)
    if (!snapshot || generation !== accountGeneration) throw new Error('voice_v4_recipient_scope_changed')
    const held = replaceKnownRecipients(eoa, snapshot.entries)
    scheduleCleanup(eoa, snapshot.nextExpiry)
    return held
  })
}

async function channelRecipientIds(channel: RecipientChannel): Promise<string[]> {
  try {
    if (!channel.tempPgpArmor) return []
    const {readKey} = await import('openpgp')
    const key = await readKey({ armoredKey: channel.tempPgpArmor })
    if (key.getFingerprint() !== channel.tempPgpFpr) return []
    return key.getKeyIDs().map(id => id.toHex())
  } catch {
    return []
  }
}

/** Register before sending the signed material. Forget removes secrets elsewhere. */
export async function rememberVoiceV4Recipients(
  eoa: string, channels: readonly RecipientChannel[], expiresAt: number, now = Date.now(),
): Promise<boolean> {
  if (!accountIsCurrent(eoa) || !Number.isSafeInteger(expiresAt) || now > expiresAt) return false
  const generation = accountGeneration
  const scope = usesOriginStore() ? await readyOriginScope(eoa) : undefined
  if (scope === null) return false
  const ids = await Promise.all(channels.map(channelRecipientIds))
  if (generation !== accountGeneration || ids.some(group => group.length === 0)) return false
  const recipientIds = ids.flat()
  if (scope) {
    return queueStorage(async () => {
      if (generation !== accountGeneration) return false
      const snapshot = await voiceV4RecipientStore.add(scope, recipientIds, expiresAt, now)
      if (!snapshot || generation !== accountGeneration) return false
      replaceKnownRecipients(eoa, snapshot.entries)
      scheduleCleanup(eoa, snapshot.nextExpiry)
      return true
    }).catch(() => false)
  }
  const held = unexpiredRecipients(eoa, now)
  const next = new Map(held)
  for (const id of recipientIds) next.set(id, Math.max(held.get(id) ?? 0, expiresAt))
  if (next.size > MAX_VOICE_V4_RECIPIENTS) return false
  replaceKnownRecipients(eoa, next)
  return true
}

function unexpiredRecipients(eoa: string, now: number): Map<string, number> {
  const held = knownRecipients.get(eoa) ?? new Map<string, number>()
  for (const [id, until] of held) {
    if (now > until) held.delete(id)
  }
  if (!held.size) knownRecipients.delete(eoa)
  return held
}

export function knownVoiceV4Recipients(eoa: string, now: number): ReadonlyMap<string, number> | undefined {
  return accountIsCurrent(eoa) && knownRecipients.has(eoa) ? unexpiredRecipients(eoa, now) : undefined
}

/** Read PKESK recipients without decrypting the OpenPGP body. */
export async function voiceV4RecipientIds(armor: unknown): Promise<string[]> {
  if (typeof armor !== 'string' || !armor.trimStart().startsWith('-----BEGIN PGP MESSAGE-----')) return []
  try {
    const {readMessage} = await import('openpgp')
    const message = await readMessage({ armoredMessage: armor })
    return message.getEncryptionKeyIDs().map(id => id.toHex()).filter(id => id !== '0000000000000000')
  } catch {
    return []
  }
}

/** Read PKESK recipient key IDs without decrypting: every ID as written (the anonymous wildcard included); undefined when the armor does not parse. */
export async function voiceV4RawRecipientIds(armor: string): Promise<string[] | undefined> {
  try {
    const {readMessage} = await import('openpgp')
    const message = await readMessage({ armoredMessage: armor })
    return message.getEncryptionKeyIDs().map(id => id.toHex())
  } catch {
    return undefined
  }
}

/** The account's own PGP key IDs: the primary key and every subkey, lowercase hex. undefined when the material is empty or unreadable. */
export async function accountPgpKeyIds(publicArmor: string): Promise<ReadonlySet<string> | undefined> {
  if (!publicArmor) return undefined
  try {
    const {readKey} = await import('openpgp')
    const key = await readKey({ armoredKey: publicArmor })
    return new Set(key.getKeyIDs().map(id => id.toHex()))
  } catch {
    return undefined
  }
}

export async function matchingVoiceV4Recipients<T extends RecipientChannel>(
  channels: readonly T[], recipientIds: readonly string[],
): Promise<T[]> {
  const channelIds = await Promise.all(channels.map(channelRecipientIds))
  return channels.filter((_, index) => channelIds[index].some(id => recipientIds.includes(id)))
}
