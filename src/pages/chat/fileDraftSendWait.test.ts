// File-draft send wait: single send, wait for the shell nodes, timeout keeps the drafts, switch/unmount abandons, native capture texts.
// Offline only: the drafts are synthetic objects, the nodes and the clock are injected.
import fs from 'fs'
import path from 'path'
import { createFileDraftSendGate, nativeCaptureErrorText, type FileDraftLike } from './chatFileDraftSend'

type Draft = FileDraftLike & { mime: string; ready: boolean }

const ALBUM_TEXT = 'The selected photo or video could not be read. Please try again.'
const CAMERA_FAILED = 'Camera capture failed. Please try again.'
const CAMERA_CANCELLED = 'Camera capture was cancelled.'

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>(r => { resolve = r })
	return { promise, resolve }
}

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

function makeHarness(initial: Draft[]) {
	let drafts = initial
	const waits: Array<{ result: ReturnType<typeof deferred<boolean>> }> = []
	const calls = {
		dispatch: [] as string[][],
		timeout: 0,
		waiting: [] as Array<{ ids: string[]; waiting: boolean }>,
	}
	const setWaiting = (ids: string[], waiting: boolean) => { calls.waiting.push({ ids, waiting }) }
	const wait = () => {
		const d = deferred<boolean>()
		waits.push({ result: d })
		return d.promise
	}
	const deps = {
		readReadyDrafts: () => drafts.filter(d => d.ready),
		onTimeout: () => { calls.timeout += 1 },
		dispatch: async (sent: Draft[]) => {
			calls.dispatch.push(sent.map(d => d.id))
			// the sent drafts leave the list (the message holds the file from here on)
			drafts = drafts.filter(d => !sent.some(s => s.id === d.id))
		},
	}
	return {
		calls,
		waits,
		deps,
		wait,
		setWaiting,
		setDrafts(next: Draft[]) { drafts = next },
		currentDrafts: () => drafts,
	}
}

const png = (): Draft => ({ id: 'photo-1', mime: 'image/png', ready: true })
const mp4 = (): Draft => ({ id: 'video-1', mime: 'video/mp4', ready: true })

describe('file draft send gate', () => {
	it('single send: nodes already there, the draft is sent at once, no wait is shown', async () => {
		const h = makeHarness([png()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		await expect(gate.send(async () => true, h.setWaiting)).resolves.toBe('sent')
		expect(h.calls.dispatch).toEqual([['photo-1']])
		expect(h.calls.timeout).toBe(0)
	})

	it('shows the waiting flag while the nodes are awaited, then clears it', async () => {
		const h = makeHarness([png()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		const sending = gate.send(h.wait, h.setWaiting)
		await flush()
		expect(h.calls.waiting).toEqual([{ ids: ['photo-1'], waiting: true }])
		expect(h.waits).toHaveLength(1)
		h.waits[0].result.resolve(true)
		await expect(sending).resolves.toBe('sent')
		expect(h.calls.waiting[h.calls.waiting.length - 1]).toEqual({ ids: ['photo-1'], waiting: false })
	})

	it('nodes arrive inside the wait: the draft is sent automatically, exactly once', async () => {
		const h = makeHarness([png()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		const sending = gate.send(h.wait, h.setWaiting)
		await flush()
		h.waits[0].result.resolve(true)
		await expect(sending).resolves.toBe('sent')
		expect(h.calls.dispatch).toEqual([['photo-1']])
		expect(gate.isWaiting()).toBe(false)
	})

	it('timeout: the draft stays ready, the retry text is shown, nothing is sent again by itself', async () => {
		const h = makeHarness([png()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		const first = gate.send(h.wait, h.setWaiting)
		await flush()
		h.waits[0].result.resolve(false)
		await expect(first).resolves.toBe('timeout')
		expect(h.calls.timeout).toBe(1)
		expect(h.calls.dispatch).toEqual([])
		expect(h.currentDrafts()[0].ready).toBe(true)
		// a later user tap waits again and sends it once when the nodes arrive
		const second = gate.send(h.wait, h.setWaiting)
		await flush()
		expect(h.waits).toHaveLength(2)
		h.waits[1].result.resolve(true)
		await expect(second).resolves.toBe('sent')
		expect(h.calls.dispatch).toEqual([['photo-1']])
	})

	it('a late node arrival after the timeout does not send the draft', async () => {
		const h = makeHarness([png()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		const first = gate.send(h.wait, h.setWaiting)
		await flush()
		h.waits[0].result.resolve(false)
		await first
		// the nodes appear afterwards: nothing is started by the gate
		await flush()
		expect(h.calls.dispatch).toEqual([])
		expect(h.calls.timeout).toBe(1)
	})

	it('two taps while waiting enqueue only once', async () => {
		const h = makeHarness([png()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		const first = gate.send(h.wait, h.setWaiting)
		await flush()
		await expect(gate.send(h.wait, h.setWaiting)).resolves.toBe('busy')
		await expect(gate.send(h.wait, h.setWaiting)).resolves.toBe('busy')
		expect(h.waits).toHaveLength(1)
		h.waits[0].result.resolve(true)
		await first
		expect(h.calls.dispatch).toEqual([['photo-1']])
	})

	it('a second tap during dispatch does not pick the claimed draft up again', async () => {
		const h = makeHarness([png()])
		let release!: () => void
		const gateDeps = {
			...h.deps,
			dispatch: (sent: Draft[]) => new Promise<void>(r => {
				h.calls.dispatch.push(sent.map(d => d.id))
				release = () => r()
			}),
		}
		const gate = createFileDraftSendGate<Draft>(gateDeps)
		const first = gate.send(async () => true, h.setWaiting)
		await flush()
		await expect(gate.send(h.wait, h.setWaiting)).resolves.toBe('skipped')
		release()
		await expect(first).resolves.toBe('sent')
		expect(h.calls.dispatch).toEqual([['photo-1']])
	})

	it('session or account switch during the wait: nothing is sent, the wait is cleared, the draft stays ready', async () => {
		const h = makeHarness([png()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		const sending = gate.send(h.wait, h.setWaiting)
		await flush()
		gate.invalidate()
		expect(h.calls.waiting[h.calls.waiting.length - 1]).toEqual({ ids: ['photo-1'], waiting: false })
		// the wait resolves late with the nodes present: discarded
		h.waits[0].result.resolve(true)
		await expect(sending).resolves.toBe('abandoned')
		expect(h.calls.dispatch).toEqual([])
		expect(h.calls.timeout).toBe(0)
		expect(h.currentDrafts()[0].ready).toBe(true)
		expect(gate.isWaiting()).toBe(false)
	})

	it('a draft deleted during the wait is not sent', async () => {
		const h = makeHarness([png(), mp4()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		const sending = gate.send(h.wait, h.setWaiting)
		await flush()
		h.setDrafts([mp4()])
		h.waits[0].result.resolve(true)
		await expect(sending).resolves.toBe('sent')
		expect(h.calls.dispatch).toEqual([['video-1']])
	})

	it('all drafts deleted during the wait: nothing is sent', async () => {
		const h = makeHarness([png()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		const sending = gate.send(h.wait, h.setWaiting)
		await flush()
		h.setDrafts([])
		h.waits[0].result.resolve(true)
		await expect(sending).resolves.toBe('skipped')
		expect(h.calls.dispatch).toEqual([])
	})

	it('a synthetic photo and a synthetic video are each sent once', async () => {
		const h = makeHarness([png(), mp4()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		await expect(gate.send(async () => true, h.setWaiting)).resolves.toBe('sent')
		expect(h.calls.dispatch).toEqual([['photo-1', 'video-1']])
		await expect(gate.send(h.wait, h.setWaiting)).resolves.toBe('skipped')
		expect(h.calls.dispatch).toHaveLength(1)
	})

	it('a switch while waiting clears the flag through the writer of the conversation the send started in', async () => {
		const h = makeHarness([png()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		const oldConversation: Array<{ ids: string[]; waiting: boolean }> = []
		const newConversation: Array<{ ids: string[]; waiting: boolean }> = []
		const sending = gate.send(h.wait, (ids, waiting) => { oldConversation.push({ ids, waiting }) })
		await flush()
		// the screen calls invalidate() on the switch; it has no writer to pass, so the old conversation is the one cleared
		gate.invalidate()
		expect(oldConversation[oldConversation.length - 1]).toEqual({ ids: ['photo-1'], waiting: false })
		expect(newConversation).toEqual([])
		h.waits[0].result.resolve(true)
		await expect(sending).resolves.toBe('abandoned')
		expect(h.calls.dispatch).toEqual([])
	})

	it('a draft added during the wait is not sent with this batch and stays ready', async () => {
		const h = makeHarness([png()])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		const sending = gate.send(h.wait, h.setWaiting)
		await flush()
		// added while the nodes are awaited: it was not selected at the click, so it is not in this batch
		h.setDrafts([png(), mp4()])
		h.waits[0].result.resolve(true)
		await expect(sending).resolves.toBe('sent')
		expect(h.calls.dispatch).toEqual([['photo-1']])
		expect(h.currentDrafts().map(d => [d.id, d.ready])).toEqual([['video-1', true]])
	})

	it('nothing ready: skipped without a wait', async () => {
		const h = makeHarness([{ ...png(), ready: false }])
		const gate = createFileDraftSendGate<Draft>(h.deps)
		await expect(gate.send(h.wait, h.setWaiting)).resolves.toBe('skipped')
		expect(h.waits).toHaveLength(0)
	})
})

describe('native capture error text', () => {
	it('a photo-picker failure shows the album text, never the camera text', () => {
		for (const error of ['file_read_failed', 'no_presenter', 'something_else']) {
			const text = nativeCaptureErrorText('photoPicker', error)
			expect(text).toBe(ALBUM_TEXT)
			expect(text).not.toBe(CAMERA_FAILED)
		}
	})

	it('a cancelled photo pick shows no error', () => {
		expect(nativeCaptureErrorText('photoPicker', 'cancelled')).toBeNull()
	})

	it('camera texts are unchanged', () => {
		expect(nativeCaptureErrorText('cameraCapture', 'cancelled')).toBe(CAMERA_CANCELLED)
		expect(nativeCaptureErrorText('cameraCapture', 'camera_unavailable')).toBe(CAMERA_FAILED)
		expect(nativeCaptureErrorText('cameraCaptureEnd', undefined)).toBe(CAMERA_FAILED)
	})
})

describe('chat.tsx wiring (static)', () => {
	const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')

	it('the photo-picker branch of the native result uses the separate text helper', () => {
		expect(chat).toMatch(/const captureError = nativeCaptureErrorText\(detail\.action, detail\.error\)\s*if \(captureError\) setFileError\(captureError\)/)
	})

	it('the old shared camera text is no longer written in the native result handler', () => {
		const i = chat.indexOf('const captureError = nativeCaptureErrorText')
		const block = chat.slice(i - 300, i + 200)
		expect(block).not.toContain("'Camera capture failed. Please try again.'")
	})

	it('choosing photos clears the old error before the picker opens', () => {
		const i = chat.indexOf('onSelectPhotos={() => {')
		const block = chat.slice(i, i + 300)
		expect(block.indexOf('setFileError(null)')).toBeGreaterThan(-1)
		expect(block.indexOf('setFileError(null)')).toBeLessThan(block.indexOf('requestNativePhotoPicker'))
	})

	it('sendFileDrafts goes through the gate and keeps the 45 second wait constant', () => {
		expect(chat).toMatch(/fileDraftGateRef\.current\?\.send\(\(\) => waitNodesForAction\(SEND_ACTION_WAIT_MS\), setWaiting\)/)
		expect(chat).toMatch(/\}, \[privateKey, setFileJobs\]\)/)
		expect(chat).toMatch(/const SEND_ACTION_WAIT_MS = 45_000/)
	})

	it('the gate is abandoned on account or peer change and on unmount', () => {
		expect(chat).toMatch(/fileDraftGateRef\.current\?\.invalidate\(\)\s*\}, \[draftWallet, draftPeer, toAddress, walletEoa\]\)/)
		expect(chat).toMatch(/useEffect\(\(\) => \(\) => \{\s*fileDraftGateRef\.current\?\.invalidate\(\)\s*\}, \[\]\)/)
	})

	// Coverage type: static source check (the crypto flag is React state; the gate module has no React). The behaviour after the
	// invalidate (wait ends late, nothing sent, drafts stay ready) is the gate test 'session or account switch during the wait'.
	it('crypto actions switched off during a wait abandon it; switching back on does not send', () => {
		const effect = chat.slice(chat.indexOf('if (!chatCryptoActionsOn) fileDraftGateRef.current?.invalidate()') - 120, chat.indexOf('if (!chatCryptoActionsOn) fileDraftGateRef.current?.invalidate()') + 160)
		expect(effect).toMatch(/useEffect\(\(\) => \{\s*if \(!chatCryptoActionsOn\) fileDraftGateRef\.current\?\.invalidate\(\)\s*\}, \[chatCryptoActionsOn\]\)/)
		// the only invalidate on this flag is the off branch: the on branch has no call
		expect(chat.match(/chatCryptoActionsOn\) fileDraftGateRef/g)?.length).toBe(1)
		expect(chat).not.toMatch(/if \(chatCryptoActionsOn\) fileDraftGateRef/)
	})
})
