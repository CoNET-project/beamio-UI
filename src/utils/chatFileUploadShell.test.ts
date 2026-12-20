// chat.fileUpload.v1 (FILE-568): uploadShellFile, shellFileKindOf, the photo-picker failure split, and the chat.tsx wiring.
// Coverage: the real uploadShellFile and uploadShellImage run against a synthetic native transport (requestNativeAck is
// mocked); synthetic ASCII data URLs only; no file, device, credential or network is used. The chat.tsx checks are static.
import * as fs from 'fs'
import * as path from 'path'
import { ethers } from 'ethers'
import { requestNativeAck } from '../services/nativeChatRouteRegister'
import { shellFileKindOf, uploadShellFile, uploadShellImage, type ShellFileKind } from './chatFileMessage'
import { nativeCaptureErrorText, nativePickerFailureReason } from '../pages/chat/chatFileDraftSend'

// The jsdom test environment has no TextEncoder; the keccak helper needs it at call time. Test-only shim.
import { TextEncoder as NodeTextEncoder } from 'util'
import { webcrypto } from 'crypto'
;(globalThis as any).TextEncoder = (globalThis as any).TextEncoder ?? NodeTextEncoder
// jsdom has no crypto.randomUUID in this runner; Node webcrypto provides it. Test-only shim.
;(globalThis as any).crypto = (globalThis as any).crypto?.randomUUID ? (globalThis as any).crypto : webcrypto

jest.mock('../services/nativeChatRouteRegister', () => ({ requestNativeAck: jest.fn() }))
// chatFileMessage.ts imports worker bridges that use import.meta; this test never reaches them.
jest.mock('../services/chatMediaWorkerBridge', () => ({ fetchAndDecryptFragment: jest.fn() }))
jest.mock('./mediaFragment', () => ({ runChatMediaTask: jest.fn() }))

const OWNER = '0xAbCdEf0123456789abcdef0123456789ABCDEF01'
const PEER = '0x' + '2'.repeat(40)
const PREFIX = 'data:application/octet-stream;base64,'
// 48,000 ASCII characters after the prefix: two 32768-character chunks.
const DATA_URL = PREFIX + 'QUJD'.repeat(12000)
const DIGEST = ethers.keccak256(ethers.toUtf8Bytes(DATA_URL))

type Req = Record<string, any>
const okAck = (result: Record<string, unknown>) => ({ kind: 'payload', payload: { type: 'ack', ok: true, result } })
const errAck = () => ({ kind: 'payload', payload: { type: 'ack', ok: false, error: 'native_failed' } })

// A synthetic native side: begin, chunk and finish acknowledge the bytes it was sent; hooks inject faults.
function fakeNative(dataUrl: string, hooks: {
	finishHash?: string
	badChunkReceived?: boolean
	failOp?: string
	onOp?: (op: string, req: Req) => void
} = {}) {
	const requests: Req[] = []
	const digest = ethers.keccak256(ethers.toUtf8Bytes(dataUrl))
	const mock = requestNativeAck as jest.Mock
	mock.mockReset()
	mock.mockImplementation(async (body: Req) => {
		requests.push(body)
		hooks.onOp?.(body.op, body)
		if (hooks.failOp === body.op) return errAck()
		if (body.op === 'begin') return okAck({ received: 0 })
		if (body.op === 'chunk') {
			const n = atob(body.data).length
			const received = body.offset + n
			return okAck({ received: hooks.badChunkReceived ? received - 1 : received })
		}
		if (body.op === 'finish') return okAck({ received: dataUrl.length, fragmentHash: hooks.finishHash ?? digest })
		return okAck({})
	})
	return { requests, digest }
}

const signal = () => new AbortController()

describe('shellFileKindOf: the plaintext type decides the kind (positive and reverse)', () => {
	it('application/pdf is pdf; video/* is video', () => {
		expect(shellFileKindOf({ type: 'application/pdf' })).toBe('pdf')
		expect(shellFileKindOf({ type: 'video/mp4' })).toBe('video')
		expect(shellFileKindOf({ type: 'video/quicktime' })).toBe('video')
	})
	it('images, other types and an empty type are not this command', () => {
		expect(shellFileKindOf({ type: 'image/png' })).toBeNull()
		expect(shellFileKindOf({ type: 'application/octet-stream' })).toBeNull()
		expect(shellFileKindOf({ type: '' })).toBeNull()
	})
})

describe('uploadShellFile positive: chatFileUpload with kind, verified fragmentHash, no image type', () => {
	it.each<ShellFileKind>(['pdf', 'video', 'voice'])('%s: begin, chunks and finish carry chatFileUpload, kind, one uploadId and the digest', async (kind) => {
		const { requests, digest } = fakeNative(DATA_URL)
		const progress: number[] = []
		const result = await uploadShellFile(OWNER, PEER, kind, DATA_URL, () => true, signal().signal, p => progress.push(p))
		expect(result).toBe(DIGEST)
		expect(digest).toBe(DIGEST)
		const ops = requests.map(r => r.op)
		expect(ops).toEqual(['begin', 'chunk', 'chunk', 'finish'])
		for (const r of requests) {
			expect(r.type).toBe('chatFileUpload')
			expect(r.kind).toBe(kind)
			expect(r.owner).toBe(OWNER.toLowerCase())
			expect(r.peer).toBe(PEER)
			expect(r.total).toBe(DATA_URL.length)
			expect(r.digest).toBe(DIGEST)
			expect(r.uploadId).toBe(requests[0].uploadId)
		}
		expect(requests[0].uploadId).toMatch(/^[0-9a-f]{32}$/)
		expect(requests.filter(r => r.op === 'chunk').map(r => r.offset)).toEqual([0, 32768])
		expect(progress[progress.length - 1]).toBe(1)
	})
	it('the image command is unchanged: uploadShellImage still sends chatImageUpload and no kind', async () => {
		const { requests } = fakeNative(DATA_URL)
		await expect(uploadShellImage(OWNER, PEER, DATA_URL, () => true, signal().signal, () => undefined)).resolves.toBe(DIGEST)
		expect(requests.every(r => r.type === 'chatImageUpload' && !('kind' in r))).toBe(true)
	})
})

describe('uploadShellFile reverse: refused before any request', () => {
	it.each([
		['kind image', 'image'],
		['kind empty', ''],
		['kind missing', undefined],
	])('%s is refused', async (_label, kind) => {
		const { requests } = fakeNative(DATA_URL)
		await expect(uploadShellFile(OWNER, PEER, kind as unknown as ShellFileKind, DATA_URL, () => true, signal().signal, () => undefined)).rejects.toThrow('invalid_input')
		expect(requests).toHaveLength(0)
	})
	it('an owner that is not an address is refused', async () => {
		const { requests } = fakeNative(DATA_URL)
		await expect(uploadShellFile('0x1234', PEER, 'pdf', DATA_URL, () => true, signal().signal, () => undefined)).rejects.toThrow('invalid_input')
		expect(requests).toHaveLength(0)
	})
	it('a peer that is not an address is refused', async () => {
		const { requests } = fakeNative(DATA_URL)
		await expect(uploadShellFile(OWNER, 'peer', 'video', DATA_URL, () => true, signal().signal, () => undefined)).rejects.toThrow('invalid_input')
		expect(requests).toHaveLength(0)
	})
	it('a data URL with another prefix is refused', async () => {
		const { requests } = fakeNative(DATA_URL)
		await expect(uploadShellFile(OWNER, PEER, 'pdf', 'data:image/png;base64,QUJD', () => true, signal().signal, () => undefined)).rejects.toThrow('invalid_input')
		expect(requests).toHaveLength(0)
	})
	it('a non-ASCII character in the data URL is refused', async () => {
		const { requests } = fakeNative(DATA_URL)
		await expect(uploadShellFile(OWNER, PEER, 'pdf', PREFIX + 'QUJD€', () => true, signal().signal, () => undefined)).rejects.toThrow('invalid_input')
		expect(requests).toHaveLength(0)
	})
	it('an aborted signal before start sends nothing', async () => {
		const { requests } = fakeNative(DATA_URL)
		const c = signal()
		c.abort()
		await expect(uploadShellFile(OWNER, PEER, 'pdf', DATA_URL, () => true, c.signal, () => undefined)).rejects.toThrow('cancelled')
		expect(requests).toHaveLength(0)
	})
})

describe('uploadShellFile reverse: failure never resolves to a hash and never sends twice', () => {
	it('a finish with a different fragmentHash rejects with upload_failed and does not retry', async () => {
		const { requests } = fakeNative(DATA_URL, { finishHash: '0x' + '9'.repeat(64) })
		await expect(uploadShellFile(OWNER, PEER, 'pdf', DATA_URL, () => true, signal().signal, () => undefined)).rejects.toThrow('upload_failed')
		expect(requests.filter(r => r.op === 'begin')).toHaveLength(1)
		expect(requests.filter(r => r.op === 'finish')).toHaveLength(1)
	})
	it('a chunk acknowledged with the wrong length rejects and sends no finish', async () => {
		const { requests } = fakeNative(DATA_URL, { badChunkReceived: true })
		await expect(uploadShellFile(OWNER, PEER, 'video', DATA_URL, () => true, signal().signal, () => undefined)).rejects.toThrow('upload_failed')
		expect(requests.some(r => r.op === 'finish')).toBe(false)
	})
	it('a not-ok ack rejects with upload_failed', async () => {
		fakeNative(DATA_URL, { failOp: 'chunk' })
		await expect(uploadShellFile(OWNER, PEER, 'pdf', DATA_URL, () => true, signal().signal, () => undefined)).rejects.toThrow('upload_failed')
	})
	it('a cancelled signal mid-upload rejects and sends one cancel for the same uploadId', async () => {
		const c = signal()
		const { requests } = fakeNative(DATA_URL, { onOp: (op) => { if (op === 'chunk') c.abort() } })
		await expect(uploadShellFile(OWNER, PEER, 'pdf', DATA_URL, () => true, c.signal, () => undefined)).rejects.toThrow('cancelled')
		const cancels = requests.filter(r => r.op === 'cancel')
		expect(cancels).toHaveLength(1)
		expect(cancels[0].uploadId).toBe(requests[0].uploadId)
		expect(cancels[0].kind).toBe('pdf')
		expect(requests.some(r => r.op === 'finish')).toBe(false)
	})
	it('an abort while a chunk ack is still in flight sends cancel at once, before the ack lands', async () => {
		const c = signal()
		let cancelSentWhilePending = false
		const { requests } = fakeNative(DATA_URL, {
			onOp: (op) => {
				if (op !== 'chunk') return
				c.abort()
				cancelSentWhilePending = requests.some(r => r.op === 'cancel')
			},
		})
		await expect(uploadShellFile(OWNER, PEER, 'video', DATA_URL, () => true, c.signal, () => undefined)).rejects.toThrow('cancelled')
		expect(cancelSentWhilePending).toBe(true)
		expect(requests.some(r => r.op === 'finish')).toBe(false)
	})
	it('a session change mid-upload (current() false) rejects, cancels, and never finishes', async () => {
		let live = true
		const { requests } = fakeNative(DATA_URL, { onOp: (op) => { if (op === 'chunk') live = false } })
		await expect(uploadShellFile(OWNER, PEER, 'video', DATA_URL, () => live, signal().signal, () => undefined)).rejects.toThrow('cancelled')
		expect(requests.filter(r => r.op === 'cancel')).toHaveLength(1)
		expect(requests.some(r => r.op === 'finish')).toBe(false)
	})
})

describe('photo picker failure split: reasons, approved interruption text, read banner otherwise (approved text)', () => {
	const ALBUM = 'The selected photo or video could not be read. Please try again.'
	const INTERRUPTED = 'Transfer interrupted. Please select the photo or video again.'
	it('reasons: read_failed, transfer_failed, cancelled and other are told apart', () => {
		expect(nativePickerFailureReason('file_read_failed')).toBe('read_failed')
		expect(nativePickerFailureReason('transfer_failed')).toBe('transfer_failed')
		expect(nativePickerFailureReason('cancelled')).toBe('cancelled')
		expect(nativePickerFailureReason('no_presenter')).toBe('other')
		expect(nativePickerFailureReason(undefined)).toBe('other')
	})
	it('transfer_failed shows the approved interruption text, verbatim', () => {
		expect(nativeCaptureErrorText('photoPicker', 'transfer_failed')).toBe(INTERRUPTED)
		expect(INTERRUPTED).toBe('Transfer interrupted. Please select the photo or video again.')
	})
	it('file_read_failed, no_presenter and unknown values keep the read banner, never the interruption text', () => {
		expect(nativeCaptureErrorText('photoPicker', 'file_read_failed')).toBe(ALBUM)
		expect(nativeCaptureErrorText('photoPicker', 'no_presenter')).toBe(ALBUM)
		expect(nativeCaptureErrorText('photoPicker', 'something_else')).toBe(ALBUM)
		expect(nativeCaptureErrorText('photoPicker', 'file_read_failed')).not.toBe(INTERRUPTED)
	})
	it('a cancelled pick still shows nothing; camera texts are unchanged', () => {
		expect(nativeCaptureErrorText('photoPicker', 'cancelled')).toBeNull()
		expect(nativeCaptureErrorText('cameraCapture', 'camera_unavailable')).toBe('Camera capture failed. Please try again.')
		expect(nativeCaptureErrorText('cameraCapture', 'transfer_failed')).toBe('Camera capture failed. Please try again.')
	})
	it('showing the interruption text resends and reopens nothing (fake native calls stay at 0)', () => {
		const mock = requestNativeAck as jest.Mock
		mock.mockClear()
		expect(nativeCaptureErrorText('photoPicker', 'transfer_failed')).toBe(INTERRUPTED)
		expect(nativeCaptureErrorText('photoPicker', 'file_read_failed')).toBe(ALBUM)
		expect(mock).toHaveBeenCalledTimes(0)
	})
})

describe('chat.tsx wiring (static, coverage type: source check)', () => {
	const chat = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
	const addStart = chat.indexOf('const addChatFiles = useCallback(')
	const addBody = chat.slice(addStart, chat.indexOf('addChatFilesRef.current = addChatFiles', addStart))

	it('the shell media pick is sniffed and split before routing; a folder or other pick keeps the single-job path', () => {
		expect(addBody).toMatch(/const incoming = shellAtStart \? await sniffShellFiles\(picked\) : picked/)
		expect(addBody).toMatch(/if \(shellAtStart && splitsIntoSingleJobs\(incoming, directory \|\| Boolean\(dropFolderHint\)\)\) \{\s*(?:\/\/ [^\n]*\n\s*)?await addShellPickInOrder\(\s*incoming,/)
		expect(chat).toMatch(/const readShellPickScope = \(\): ShellPickScope => \(\{\s*key: [^\n]*\s*live: !pageUnmountedRef\.current && !getChatAccessState\(\)\.locked,\s*\}\)/)
		expect(addBody).toMatch(/const shellScopeAtStart = readShellPickScope\(\)[\s\S]*await sniffShellFiles\(picked\)/)
		expect(addBody).toMatch(/if \(shellAtStart && !sameShellPickScope\(shellScopeAtStart, readShellPickScope\(\)\)\) \{\s*if \(source === 'camera'\) setNativeCameraProcessing\(false\)\s*return\s*\}/)
		expect(addBody).toMatch(/async file => \{ await addChatFilesRef\.current\?\.\(\[file\], null, source\) \}/)
	})
	it('a shell photo, video or PDF binds the guard before the shell hello is waited for, and the kind comes from the plaintext type', () => {
		const guard = addBody.indexOf('beginImageUpload(draftWallet')
		const wait = addBody.indexOf('await waitShellHello(controller.signal)')
		expect(guard).toBeGreaterThan(0)
		expect(wait).toBeGreaterThan(guard)
		expect(addBody).toMatch(/const shellKind = shellSingle \? shellFileKindOf\(incoming\[0\]\) : null/)
		expect(addBody).toMatch(/const imageGuard = shellSingle && \(incoming\[0\]\.type\.startsWith\('image\/'\) \|\| shellKind !== null \|\| shellAudio\)/)
	})
	it('the shell media hello waits its cold-start window, not the 10 s probe, and the probe is no longer read here', () => {
		expect(addBody).toMatch(/const shellHello = imageGuard \? await waitShellHello\(controller\.signal\) : null/)
		expect(addBody).not.toMatch(/probeNativeCapabilities|shellFileHello|shellFileUpload/)
	})
	it('the PDF or video branch uses uploadShellFile with the guard, reads no key, and throws instead of falling back', () => {
		const at = addBody.indexOf('if (shellKind || shellAudio) {')
		const end = addBody.indexOf("if (!shellHello.capabilities.includes('chat.imageUpload.v1'))")
		expect(at).toBeGreaterThan(0)
		expect(end).toBeGreaterThan(at)
		const branch = addBody.slice(at, end)
		expect(branch).toMatch(/uploadShellFile\(draftWallet, draftPeer, fileKind, encrypted\.dataUrl, imageGuard\.valid, controller\.signal, progressUpdate\)/)
		expect(branch).not.toMatch(/getSigningPrivateKeyArmor|signingValue|uploadEncryptedChatFileDataUrl/)
		expect(branch).toMatch(/throw new Error\('upload_failed'\)/)
		expect(branch).not.toMatch(/setFileError|setFileJobs|alert\(/)
	})
	it('the picture branch needs the declared chat.imageUpload.v1 and never falls back to the page key', () => {
		expect(addBody).toMatch(/if \(!shellHello\.capabilities\.includes\('chat\.imageUpload\.v1'\)\) throw new Error\('upload_failed'\)\s*if \(encrypted\.manifest\.count !== 1 \|\| encrypted\.manifest\.mediaKind !== 'image'\) throw new Error\('invalid image'\)\s*fragmentHash = await uploadShellImage\(draftWallet, draftPeer, encrypted\.dataUrl, imageGuard\.valid, controller\.signal, progressUpdate\)/)
		expect(addBody).toMatch(/if \(shellAtStart\) throw new Error\('upload_failed'\)\s*\n\s*const fileKey = getSigningPrivateKeyArmor\(profiles\[0\]\)/)
		expect(addBody).not.toMatch(/signingValue/)
	})
	it('a shell media failure shows a file text (internal codes never reach the user); other failures keep the existing mapping', () => {
		expect(addBody).toMatch(/const failedText = imageGuard\s*\n\s*\? shellMediaFailureText\(error\)/)
		expect(addBody).toMatch(/error\.message === 'upload_failed' \? tu\('upload_failed'\) : readFailureText\(error, directory\)/)
		expect(addBody).toMatch(/error: failedText/)
	})

	it('the photo-picker error handler only shows the text, then returns: no resend, no reopen (static)', () => {
		const at = chat.indexOf('const captureError = nativeCaptureErrorText(detail.action, detail.error)')
		expect(at).toBeGreaterThan(0)
		const block = chat.slice(at, at + 220)
		expect(block).toMatch(/const captureError = nativeCaptureErrorText\(detail\.action, detail\.error\)\s*if \(captureError\) setFileError\(captureError\)\s*return/)
		expect(block).not.toMatch(/addChatFiles|requestNativeAck|fileInputRef|photoInputRef|click\(\)/)
	})
})

describe('uploadShellFile kind voice (H11): the same chatFileUpload wire, kind "voice", never picked from a file type', () => {
	it('a voice upload that is not acknowledged is a failure, never a hash, and sends no second begin', async () => {
		const { requests } = fakeNative(DATA_URL, { failOp: 'finish' })
		await expect(uploadShellFile(OWNER, PEER, 'voice', DATA_URL, () => true, signal().signal, () => undefined)).rejects.toThrow('upload_failed')
		expect(requests.filter(r => r.op === 'begin')).toHaveLength(1)
	})
	it('shellFileKindOf never returns voice: a voice kind is given only by the voice send', () => {
		expect(shellFileKindOf({ type: 'audio/mp4' })).toBeNull()
		expect(shellFileKindOf({ type: 'audio/mpeg' })).toBeNull()
	})
})
