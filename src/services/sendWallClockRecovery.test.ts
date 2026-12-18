/**
 * @jest-environment node
 */
/**
 * A send whose wait on the bridge or on a local stage was due on the wall clock while the page timers did not run.
 * Driven through the real send queue, the real outgoing write gate and the real native send protocol. Only the bridge
 * (the native client, which answers or does not answer) and the device store writes are stand-ins. Synthetic text and
 * synthetic video payloads; no device, no network, no real transmission.
 *
 * Each case prints one STAT line (the counts of this run). Expectations are the observed behaviour the change must keep,
 * or the behaviour the wall-clock limit must give after a wake.
 */
import { createOutgoingPersister, sendWithRecord, isStageTimeout, receiptStageAlarm } from './outgoingSend'
import { createQueueStore, createSendQueue, type AttemptResult, type QueueDocAdapter, type QueueItem, type SendQueue } from './sendQueue'
import { base64JsonCodec } from './chatDraftStore'
import { sendViaNative, nativeFailureOutcome, type NativeSendAnswer, type NativeSendClient } from './nativeSendProtocol'
import { armorDigest } from './sendAnswer'
import type { SendArmorContext, SendReceipt } from './sendAnswer'
import { makeMessage } from './chatMessageMerge'
import { resetChatWriteLockForTest } from './chatWriteLock'
import { registerWallClockLimit, useWallClockClockForTest, wakeWallClockLimits, wakeWallClockLimitsNow, type WallClockClock } from './wallClockLimit'

if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
	// eslint-disable-next-line @typescript-eslint/no-var-requires
	;(globalThis as unknown as { crypto: unknown }).crypto = require('crypto').webcrypto
}

const EOA = '0xaaaa000000000000000000000000000000000001'
const PEER = '0xcccc000000000000000000000000000000000003'
const BRIDGE_LIMIT_MS = 60_000
const RECORD_LIMIT_MS = 15_000
const codec = base64JsonCodec()

const settle = async () => {
	for (let i = 0; i < 25; i++) await new Promise<void>((r) => setTimeout(r, 0))
}

/** Timers run on `advance`, not while paused. The wall clock moves on with `jump` even when paused (a page whose timers did not run). */
function makeClock() {
	let now = 1_800_000_000_000
	let seq = 0
	let paused = false
	const timers = new Map<number, { at: number; fn: () => void }>()
	const clock: WallClockClock = {
		now: () => now,
		setTimer: (fn, ms) => {
			const id = ++seq
			timers.set(id, { at: now + Math.max(0, ms), fn })
			return id
		},
		clearTimer: (h) => {
			timers.delete(h as number)
		},
	}
	return {
		clock,
		setTimer: clock.setTimer,
		clearTimer: clock.clearTimer,
		now: clock.now,
		pause: () => {
			paused = true
		},
		resume: () => {
			paused = false
		},
		jump: (ms: number) => {
			now += ms
		},
		advance: async (ms: number) => {
			const target = now + ms
			if (!paused) {
				for (;;) {
					const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
					if (!due) break
					timers.delete(due[0])
					now = Math.max(now, due[1].at)
					due[1].fn()
					await settle()
				}
			}
			now = target
			await settle()
		},
	}
}
type Clock = ReturnType<typeof makeClock>

/** Document store for the queue: a write can be held (it does not land) until the test releases it. */
function makeDoc() {
	const docs = new Map<string, string>()
	const holds: Array<{ match: (it: QueueItem) => boolean }> = []
	const releases: Array<() => void> = []
	const decode = async (text: string): Promise<QueueItem | undefined> => {
		const plain = await codec.decode(text)
		if (plain === null) return undefined
		try {
			return (JSON.parse(plain) as { item?: QueueItem }).item
		} catch {
			return undefined
		}
	}
	const adapter: QueueDocAdapter = {
		read: async (id) => docs.get(id) ?? null,
		put: async (id, text) => {
			const it = await decode(text)
			const i = it ? holds.findIndex((h) => h.match(it)) : -1
			if (i >= 0) {
				holds.splice(i, 1)
				await new Promise<void>((resolve) => {
					releases.push(() => {
						docs.set(id, text)
						resolve()
					})
				})
				return
			}
			docs.set(id, text)
		},
		remove: async (id) => {
			docs.delete(id)
		},
		list: async (prefix) => [...docs.keys()].filter((k) => k.startsWith(prefix)).sort(),
	}
	return {
		docs,
		adapter,
		holdArmorOf: (sid: string) => holds.push({ match: (it) => it.sendId === sid && it.armor !== undefined }),
		holdReceiptOf: (sid: string) => holds.push({ match: (it) => it.sendId === sid && it.receipt !== undefined }),
		releaseHeld: () => {
			for (const r of releases.splice(0)) r()
		},
	}
}
type Doc = ReturnType<typeof makeDoc>

/** The bridge's request limit, as the native chat transport gives it: the answer is taken only while the request is still pending. */
const bridgeCall = <T,>(answer: Promise<T> | null, type: string): Promise<T> =>
	new Promise<T>((resolve, reject) => {
		const cancel = registerWallClockLimit(BRIDGE_LIMIT_MS, () => reject(new Error(`native chat request timeout (${type})`)))
		if (!answer) return
		answer.then(
			(v) => {
				cancel()
				resolve(v)
			},
			(e: unknown) => {
				cancel()
				reject(e instanceof Error ? e : new Error(String(e)))
			},
		)
	})

type Env = {
	/** how many prepare requests never answer */
	prepareHangs: number
	/** a hung prepare answers late (after its limit) when the test releases it */
	lateAnswers: boolean
	/** how many send requests never answer */
	sendHangs: number
	lateResolvers: Array<() => void>
}

type World = {
	clock: Clock
	doc: Doc
	env: Env
	queue: SendQueue | null
	posts: Array<{ sid: string; armor: string; digest: string }>
	prepares: number
	bubble: string[]
	landed: number
	receiptAlarms: number
	queueRef: { current: SendQueue | null }
}

/** a synthetic armor per prepare: each new armor is different, as a new ciphertext is */
const armorTextOf = (sid: string, n: number) => `-----BEGIN PGP MESSAGE-----\nSYNTH-${sid}-P${n}\n-----END PGP MESSAGE-----`

function makeClient(w: World): NativeSendClient {
	return {
		sendMessage: async () => {
			throw new Error('legacy path not used by this case')
		},
		sendPrepare: async (_to, _payload, sid) => {
			w.prepares += 1
			const text = armorTextOf(sid, w.prepares)
			const answer = { sendId: sid, armor: text, armorDigest: armorDigest(text) }
			if (w.env.prepareHangs > 0) {
				w.env.prepareHangs -= 1
				let release: (() => void) | undefined
				const late = new Promise<typeof answer>((resolve) => {
					release = () => resolve(answer)
				})
				w.env.lateResolvers.push(() => release?.())
				return bridgeCall(w.env.lateAnswers ? late : null, 'sendPrepare')
			}
			return bridgeCall(Promise.resolve(answer), 'sendPrepare')
		},
		sendArmored: async (_to, _payload, input) => {
			w.posts.push({ sid: input.sendId, armor: input.armor, digest: input.armorDigest })
			const digest = input.armorDigest
			if (w.env.sendHangs > 0) {
				w.env.sendHangs -= 1
				return bridgeCall<NativeSendAnswer | null>(null, 'send')
			}
			const ok: NativeSendAnswer = { sendId: input.sendId, armorDigest: digest, sent: true, entryAnswer: { kind: 'bound', stored: true, h: digest } }
			return bridgeCall<NativeSendAnswer | null>(Promise.resolve(ok), 'send')
		},
	}
}

const wireOf = (item: QueueItem): string =>
	item.wire ?? JSON.stringify({ sendId: item.sendId, from: 'me', text: item.text, createdAt: item.createdAt })

/** One attempt of a send, as the page runs it: the sending record (gate), the armor, the native send, the receipt, the bubble state. */
function makeAttempt(w: World) {
	const client = makeClient(w)
	return async (item: QueueItem): Promise<AttemptResult> => {
		const sid = item.sendId
		const q = w.queueRef.current as SendQueue
		w.bubble.push('sending')
		const persist = createOutgoingPersister(async () => {
			w.landed += 1
		})
		let result: AttemptResult = { kind: 'failed' }
		const outcome = await sendWithRecord({
			record: persist(sid),
			onPersistFailed: () => {
				w.bubble.push('failed')
				result = { kind: 'failed' }
			},
			deliver: async () => {
				const armorCtx: SendArmorContext | undefined = await q.armorContext(sid)
				const got: { receipt?: SendReceipt } = {}
				const r = await sendViaNative({
					client,
					reuse: true,
					to: PEER as never,
					payload: wireOf(item),
					sendId: sid,
					armor: armorCtx,
					canContinue: () => true,
					onReceipt: (rc) => {
						got.receipt = rc
					},
				})
				if (r.ok && got.receipt) {
					try {
						await q.recordReceipt(sid, got.receipt.kind)
					} catch (e) {
						if (isStageTimeout(e)) {
							w.receiptAlarms += 1
							void receiptStageAlarm(sid, 'receipt_write')
						}
					}
					w.bubble.push('sent')
					result = { kind: 'sent', persisted: true }
					return
				}
				w.bubble.push('failed')
				result = nativeFailureOutcome(r.code ?? '') === 'unknown' ? { kind: 'unknown' } : { kind: 'failed' }
			},
		})
		if (outcome === 'persist_failed') result = { kind: 'failed' }
		return result
	}
}

function openPage(w: World): SendQueue {
	const q = createSendQueue({
		store: createQueueStore({ eoa: EOA, doc: w.doc.adapter, codec }),
		peer: PEER,
		resume: makeAttempt(w),
		persistConfirmed: async () => true,
		isOnline: () => true,
		isVisible: () => true,
		now: w.clock.now,
		setTimer: w.clock.setTimer,
		clearTimer: w.clock.clearTimer,
	})
	w.queue = q
	w.queueRef.current = q
	return q
}

function newWorld(clock: Clock): World {
	const w: World = {
		clock,
		doc: makeDoc(),
		env: { prepareHangs: 0, lateAnswers: false, sendHangs: 0, lateResolvers: [] },
		queue: null,
		posts: [],
		prepares: 0,
		bubble: [],
		landed: 0,
		receiptAlarms: 0,
		queueRef: { current: null },
	}
	return w
}

/** Reopen: the page's memory is dropped, the disk is kept, the queue is built again and loads what is on disk. */
async function reopen(w: World): Promise<SendQueue> {
	w.queue?.dispose()
	const q = openPage(w)
	await q.load()
	q.kick('load')
	await settle()
	return q
}

/** The wake the page runs on a user event: due limits run, then one kick (the same call the page wiring makes). */
function wake(w: World) {
	wakeWallClockLimitsNow(() => w.queue?.kick('manual'))
}

function itemOf(kind: 'text' | 'video', sid: string, now: number): QueueItem {
	if (kind === 'text') return { v: 1, sendId: sid, peer: PEER, text: 'synthetic text', createdAt: now, queuedAt: now }
	const wire = JSON.stringify({ sendId: sid, from: 'me', text: '', createdAt: now, fileMessage: { synthetic: true, kind: 'video', uploadId: `UP-${sid}`, bytes: 4096 } })
	return { v: 1, sendId: sid, peer: PEER, text: '', wire, createdAt: now, queuedAt: now }
}

async function startSend(w: World, kind: 'text' | 'video', sid: string): Promise<void> {
	const q = w.queue as SendQueue
	await q.enqueue(itemOf(kind, sid, w.clock.now()), { inline: true })
	void q.run(sid, makeAttempt(w), { inline: true })
	await settle()
}

/** the inbound rows of this send after the page shows the echoed line (sendId de-duplication) */
function inboundRowsOf(sid: string, kind: 'text' | 'video'): number {
	const line = kind === 'text' ? JSON.stringify({ sendId: sid, from: 'me', text: 'synthetic text', createdAt: 1 }) : JSON.stringify({ sendId: sid, from: 'me', text: '', createdAt: 1, fileMessage: { synthetic: true, kind: 'video', uploadId: `UP-${sid}`, bytes: 4096 } })
	let rows = makeMessage([], line, 1000, 'them', 'sent')
	rows = makeMessage(rows, line, 1500, 'them', 'sent')
	return rows.length
}

const stat = (name: string, obj: Record<string, unknown>) => console.log(`STAT ${name} ${JSON.stringify(obj)}`)

describe.each(['text', 'video'] as const)('send recovery after a paused page (%s)', (kind) => {
	let restore: () => void
	let clock: Clock
	let w: World
	beforeEach(() => {
		resetChatWriteLockForTest()
		clock = makeClock()
		restore = useWallClockClockForTest(clock.clock)
		w = newWorld(clock)
		openPage(w)
	})
	afterEach(() => restore())

	it('control: the send goes out once, the bubble is sent, the item leaves the queue', async () => {
		const sid = `s-${kind}-control`
		await startSend(w, kind, sid)
		await clock.advance(1_000)
		const before = w.posts.filter((p) => p.sid === sid).length
		const q = await reopen(w)
		await clock.advance(120_000)
		stat(`${kind}.control`, { firstPosts: before, cumulativePosts: w.posts.filter((p) => p.sid === sid).length, bubble: w.bubble, state: q.stateOf(sid) ?? null, inboundRows: inboundRowsOf(sid, kind), landed: w.landed })
		expect(before).toBe(1)
		expect(w.bubble[w.bubble.length - 1]).toBe('sent')
		expect(q.stateOf(sid)).toBeUndefined()
		expect(w.posts.filter((p) => p.sid === sid).length).toBe(1)
	})

	it('the prepare never answers while the page timers are paused: a wake ends the wait and the send goes out once', async () => {
		const sid = `s-${kind}-sign-hang`
		w.env.prepareHangs = 1
		clock.pause()
		await startSend(w, kind, sid)
		clock.jump(BRIDGE_LIMIT_MS - 1_000)
		wake(w)
		await settle()
		const beforeWake = { posts: w.posts.filter((p) => p.sid === sid).length, state: w.queue?.stateOf(sid) ?? null }
		clock.jump(1_000)
		wake(w)
		await settle()
		const afterWake = { posts: w.posts.filter((p) => p.sid === sid).length, state: w.queue?.stateOf(sid) ?? null, bubble: w.bubble[w.bubble.length - 1] }
		const q = await reopen(w)
		await clock.advance(120_000)
		const cumulative = w.posts.filter((p) => p.sid === sid).length
		stat(`${kind}.signHang.paused`, { beforeWake, afterWake, cumulativeAfterReopen: cumulative, inboundRows: inboundRowsOf(sid, kind), state: q.stateOf(sid) ?? null })
		expect(beforeWake.state).toBe('inflight')
		expect(afterWake.state).not.toBe('inflight')
		expect(afterWake.posts).toBe(1)
		expect(afterWake.bubble).toBe('sent')
		expect(cumulative).toBe(1)
	})

	it('the prepare never answers while the page timers are paused, and the wake runs no page callback: the wait still ends, nothing is sent and nothing is marked sent', async () => {
		const sid = `s-${kind}-sign-hang-nokick`
		w.env.prepareHangs = 1
		clock.pause()
		await startSend(w, kind, sid)
		clock.jump(BRIDGE_LIMIT_MS)
		wakeWallClockLimits()
		await settle()
		const state = w.queue?.stateOf(sid) ?? null
		const posts = w.posts.filter((p) => p.sid === sid).length
		stat(`${kind}.signHang.noKick`, { posts, bubble: w.bubble, state })
		expect(state).not.toBe('inflight')
		expect(state).toBe('failed')
		expect(posts).toBe(0)
		expect(w.bubble).not.toContain('sent')
		expect(w.bubble[w.bubble.length - 1]).toBe('failed')
	})

	it('the prepare never answers and the timers run: the bridge limit fires by its timer and the send retries once', async () => {
		const sid = `s-${kind}-sign-hang-timers`
		w.env.prepareHangs = 1
		await startSend(w, kind, sid)
		await clock.advance(BRIDGE_LIMIT_MS + 5_000)
		const posts = w.posts.filter((p) => p.sid === sid).length
		stat(`${kind}.signHang.running`, { posts, bubble: w.bubble, state: w.queue?.stateOf(sid) ?? null })
		expect(posts).toBe(1)
		expect(w.bubble[w.bubble.length - 1]).toBe('sent')
	})

	it('the armor write never lands while the page timers are paused: a wake ends the stage limit and the send goes out once', async () => {
		const sid = `s-${kind}-armor-hang`
		w.doc.holdArmorOf(sid)
		clock.pause()
		await startSend(w, kind, sid)
		clock.jump(RECORD_LIMIT_MS)
		wake(w)
		await settle()
		const afterWake = { posts: w.posts.filter((p) => p.sid === sid).length, state: w.queue?.stateOf(sid) ?? null, bubble: w.bubble[w.bubble.length - 1] }
		const q = await reopen(w)
		await clock.advance(120_000)
		stat(`${kind}.armorHang.paused`, { afterWake, cumulativeAfterReopen: w.posts.filter((p) => p.sid === sid).length, state: q.stateOf(sid) ?? null, inboundRows: inboundRowsOf(sid, kind) })
		expect(afterWake.state).not.toBe('inflight')
		expect(afterWake.posts).toBe(1)
		expect(afterWake.bubble).toBe('sent')
		expect(w.posts.filter((p) => p.sid === sid).length).toBe(1)
	})

	it('a send that left the device and got no answer is unknown after a wake, and a wake or a reopen never sends it again', async () => {
		const sid = `s-${kind}-unknown`
		w.env.sendHangs = 1
		clock.pause()
		await startSend(w, kind, sid)
		clock.jump(BRIDGE_LIMIT_MS)
		wake(w)
		await settle()
		const afterWake = { posts: w.posts.filter((p) => p.sid === sid).length, state: w.queue?.stateOf(sid) ?? null, bubble: w.bubble[w.bubble.length - 1] }
		clock.resume()
		await clock.advance(120_000)
		const afterTimers = w.posts.filter((p) => p.sid === sid).length
		const q = await reopen(w)
		await clock.advance(120_000)
		stat(`${kind}.sendNoAnswer`, { afterWake, afterTimers, afterReopen: w.posts.filter((p) => p.sid === sid).length, state: q.stateOf(sid) ?? null })
		expect(afterWake.posts).toBe(1)
		expect(afterWake.state).toBe('unknown')
		expect(afterWake.bubble).toBe('failed')
		expect(afterTimers).toBe(1)
		expect(w.posts.filter((p) => p.sid === sid).length).toBe(1)
	})

	it('the receipt write is pending and the page reopens inside the stage limit: the same sendId and the same armor go out again', async () => {
		const sid = `s-${kind}-receipt-reopen`
		w.doc.holdReceiptOf(sid)
		await startSend(w, kind, sid)
		await clock.advance(5_000)
		const firstPosts = w.posts.filter((p) => p.sid === sid)
		const q = await reopen(w)
		await clock.advance(120_000)
		const all = w.posts.filter((p) => p.sid === sid)
		const sameArmor = all.length >= 2 && all.every((p) => p.armor === all[0].armor)
		const armors = all.map((p) => p.armor.match(/SYNTH-\S+/)?.[0] ?? '')
		stat(`${kind}.receiptPendingReopen`, { firstPosts: firstPosts.length, cumulative: all.length, sameSendId: all.every((p) => p.sid === sid), sameArmor, armors, bubble: w.bubble, state: q.stateOf(sid) ?? null, inboundRows: inboundRowsOf(sid, kind) })
		expect(firstPosts.length).toBe(1)
		expect(all.length).toBe(2)
		expect(sameArmor).toBe(true)
		expect(w.bubble[w.bubble.length - 1]).toBe('sent')
	})

	it('a prepare answer that comes after its limit is not sent: the retry sends once', async () => {
		const sid = `s-${kind}-late-prepare`
		w.env.prepareHangs = 1
		w.env.lateAnswers = true
		clock.pause()
		await startSend(w, kind, sid)
		clock.jump(BRIDGE_LIMIT_MS)
		wake(w)
		await settle()
		w.env.lateResolvers.forEach((r) => r())
		await settle()
		await clock.advance(120_000)
		stat(`${kind}.latePrepare`, { posts: w.posts.filter((p) => p.sid === sid).length, prepares: w.prepares, bubble: w.bubble })
		// the wait ended at its limit (the retry asked for a second prepare), so the late answer is not the one that goes out
		expect(w.prepares).toBe(2)
		expect(w.posts.filter((p) => p.sid === sid).length).toBe(1)
	})

	it('observed, timers running: an armor write that lands after its limit, once the send is removed, sends the same sendId again on reopen', async () => {
		const sid = `s-${kind}-late-armor-timers`
		w.doc.holdArmorOf(sid)
		await startSend(w, kind, sid)
		await clock.advance(RECORD_LIMIT_MS + 5_000)
		const sentBeforeLateWrite = w.bubble[w.bubble.length - 1] === 'sent'
		w.doc.releaseHeld()
		await settle()
		const q = await reopen(w)
		await clock.advance(120_000)
		const armors = w.posts.filter((p) => p.sid === sid).map((p) => p.armor.match(/SYNTH-\S+/)?.[0] ?? '')
		stat(`${kind}.lateArmorWriteTimers`, { sentBeforeLateWrite, posts: armors.length, armors, state: q.stateOf(sid) ?? null })
		expect(sentBeforeLateWrite).toBe(true)
	})

	it('observed, not a rule: an armor write that lands after its limit and after the send was removed', async () => {
		const sid = `s-${kind}-late-armor`
		w.doc.holdArmorOf(sid)
		clock.pause()
		await startSend(w, kind, sid)
		clock.jump(RECORD_LIMIT_MS)
		wake(w)
		await settle()
		clock.resume()
		await clock.advance(120_000)
		const sentBeforeLateWrite = w.bubble[w.bubble.length - 1] === 'sent'
		w.doc.releaseHeld()
		await settle()
		const q = await reopen(w)
		await clock.advance(120_000)
		const armors = w.posts.filter((p) => p.sid === sid).map((p) => p.armor.match(/SYNTH-\S+/)?.[0] ?? '')
		stat(`${kind}.lateArmorWrite`, { sentBeforeLateWrite, posts: armors.length, armors, state: q.stateOf(sid) ?? null })
		expect(sentBeforeLateWrite).toBe(true)
	})
})
