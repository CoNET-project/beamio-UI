// H11 round 2: the shell's voice channel holds one task at a time. Voice uploads queue in the page, in order; pdf is not queued.
// Coverage: the real uploadShellFile runs against a synthetic native side (requestNativeAck is mocked) that refuses a
// second voice begin while a voice task is open, as the SDK does. Synthetic ASCII data URLs only; no device or network.
import { ethers } from 'ethers'
import { requestNativeAck } from '../services/nativeChatRouteRegister'
import { encryptChatFiles, shellFileKindOf, uploadShellFile } from './chatFileMessage'
import { addShellPickInOrder, sniffShellFiles, splitsIntoSingleJobs, type ShellPickScope } from '../pages/chat/chatShellMediaUpload'

import { TextEncoder as NodeTextEncoder } from 'util'
import { webcrypto } from 'crypto'
;(globalThis as any).TextEncoder = (globalThis as any).TextEncoder ?? NodeTextEncoder
;(globalThis as any).crypto = (globalThis as any).crypto?.randomUUID ? (globalThis as any).crypto : webcrypto

jest.mock('../services/nativeChatRouteRegister', () => ({ requestNativeAck: jest.fn() }))
jest.mock('../services/chatMediaWorkerBridge', () => ({ fetchAndDecryptFragment: jest.fn() }))
jest.mock('./mediaFragment', () => ({ runChatMediaTask: jest.fn() }))

// jsdom's Blob has no arrayBuffer in this runner; FileReader gives the same bytes. Test-only shim.
if (typeof (Blob.prototype as { arrayBuffer?: unknown }).arrayBuffer !== 'function') {
	Object.defineProperty(Blob.prototype, 'arrayBuffer', {
		configurable: true,
		value: function arrayBuffer(this: Blob): Promise<ArrayBuffer> {
			return new Promise((resolve, reject) => {
				const reader = new FileReader()
				reader.onload = () => resolve(reader.result as ArrayBuffer)
				reader.onerror = () => reject(reader.error)
				reader.readAsArrayBuffer(this)
			})
		},
	})
}

const OWNER = '0xAbCdEf0123456789abcdef0123456789ABCDEF01'
const PEER = '0x' + '2'.repeat(40)
const PREFIX = 'data:application/octet-stream;base64,'
const dataOf = (block: string) => PREFIX + block.repeat(40)
const DATA_A = dataOf('QUJD')
const DATA_B = dataOf('WFla')
const DATA_C = dataOf('MTIz')
const digestOf = (dataUrl: string) => ethers.keccak256(ethers.toUtf8Bytes(dataUrl))

type Req = Record<string, any>
const okAck = (result: Record<string, unknown>) => ({ kind: 'payload', payload: { type: 'ack', ok: true, result } })
const errAck = () => ({ kind: 'payload', payload: { type: 'ack', ok: false, error: 'native_failed' } })

/**
 * A synthetic native voice channel with one task: a voice begin is refused while another voice task is open.
 * holdFirstBegin keeps the first voice begin unanswered until released; failFirstFinish refuses the first voice finish.
 */
function fakeVoiceChannel(opts: { holdFirstBegin?: Promise<void>; failFirstFinish?: boolean } = {}) {
	const log: Req[] = []
	const open = new Map<string, string>()
	let firstVoiceBegin = true
	let firstVoiceFinish = true
	const mock = requestNativeAck as jest.Mock
	mock.mockReset()
	mock.mockImplementation(async (body: Req) => {
		log.push({ ...body })
		if (body.op === 'begin') {
			const holdThis = body.kind === 'voice' && firstVoiceBegin
			if (body.kind === 'voice') firstVoiceBegin = false
			if (holdThis && opts.holdFirstBegin) await opts.holdFirstBegin
			const busy = body.kind === 'voice' && [...open.values()].some(kind => kind === 'voice')
			if (busy) return errAck()
			open.set(body.uploadId, body.kind)
			return okAck({ received: 0 })
		}
		if (body.op === 'chunk') {
			if (!open.has(body.uploadId)) return errAck()
			const n = atob(body.data).length
			return okAck({ received: body.offset + n })
		}
		if (body.op === 'finish') {
			const failThis = body.kind === 'voice' && firstVoiceFinish && !!opts.failFirstFinish
			if (body.kind === 'voice') firstVoiceFinish = false
			open.delete(body.uploadId)
			if (failThis) return errAck()
			return okAck({ received: body.total, fragmentHash: body.digest })
		}
		if (body.op === 'cancel') {
			open.delete(body.uploadId)
			return okAck({})
		}
		return errAck()
	})
	return { log, open }
}

const beginsOf = (log: Req[]) => log.filter(r => r.op === 'begin')
const indexOfOp = (log: Req[], op: string, uploadId: string) => log.findIndex(r => r.op === op && r.uploadId === uploadId)

describe('voice queue (H11 round 2): the shell voice channel holds one task, so voice uploads wait in order', () => {
	it('two voice uploads at once: the second begins after the first finished, and both succeed with their own digests', async () => {
		const channel = fakeVoiceChannel()
		const a = uploadShellFile(OWNER, PEER, 'voice', DATA_A, () => true, new AbortController().signal, () => undefined)
		const b = uploadShellFile(OWNER, PEER, 'voice', DATA_B, () => true, new AbortController().signal, () => undefined)
		await expect(a).resolves.toBe(digestOf(DATA_A))
		await expect(b).resolves.toBe(digestOf(DATA_B))
		const begins = beginsOf(channel.log)
		expect(begins).toHaveLength(2)
		expect(indexOfOp(channel.log, 'finish', begins[0].uploadId)).toBeLessThan(indexOfOp(channel.log, 'begin', begins[1].uploadId))
	})

	it('a pdf and a voice upload at once do not wait for each other', async () => {
		const channel = fakeVoiceChannel()
		const v = uploadShellFile(OWNER, PEER, 'voice', DATA_A, () => true, new AbortController().signal, () => undefined)
		const p = uploadShellFile(OWNER, PEER, 'pdf', DATA_B, () => true, new AbortController().signal, () => undefined)
		await expect(Promise.all([v, p])).resolves.toEqual([digestOf(DATA_A), digestOf(DATA_B)])
		const pdfBegin = beginsOf(channel.log).find(r => r.kind === 'pdf')!
		const voiceBegin = beginsOf(channel.log).find(r => r.kind === 'voice')!
		expect(indexOfOp(channel.log, 'begin', pdfBegin.uploadId)).toBeLessThan(indexOfOp(channel.log, 'finish', voiceBegin.uploadId))
	})

	it('a voice upload cancelled while it waits sends no begin and ends at once, before the first upload finishes', async () => {
		let release!: () => void
		const hold = new Promise<void>(resolve => { release = resolve })
		const channel = fakeVoiceChannel({ holdFirstBegin: hold })
		const aSignal = new AbortController().signal
		const bController = new AbortController()
		let aSettled = false
		const a = uploadShellFile(OWNER, PEER, 'voice', DATA_A, () => true, aSignal, () => undefined).finally(() => { aSettled = true })
		const b = uploadShellFile(OWNER, PEER, 'voice', DATA_B, () => true, bController.signal, () => undefined)
		bController.abort()
		await expect(b).rejects.toThrow('cancelled')
		expect(aSettled).toBe(false)
		expect(beginsOf(channel.log).map(r => r.uploadId)).toHaveLength(1)
		release()
		await expect(a).resolves.toBe(digestOf(DATA_A))
		expect(beginsOf(channel.log)).toHaveLength(1)
	})

	it('a session, account or lock change while it waits: the queued upload sends no begin and is cancelled when its turn comes', async () => {
		let release!: () => void
		const hold = new Promise<void>(resolve => { release = resolve })
		const channel = fakeVoiceChannel({ holdFirstBegin: hold })
		let live = true
		const a = uploadShellFile(OWNER, PEER, 'voice', DATA_A, () => true, new AbortController().signal, () => undefined)
		const b = uploadShellFile(OWNER, PEER, 'voice', DATA_B, () => live, new AbortController().signal, () => undefined)
		live = false
		release()
		await expect(a).resolves.toBe(digestOf(DATA_A))
		await expect(b).rejects.toThrow('cancelled')
		expect(beginsOf(channel.log)).toHaveLength(1)
	})

	it('a failed voice upload does not drag the next one: the next voice upload still begins and succeeds', async () => {
		const channel = fakeVoiceChannel({ failFirstFinish: true })
		const a = uploadShellFile(OWNER, PEER, 'voice', DATA_A, () => true, new AbortController().signal, () => undefined)
		const b = uploadShellFile(OWNER, PEER, 'voice', DATA_B, () => true, new AbortController().signal, () => undefined)
		await expect(a).rejects.toThrow('upload_failed')
		await expect(b).resolves.toBe(digestOf(DATA_B))
		expect(beginsOf(channel.log)).toHaveLength(2)
	})

	it('three voice uploads queue in the order they were started', async () => {
		const channel = fakeVoiceChannel()
		const signal = () => new AbortController().signal
		const results = await Promise.all([
			uploadShellFile(OWNER, PEER, 'voice', DATA_A, () => true, signal(), () => undefined),
			uploadShellFile(OWNER, PEER, 'voice', DATA_B, () => true, signal(), () => undefined),
			uploadShellFile(OWNER, PEER, 'voice', DATA_C, () => true, signal(), () => undefined),
		])
		expect(results).toEqual([digestOf(DATA_A), digestOf(DATA_B), digestOf(DATA_C)])
		expect(beginsOf(channel.log).map(r => r.digest)).toEqual([digestOf(DATA_A), digestOf(DATA_B), digestOf(DATA_C)])
	})
})

describe('mixed shell pick (H11 round 2): pdf + docx + m4a is two successes and one failure, in order', () => {
	const START: ShellPickScope = { key: 'acc|peerA', live: true }
	const mp42 = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0])

	it('the pick splits into one job per file; the m4a with no type is an audio file by its name and header', async () => {
		const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'a.pdf', { type: 'application/pdf' })
		const docx = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'b.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
		const m4a = new File([mp42], 'c.m4a', { type: '' })
		const sniffed = await sniffShellFiles([pdf, docx, m4a])
		expect(splitsIntoSingleJobs(sniffed, false)).toBe(true)
		expect(sniffed[2].type).toBe('audio/mp4')
	})

	it('the page sends pdf and m4a as their kinds and docx fails alone, in order: two successes, one failure', async () => {
		const channel = fakeVoiceChannel()
		const pdf = new File([new Uint8Array([0x25])], 'a.pdf', { type: 'application/pdf' })
		const docx = new File([new Uint8Array([0x50])], 'b.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
		const m4a = new File([mp42], 'c.m4a', { type: '' })
		const sniffed = await sniffShellFiles([pdf, docx, m4a])
		const outcomes: string[] = []
		const blocks = [DATA_A, DATA_B, DATA_C]
		await addShellPickInOrder(sniffed, START, () => START, async file => {
			// the page's kind choice for a shell file: pdf and video by their type, audio as voice; anything else is refused without a begin
			const kind = file.type === 'audio/mp4' ? 'voice' : shellFileKindOf(file)
			if (!kind) {
				outcomes.push(`${file.name}:failed`)
				return
			}
			try {
				await uploadShellFile(OWNER, PEER, kind, blocks[sniffed.indexOf(file)], () => true, new AbortController().signal, () => undefined)
				outcomes.push(`${file.name}:ok`)
			} catch {
				outcomes.push(`${file.name}:failed`)
			}
		})
		expect(outcomes).toEqual(['a.pdf:ok', 'b.docx:failed', 'c.m4a:ok'])
		expect(beginsOf(channel.log).map(r => r.kind)).toEqual(['pdf', 'voice'])
	})
})

describe('external audio file message (H11 round 2): the same file message, no mediaKind', () => {
	it('a declared audio/mp4 file with an mp42 header and a name with no audio extension keeps audio/mp4: the header never rewrites a declared audio type', async () => {
		const mp42 = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0])
		const declared = new File([mp42], 'memo', { type: 'audio/mp4' })
		const [out] = await sniffShellFiles([declared])
		// primitives only: a failing object comparison would print the jsdom File and crash the worker
		expect(out.type).toBe('audio/mp4')
		expect(out === declared).toBe(true)
	})
	it('a declared audio/mp4 file is encrypted as an ordinary file message with no mediaKind and its type is not rewritten', async () => {
		const mp42 = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0])
		const audio = new File([mp42], 'clip.m4a', { type: 'audio/mp4' })
		const sniffed = await sniffShellFiles([audio])
		expect(sniffed[0].type).toBe('audio/mp4')
		const { manifest } = await encryptChatFiles([sniffed[0]])
		expect(manifest.type).toBe('file_message_v1')
		expect(manifest).not.toHaveProperty('mediaKind')
		expect(manifest.files[0].name).toBe('clip.m4a')
	})
})
