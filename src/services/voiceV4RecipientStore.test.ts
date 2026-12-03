import { IDBFactory } from 'fake-indexeddb'
import { idbKeyValueDb } from './passcode/passcodeWrapStore'
import { createVoiceV4RecipientStore, MAX_VOICE_V4_RECIPIENTS, voiceV4RecipientStore } from './voiceV4RecipientStore'

import { loadVoiceV4Recipients, switchVoiceV4RecipientAccount } from './voiceV4RecipientKeys'

const nodeV8 = require('node:v8')
Object.defineProperty(globalThis, 'structuredClone', {configurable:true, value:(value: unknown) => nodeV8.deserialize(nodeV8.serialize(value))})

const alice = '0x' + '11'.repeat(20)
const bob = '0x' + '22'.repeat(20)
const id = (n: number) => n.toString(16).padStart(16, '0')

const originalIdb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
beforeEach(() => Object.defineProperty(globalThis, 'indexedDB', {configurable:true, value:new IDBFactory()}))
afterEach(() => {
  if (originalIdb) Object.defineProperty(globalThis, 'indexedDB', originalIdb)
  else delete (globalThis as {indexedDB?: IDBFactory}).indexedDB
})

test('the same account reopens its recipient IDs, then removes them from disk one millisecond after expiry', async () => {
  const db = idbKeyValueDb('voice-r14-test')
  const original = createVoiceV4RecipientStore(db)
  const first = await original.activate(alice, 100)
  expect(await original.add(first.scope, [id(1)], 200, 100)).toBeTruthy()
  const reloaded = createVoiceV4RecipientStore(idbKeyValueDb('voice-r14-test'))
  const restored = await reloaded.activate(alice, 200)
  expect(restored.entries).toEqual(new Map([[id(1), 200]]))
  expect(restored.scope).toEqual(first.scope)
  expect((await reloaded.read(restored.scope, 201))?.entries).toEqual(new Map())
  expect(await db.get('current')).toEqual({active:restored.scope, accounts:{}})
})

test('switching accounts preserves unexpired isolated records and leaves old tab scopes stale after switching back', async () => {
  const first = createVoiceV4RecipientStore(idbKeyValueDb('voice-r14-test'))
  const next = createVoiceV4RecipientStore(idbKeyValueDb('voice-r14-test'))
  const stale = (await first.activate(alice, 100)).scope
  await first.add(stale, [id(1)], 200, 100)
  const switched = await next.activate(bob, 100)
  expect(switched.entries).toEqual(new Map())
  await expect(first.read(stale, 101)).rejects.toThrow('voice_v4_recipient_scope_changed')
  await expect(first.add(stale, [id(2)], 200, 101)).rejects.toThrow('voice_v4_recipient_scope_changed')
  expect((await next.add(switched.scope, [id(3)], 200, 101))?.entries).toEqual(new Map([[id(3), 200]]))
  const restored = await next.activate(alice, 102)
  expect(restored.entries).toEqual(new Map([[id(1), 200]]))
  await expect(first.read(stale, 102)).rejects.toThrow('voice_v4_recipient_scope_changed')
  await expect(first.add(stale, [id(2)], 200, 102)).rejects.toThrow('voice_v4_recipient_scope_changed')
  expect((await next.read(restored.scope, 102))?.entries).toEqual(new Map([[id(1), 200]]))
  expect((await next.activate(bob, 200)).entries).toEqual(new Map([[id(3), 200]]))
  expect((await next.activate(alice, 201)).entries).toEqual(new Map())
})

test('r14 current is migrated even when opening another account first, and the old client cannot overwrite it', async () => {
  const legacy = idbKeyValueDb('beamio-voice-recipients-v1')
  await legacy.put('current', {eoa:alice, entries:[[id(1), 200], [id(2), 99]]})
  expect((await voiceV4RecipientStore.activate(bob, 100)).entries).toEqual(new Map())
  await expect(legacy.put('current', {eoa:bob, entries:[]})).rejects.toThrow('passcode_db_open_failed')
  expect((await voiceV4RecipientStore.activate(alice, 200)).entries).toEqual(new Map([[id(1), 200]]))
})

test('a blocked upgrade and a queued open fail closed and can be retried after the old connection closes', async () => {
  const name = 'beamio-voice-recipients-v1'
  await idbKeyValueDb(name).put('current', {eoa:alice, entries:[[id(1), 200]]})
  const oldConnection = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    await expect(voiceV4RecipientStore.activate(bob, 100)).rejects.toThrow('passcode_db_open_blocked')
    const queued = createVoiceV4RecipientStore(idbKeyValueDb(name, {version: 2, openTimeoutMs: 50}))
    await expect(queued.activate(bob, 100)).rejects.toThrow('passcode_db_open_timeout')
  } finally {
    oldConnection.close()
  }
  expect((await voiceV4RecipientStore.activate(alice, 100)).entries).toEqual(new Map([[id(1), 200]]))
})

test('the origin-wide cap preserves unexpired IDs even when another account tries to register', async () => {
  const store = createVoiceV4RecipientStore(idbKeyValueDb('voice-r14-test'))
  const {scope} = await store.activate(alice, 100)
  const ids = Array.from({length:MAX_VOICE_V4_RECIPIENTS}, (_, i) => id(i + 1))
  const full = await store.add(scope, ids, 200, 100)
  expect(full?.entries.size).toBe(MAX_VOICE_V4_RECIPIENTS)
  expect(await store.add(scope, [id(1), id(ids.length + 1)], 300, 199)).toBeNull()
  const bobScope = (await store.activate(bob, 199)).scope
  expect(await store.add(bobScope, [id(1)], 300, 200)).toBeNull()
  const restored = await store.activate(alice, 200)
  expect(restored.entries).toEqual(full?.entries)
  const freshBob = await store.activate(bob, 201)
  expect((await store.add(freshBob.scope, [id(ids.length + 1)], 300, 201))?.entries)
    .toEqual(new Map([[id(ids.length + 1), 300]]))
  expect((await store.activate(alice, 201)).entries).toEqual(new Map())
})

test('the active page timer deletes expired IDs from an inactive partition without a new chat arrival', async () => {
  const now = Date.now()
  const {scope} = await voiceV4RecipientStore.activate(alice, now)
  await voiceV4RecipientStore.add(scope, [id(1)], now + 600, now)
  switchVoiceV4RecipientAccount(bob)
  try {
    expect(await loadVoiceV4Recipients(bob, now)).toEqual(new Map())
    const db = idbKeyValueDb('beamio-voice-recipients-v1', {version: 2, openTimeoutMs: 2_000})
    expect(await db.get('current')).toMatchObject({active:{eoa:bob}, accounts:{[alice]:[[id(1), now + 600]]}})
    await new Promise(resolve => setTimeout(resolve, 750))
    // A direct, non-mutating read proves the timer already cleaned up the disk record.
    expect(await db.get('current')).toEqual({active:{eoa:bob, generation:2}, accounts:{}})
  } finally {
    switchVoiceV4RecipientAccount(undefined)
  }
})
