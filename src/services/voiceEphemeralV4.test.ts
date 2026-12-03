/** @jest-environment node */
import { webcrypto } from 'crypto'
import { createMessage, encrypt, readKey } from 'openpgp'
import { createBrowserVoiceEphemeralV4, parseVoicePrepareAck } from './voiceEphemeralV4'
if (!(globalThis as {crypto?: unknown}).crypto) (globalThis as {crypto?: unknown}).crypto = webcrypto
const A = '1'.repeat(32), B = '2'.repeat(32)
describe('browser ephemeral V4 state', () => {
  test('r2 shell Prepare ACK has result.channel without nested ok', () => {
    const channel={sid:A,key:Buffer.alloc(32,1).toString('base64'),wk:Buffer.alloc(32,2).toString('base64'),temp:'0x'+'11'.repeat(20),tempPgpFpr:''}
    expect(parseVoicePrepareAck({ok:true,result:{channel}},A)).toEqual({ok:true,channel})
    expect(parseVoicePrepareAck({ok:true,result:{ok:true,channel}},A)).toEqual({ok:false,error:'not_ready'})
    expect(parseVoicePrepareAck({ok:true,result:{channel:{...channel,sid:B}}},A)).toEqual({ok:false,error:'not_ready'})
  })
  test('distinct channels, PGP decrypt, temp signature and idempotent forget', async () => {
    const store = createBrowserVoiceEphemeralV4()
    const a = await store.prepare({role:'caller',sid:A,needPgp:true})
    const b = await store.prepare({role:'caller',sid:B,needPgp:true})
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(a.channel.temp).not.toBe(b.channel.temp)
    expect(a.channel.tempPgpFpr).not.toBe(b.channel.tempPgpFpr)
    const pub = await readKey({armoredKey:a.channel.tempPgpArmor!})
    const armor = await encrypt({message:await createMessage({text:'inner V4'}),encryptionKeys:pub})
    expect(await store.decryptInner({sid:A,armor:String(armor)})).toEqual({ok:true,plaintext:'inner V4'})
    expect((await store.tempSig({sid:A,text:'listen'})).ok).toBe(true)
    expect(await store.prepare({role:'caller',sid:A,needPgp:true})).toEqual({ok:false,error:'bad_request'})
    expect(await store.forget({sid:A})).toEqual({ok:true})
    expect(await store.forget({sid:A})).toEqual({ok:true})
    expect(await store.tempSig({sid:A,text:'listen'})).toEqual({ok:false,error:'unknown_sid'})
    expect(await store.decryptInner({sid:A,armor:String(armor)})).toEqual({ok:false,error:'unknown_sid'})
  })
  test('bad arguments fail without creating state', async () => {
    const store = createBrowserVoiceEphemeralV4()
    expect(await store.prepare({role:'caller',sid:'wrong',needPgp:true})).toEqual({ok:false,error:'bad_request'})
    expect(await store.tempSig({sid:B,text:''})).toEqual({ok:false,error:'bad_request'})
    expect(await store.tempSig({sid:B,text:'x'.repeat(4097)})).toEqual({ok:false,error:'bad_request'})
  })
})
