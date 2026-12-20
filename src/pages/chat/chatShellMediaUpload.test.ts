// Shell media picks (0.53.99): header and name type confirmation, one job per file for a multi-file shell pick,
// the cold-start hello window, and the failure text. Real functions run; the native bridge is a synthetic window object.
import {
	HELLO_WINDOW_MS,
	resetSharedHelloForTest,
} from '@/services/nativeChatRouteRegister'
import { FILE_EMPTY_TEXT, FILE_READ_FAILED_TEXT } from './chatFileReadError'
import {
	addShellPickInOrder,
	shellMediaFailureText,
	sniffShellFiles,
	splitsIntoSingleJobs,
	waitShellHello,
	type ShellPickScope,
} from './chatShellMediaUpload'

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

const ascii = (text: string): number[] => Array.from(text, ch => ch.charCodeAt(0))
// An ISO-BMFF header: size, 'ftyp', major brand, minor version.
const ftyp = (brand: string): number[] => [0, 0, 0, 0x18, ...ascii('ftyp'), ...ascii(brand), 0, 0, 0, 0]
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]
const HEIC = ftyp('heic')
const MOV = ftyp('qt  ')
const MP4 = ftyp('isom')
const PDF = ascii('%PDF-1.7\n%')
const DOCX = [0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0, 0, 0]
const TEXT = ascii('plain words, no header')

function fileOf(bytes: number[], name: string, type: string): File {
	return new File([new Uint8Array(bytes)], name, { type })
}

describe('sniffShellFiles: a missing, generic or unrecognised type is set from the header, then the name', () => {
	it('an iPhone photo (octet-stream, camera-style name) with a HEIC header becomes image/heic', async () => {
		const file = fileOf(HEIC, 'camera-1734.octet-stream', 'application/octet-stream')
		const [out] = await sniffShellFiles([file])
		expect(out.type).toBe('image/heic')
		expect(out.name).toBe(file.name)
		expect(out.size).toBe(file.size)
	})
	it('an empty type with a JPEG header becomes image/jpeg', async () => {
		const [out] = await sniffShellFiles([fileOf(JPEG, 'photo', '')])
		expect(out.type).toBe('image/jpeg')
	})
	it('octet-stream with a PNG header becomes image/png', async () => {
		const [out] = await sniffShellFiles([fileOf(PNG, 'shot.bin', 'application/octet-stream')])
		expect(out.type).toBe('image/png')
	})
	it('a live photo handed over as a movie (octet-stream, MOV header) becomes video/quicktime', async () => {
		const [out] = await sniffShellFiles([fileOf(MOV, 'live.mov', 'application/octet-stream')])
		expect(out.type).toBe('video/quicktime')
	})
	it('an MP4 header in octet-stream becomes video/mp4', async () => {
		const [out] = await sniffShellFiles([fileOf(MP4, 'clip', 'application/octet-stream')])
		expect(out.type).toBe('video/mp4')
	})
	it('a PDF header in octet-stream becomes application/pdf', async () => {
		const [out] = await sniffShellFiles([fileOf(PDF, 'scan', 'application/octet-stream')])
		expect(out.type).toBe('application/pdf')
	})
	it('with no known header, the name extension decides (clip.mp4 and doc.pdf)', async () => {
		const [mp4, pdf] = await sniffShellFiles([
			fileOf(TEXT, 'clip.mp4', ''),
			fileOf(TEXT, 'doc.pdf', 'application/octet-stream'),
		])
		expect(mp4.type).toBe('video/mp4')
		expect(pdf.type).toBe('application/pdf')
	})
	it('the header wins over the name (JPEG bytes named .png are image/jpeg)', async () => {
		const [out] = await sniffShellFiles([fileOf(JPEG, 'wrong.png', '')])
		expect(out.type).toBe('image/jpeg')
	})
	it('a declared picture, video or PDF type is kept as it is', async () => {
		const file = fileOf(HEIC, 'a.heic', 'image/jpeg')
		const [out] = await sniffShellFiles([file])
		expect(out).toBe(file)
		expect(out.type).toBe('image/jpeg')
	})
	it('contract-external files keep their type and object: a docx, and an octet-stream zip', async () => {
		const docx = fileOf(DOCX, 'a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
		const zip = fileOf(DOCX, 'bundle.zip', 'application/octet-stream')
		const [a, b] = await sniffShellFiles([docx, zip])
		expect(a).toBe(docx)
		expect(b).toBe(zip)
		expect(b.type).toBe('application/octet-stream')
	})
	it('a folder file is never retyped', async () => {
		const file = fileOf(JPEG, 'a.bin', 'application/octet-stream')
		Object.defineProperty(file, 'webkitRelativePath', { value: 'dir/a.bin', configurable: true })
		const [out] = await sniffShellFiles([file])
		expect(out).toBe(file)
	})
})

describe('splitsIntoSingleJobs: several shell media files are taken one job each', () => {
	const pic = () => fileOf(JPEG, 'p.jpg', 'image/jpeg')
	it('three shell pictures are split', () => {
		expect(splitsIntoSingleJobs([pic(), pic(), pic()], false)).toBe(true)
	})
	it('a photo, a video and a PDF together are split too', () => {
		const files = [pic(), fileOf(MP4, 'v.mp4', 'video/mp4'), fileOf(PDF, 'd.pdf', 'application/pdf')]
		expect(splitsIntoSingleJobs(files, false)).toBe(true)
	})
	it('one file is never split', () => {
		expect(splitsIntoSingleJobs([pic()], false)).toBe(false)
	})
	it('a mixed pick with one supported item is split: the picture uploads, the docx fails alone (it does not block the rest)', () => {
		const docx = fileOf(DOCX, 'a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
		expect(splitsIntoSingleJobs([pic(), docx], false)).toBe(true)
	})
	it('a pick with no supported item keeps one job (it fails as one)', () => {
		const docx = fileOf(DOCX, 'a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
		const zip = fileOf(DOCX, 'b.zip', 'application/zip')
		expect(splitsIntoSingleJobs([docx, zip], false)).toBe(false)
	})
	it('a folder selection is never split', () => {
		expect(splitsIntoSingleJobs([pic(), pic()], true)).toBe(false)
	})
})

describe('shellMediaFailureText: our short codes never reach the user; sentences and the empty-file text do', () => {
	it('an internal code (upload_failed) shows the file read text', () => {
		expect(shellMediaFailureText(new Error('upload_failed'))).toBe(FILE_READ_FAILED_TEXT)
	})
	it('a signing or hello code (signing key unavailable) shows the file read text', () => {
		expect(shellMediaFailureText(new Error('signing key unavailable'))).toBe(FILE_READ_FAILED_TEXT)
	})
	it('a sentence from the encryption step is kept', () => {
		const text = 'These files are too large to upload safely. Please choose fewer or smaller files.'
		expect(shellMediaFailureText(new Error(text))).toBe(text)
	})
	it('the empty-file text is kept', () => {
		expect(shellMediaFailureText(new Error(FILE_EMPTY_TEXT))).toBe(FILE_EMPTY_TEXT)
	})
	it('a DOM read error shows the file read text, never the raw DOM message', () => {
		const dom = new DOMException('The requested file could not be read.', 'NotReadableError')
		expect(shellMediaFailureText(dom)).toBe(FILE_READ_FAILED_TEXT)
	})
})

// The real native transport: a window object that takes the hello command and an injected chatModuleEvent ack.
describe('waitShellHello: the cold-start window, not the 10 s classification time', () => {
	const hellos: Array<{ reqId: number; type: string }> = []
	const win = window as unknown as { CashTreesIOS?: unknown }
	const ack = (reqId: number, capabilities: string[]) => {
		window.dispatchEvent(new CustomEvent('cashtreesios', {
			detail: { action: 'chatModuleEvent', event: { type: 'ack', ok: true, reqId, result: { capabilities } } },
		}))
	}
	beforeEach(() => {
		jest.useFakeTimers()
		resetSharedHelloForTest()
		hellos.length = 0
		win.CashTreesIOS = {
			chatModuleCommand: (payload: { command: { type: string; reqId: number } }) => {
				hellos.push({ reqId: payload.command.reqId, type: payload.command.type })
			},
		}
	})
	afterEach(() => {
		jest.useRealTimers()
		delete win.CashTreesIOS
		resetSharedHelloForTest()
	})

	it('a hello answered 12 s later is taken, and the wait does not end at 10 s', async () => {
		const controller = new AbortController()
		let settled: unknown = 'pending'
		const wait = waitShellHello(controller.signal).then(result => { settled = result })
		expect(hellos.map(h => h.type)).toEqual(['hello'])
		jest.advanceTimersByTime(10_000)
		await Promise.resolve()
		expect(settled).toBe('pending')
		jest.advanceTimersByTime(2_000)
		ack(hellos[0].reqId, ['chat.imageUpload.v1', 'chat.fileUpload.v1'])
		await wait
		expect(settled).toEqual({
			answered: true,
			capabilities: ['chat.imageUpload.v1', 'chat.fileUpload.v1'],
			nativeApp: undefined,
			raw: { capabilities: ['chat.imageUpload.v1', 'chat.fileUpload.v1'] },
		})
	})

	it('no answer inside the 180 s window ends as null, and only then', async () => {
		const controller = new AbortController()
		let settled: unknown = 'pending'
		const wait = waitShellHello(controller.signal).then(result => { settled = result })
		jest.advanceTimersByTime(HELLO_WINDOW_MS - 1_000)
		await Promise.resolve()
		expect(settled).toBe('pending')
		jest.advanceTimersByTime(2_000)
		await wait
		expect(settled).toBeNull()
	})

	it('an abort (account change, lock or removal) ends the wait at once, before the window', async () => {
		const controller = new AbortController()
		let settled: unknown = 'pending'
		const wait = waitShellHello(controller.signal).then(result => { settled = result })
		jest.advanceTimersByTime(1_000)
		controller.abort()
		await wait
		expect(settled).toBeNull()
	})

	it('an answer that is already there is taken without a new hello', async () => {
		const first = waitShellHello(new AbortController().signal)
		expect(hellos.map(h => h.type)).toEqual(['hello'])
		ack(hellos[0].reqId, ['chat.imageUpload.v1'])
		await first
		const second = await waitShellHello(new AbortController().signal)
		expect(second?.capabilities).toEqual(['chat.imageUpload.v1'])
		expect(hellos.filter(h => h.type === 'hello')).toHaveLength(1)
	})
})

// The order rule of a multi-file shell pick. The real per-file job (addChatFiles with one file) is what addOne starts.
describe('addShellPickInOrder: a multi-file shell pick stops at a changed draft, a locked or gone page, and keeps going past a failed file', () => {
	const files = ['a', 'b', 'c'].map(name => fileOf(JPEG, `${name}.jpg`, 'image/jpeg'))
	const names = (list: File[]) => list.map(f => f.name)
	const START: ShellPickScope = { key: 'acc|peerA', live: true }

	it('a change while the header of the pick was read (before the first file): nothing is started', async () => {
		const later: ShellPickScope = { key: 'acc|peerB', live: true }
		const started: string[] = []
		const count = await addShellPickInOrder(files, START, () => later, async file => {
			started.push(file.name)
		})
		expect(count).toBe(0)
		expect(started).toEqual([])
	})

	it('a session change while file 1 is in flight: files 2 and 3 are never started', async () => {
		let scope: ShellPickScope = { key: 'acc|peerA', live: true }
		const started: string[] = []
		const count = await addShellPickInOrder(files, START, () => scope, async file => {
			started.push(file.name)
			scope = { key: 'acc|peerB', live: true }
		})
		expect(names(files.slice(0, 1))).toEqual(['a.jpg'])
		expect(started).toEqual(['a.jpg'])
		expect(count).toBe(1)
	})

	it('an account change while file 1 is in flight: files 2 and 3 are never started', async () => {
		let scope: ShellPickScope = { key: 'acc|peerA', live: true }
		const started: string[] = []
		await addShellPickInOrder(files, START, () => scope, async file => {
			started.push(file.name)
			scope = { key: 'accB|peerA', live: true }
		})
		expect(started).toEqual(['a.jpg'])
	})

	it('an unmount or a lock while file 1 is in flight: files 2 and 3 are never started', async () => {
		let scope: ShellPickScope = { key: 'acc|peerA', live: true }
		const started: string[] = []
		await addShellPickInOrder(files, START, () => scope, async file => {
			started.push(file.name)
			scope = { key: 'acc|peerA', live: false }
		})
		expect(started).toEqual(['a.jpg'])
	})

	it('a failed file 1 does not stop files 2 and 3', async () => {
		const started: string[] = []
		await addShellPickInOrder(files, START, () => START, async file => {
			started.push(file.name)
			if (file.name === 'a.jpg') throw new Error('upload_failed')
		})
		expect(started).toEqual(['a.jpg', 'b.jpg', 'c.jpg'])
	})

	it('a scope that is already not live at the start starts nothing', async () => {
		const started: string[] = []
		const count = await addShellPickInOrder(files, { key: 'acc|peerA', live: false }, () => ({ key: 'acc|peerA', live: false }), async file => {
			started.push(file.name)
		})
		expect(count).toBe(0)
		expect(started).toEqual([])
	})
})

describe('audio kinds: a declared audio type is kept; an untyped audio name decides before the header (H12)', () => {
	const M4A_MP42 = ftyp('mp42')
	const M4A_BRAND = ftyp('M4A ')
	it('a declared audio/mp4 file whose header brand is mp42 is not rewritten to video/mp4', async () => {
		const [out] = await sniffShellFiles([fileOf(M4A_MP42, 'memo.m4a', 'audio/mp4')])
		expect(out.type).toBe('audio/mp4')
	})
	it('an untyped .m4a with an mp42 header is audio/mp4 (the extension is an audio type)', async () => {
		const [out] = await sniffShellFiles([fileOf(M4A_MP42, 'memo.m4a', '')])
		expect(out.type).toBe('audio/mp4')
	})
	it('an untyped file with the M4A brand and no name is audio/mp4', async () => {
		const [out] = await sniffShellFiles([fileOf(M4A_BRAND, 'voice', '')])
		expect(out.type).toBe('audio/mp4')
	})
	it('an untyped .mp3 is audio/mpeg by its extension', async () => {
		const [out] = await sniffShellFiles([fileOf(ascii('ID3'), 'song.mp3', '')])
		expect(out.type).toBe('audio/mpeg')
	})
	it('an untyped mp42 file with no audio name stays video/mp4 (picture, video and PDF results do not change)', async () => {
		const [out] = await sniffShellFiles([fileOf(M4A_MP42, 'clip', '')])
		expect(out.type).toBe('video/mp4')
	})
	it('a mixed pick pdf + docx + m4a splits in order with the audio item among the supported ones', () => {
		const pdf = fileOf(PDF, 'd.pdf', 'application/pdf')
		const docx = fileOf(DOCX, 'a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
		const m4a = fileOf(M4A_MP42, 'memo.m4a', 'audio/mp4')
		expect(splitsIntoSingleJobs([pdf, docx, m4a], false)).toBe(true)
	})
})
