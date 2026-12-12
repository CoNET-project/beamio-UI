import assert from 'node:assert/strict'
import { createMessage, encrypt, generateKey, readKey } from 'openpgp'
import {
	ENTRY_BAND_PROBE_EVERY,
	ENTRY_FALLBACK_MIN_AVAILABLE,
	ENTRY_POOL_MAX_TRIED,
	ENTRY_MAX_POSTS_PER_SEC,
	ENTRY_TRANSPORT_COOLDOWN_MS,
	ENTRY_TRANSPORT_FAIL_LIMIT,
	VoiceEntryPool,
	entryLatencyBand,
	pickFromBand,
} from '../src/voice-entry-pool.ts'
import { armorToString } from '../src/envelope.ts'
import { VoiceV4Session } from '../src/worker/voice-v4-session.ts'

const ms = (pairs: Array<[string, number]>) => new Map(pairs)
const n = (pairs: Array<[string, number]>) => new Map(pairs)

function mediaHarness(outcomes: Array<{ domain: string; result: Record<string, unknown> }>) {
	const records: unknown[][] = []
	const posts: string[] = []
	const session = Object.create(VoiceV4Session.prototype) as Record<string, any>
	let next = 0
	const entries = outcomes.map(({ domain }) => ({ domain, armoredPublicKey: `key:${domain}` }))
	session.excludedDomains = new Set()
	session.eligible = () => true
	session.mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0 }
	session.mediaEntryPool = {
		next: async () => entries[next++] ?? null,
		record: (...args: unknown[]) => { records.push(args) },
		disqualify: (domain: string) => { records.push(['disqualify', domain]) },
	}
	session.postViaEntry = async (_inner: string, entry: { domain: string }) => {
		posts.push(entry.domain)
		return outcomes.find(value => value.domain === entry.domain)!.result
	}
	const scope = { current: () => true, deadline: Date.now() + 10_000 }
	const snapshot = { entries, blockNumber: 1, blockHash: '0x', revoked: new AbortController().signal }
	return { session, records, posts, scope, snapshot, relay: { domain: 'relay' } }
}

const transportOutcome = (httpStatus: number | null, gotResponse: boolean) => ({
	delivery: 'retry', httpStatus, gotResponse, businessError: null, transportFailure: true,
})
const acceptedOutcome = () => ({
	delivery: 'accepted', httpStatus: 200, gotResponse: true, businessError: null, transportFailure: false,
})

const routeKey = await generateKey({ type: 'ecc', curve: 'curve25519Legacy' as never, userIDs: [{ name: 'entry-route' }] })
const secondRouteKey = await generateKey({ type: 'ecc', curve: 'curve25519Legacy' as never, userIDs: [{ name: 'entry-route-b' }] })
const innerKey = await generateKey({ type: 'ecc', curve: 'curve25519Legacy' as never, userIDs: [{ name: 'inner-route' }] })
const innerArmor = await armorToString(await encrypt({
	message: await createMessage({ text: 'synthetic voice post' }),
	encryptionKeys: await readKey({ armoredKey: innerKey.publicKey }),
}))
const realEntry = { domain: 'entry-a', armoredPublicKey: routeKey.publicKey } as any
const realEntryB = { domain: 'entry-b', armoredPublicKey: secondRouteKey.publicKey } as any
const realRelay = { domain: 'relay-a', armoredPublicKey: innerKey.publicKey } as any

function realPostSession(snapshotEntries: any[], poolEntries = [realEntry]) {
	const snapshot = { entries: snapshotEntries, blockNumber: 1, blockHash: '0x', revoked: new AbortController().signal }
	const session = Object.create(VoiceV4Session.prototype) as Record<string, any>
	session.excludedDomains = new Set()
	session.mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0 }
	session.mediaEntryPool = new VoiceEntryPool(async (count, exclude) =>
		poolEntries.filter(entry => !exclude.has(entry.domain)).slice(0, count), () => 0)
	const scope = { signal: new AbortController().signal, deadline: Date.now() + 30_000, current: () => true }
	return { session, snapshot, scope }
}

{
	// The post wrap can outlive its attempt budget while the entry remains eligible.
	let wrapped = false
	const entry = { domain: realEntry.domain, get armoredPublicKey() {
		wrapped = true
		return routeKey.publicKey
	} }
	const h = realPostSession([entry, realRelay], [entry])
	await h.session.mediaEntryPool.next(new Set([realRelay.domain]))
	const originalNow = Date.now
	Date.now = () => originalNow() + (wrapped ? 1_001 : 0)
	let result: any
	try {
		result = await VoiceV4Session.prototype['postViaEntry'].call(
			h.session, innerArmor, entry, realRelay, h.scope, h.snapshot, 1_000,
		)
	} finally { Date.now = originalNow }
	assert.equal(result.delivery, 'retry')
	assert.equal(result.transportFailure, true)
	assert.equal(result.entryIneligible, undefined, 'budget expiry is not entry disqualification')
	assert.ok(h.session.mediaEntryPool.snapshot().some((candidate: any) => candidate.domain === entry.domain),
		'eligible entry remains in the real pool after budget expiry')
}

{
	// An entry already removed from the route snapshot gets an ineligible outcome and is disqualified.
	const h = realPostSession([realEntry, realRelay])
	await h.session.mediaEntryPool.next(new Set([realRelay.domain]))
	h.snapshot.entries = [realRelay]
	const result = await VoiceV4Session.prototype['postViaEntry'].call(
		h.session, innerArmor, realEntry, realRelay, h.scope, h.snapshot,
	)
	assert.equal(result.entryIneligible, true, 'post outcome identifies an entry missing from the route snapshot')
	await VoiceV4Session.prototype['postMedia'].call(h.session, innerArmor, realRelay, h.scope, h.snapshot, false)
	assert.equal(h.session.mediaEntryPool.snapshot().some((entry: any) => entry.domain === realEntry.domain), false,
		'entry missing from the route snapshot is disqualified from the real pool')
}

{
	// Only a non-empty HTTP 200 business error is classified as a business outcome.
	const h = realPostSession([realEntry, realRelay])
	const originalFetch = globalThis.fetch
	try {
		for (const [status, error] of [[200, ''], [200, '   '], [201, 'pool_full']] as const) {
			globalThis.fetch = (async () => new Response(JSON.stringify({ ok: false, error }), { status })) as typeof fetch
			const result = await VoiceV4Session.prototype['postViaEntry'].call(
				h.session, innerArmor, realEntry, realRelay, h.scope, h.snapshot,
			)
			assert.equal(result.delivery, 'retry', `${status} error ${JSON.stringify(error)} retries as transport`)
			assert.equal(result.transportFailure, true)
			assert.equal(result.businessError, null)
		}
		globalThis.fetch = (async () => new Response(JSON.stringify({ ok: false, error: 'pool_full' }), { status: 200 })) as typeof fetch
		const business = await VoiceV4Session.prototype['postViaEntry'].call(
			h.session, innerArmor, realEntry, realRelay, h.scope, h.snapshot,
		)
		assert.equal(business.delivery, 'retry')
		assert.equal(business.transportFailure, false)
		assert.equal(business.businessError, 'pool_full')
	} finally { globalThis.fetch = originalFetch }
}

{
	// Real postViaEntry classification with the real VoiceEntryPool present on the session.
	const cases = [
		{ name: 'empty 200', fetch: async () => new Response('', { status: 200 }), status: 200, gotResponse: true, businessError: null },
		{ name: 'non-JSON 200', fetch: async () => new Response('not-json', { status: 200 }), status: 200, gotResponse: true, businessError: null },
		{ name: '4xx', fetch: async () => new Response('rejected', { status: 404 }), status: 404, gotResponse: true, businessError: null },
		{ name: '5xx', fetch: async () => new Response('failed', { status: 503 }), status: 503, gotResponse: true, businessError: null },
		{ name: 'disconnect', fetch: async () => { throw new Error('synthetic disconnect') }, status: null, gotResponse: false, businessError: null },
		{ name: '200 business code', fetch: async () => new Response(JSON.stringify({ ok: false, error: 'pool_full' }), { status: 200 }), status: 200, gotResponse: true, businessError: 'pool_full' },
	] as const
	const h = realPostSession([realEntry, realRelay])
	const originalFetch = globalThis.fetch
	try {
		for (const item of cases) {
			globalThis.fetch = (async () => item.fetch()) as typeof fetch
			const result = await VoiceV4Session.prototype['postViaEntry'].call(
				h.session, innerArmor, realEntry, realRelay, h.scope, h.snapshot,
			)
			assert.equal(result.delivery, 'retry', `${item.name} remains retryable`)
			assert.equal(result.httpStatus, item.status, `${item.name} status classification`)
			assert.equal(result.gotResponse, item.gotResponse, `${item.name} response classification`)
			assert.equal(result.businessError, item.businessError, `${item.name} business classification`)
			assert.equal(result.transportFailure, item.name !== '200 business code', `${item.name} transport classification`)
		}
		globalThis.fetch = ((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
			const fail = () => reject(new Error('synthetic timeout'))
			if (init?.signal?.aborted) fail()
			else init?.signal?.addEventListener('abort', fail, { once: true })
		})) as typeof fetch
		const timedOut = await VoiceV4Session.prototype['postViaEntry'].call(
			h.session, innerArmor, realEntry, realRelay, h.scope, h.snapshot, 20,
		)
		assert.equal(timedOut.delivery, 'retry')
		assert.equal(timedOut.httpStatus, null)
		assert.equal(timedOut.gotResponse, false)
		assert.equal(timedOut.transportFailure, true)
	} finally { globalThis.fetch = originalFetch }
}

{
	// A frame with one successful alternate makes three repeated failures attributable and evicts the entry.
	const h = realPostSession([realEntry, realEntryB, realRelay], [realEntry, realEntryB])
	const originalFetch = globalThis.fetch
	try {
		for (let frame = 1; frame <= ENTRY_TRANSPORT_FAIL_LIMIT; frame += 1) {
			const posted: string[] = []
			globalThis.fetch = (async (url: RequestInfo | URL) => {
				const domain = new URL(String(url)).hostname.split('.')[0]
				posted.push(domain)
				return domain === realEntry.domain
					? new Response('unavailable', { status: 503 })
					: new Response(JSON.stringify({ ok: true }), { status: 200 })
			}) as typeof fetch
			const result = await VoiceV4Session.prototype['postMedia'].call(
				h.session, innerArmor, realRelay, h.scope, h.snapshot, false,
			)
			assert.equal(result, 'accepted')
			assert.deepEqual(posted, [realEntry.domain, realEntryB.domain])
			if (frame < ENTRY_TRANSPORT_FAIL_LIMIT) {
				assert.equal(h.session.mediaEntryPool.transportFailCounts.get(realEntry.domain), frame)
			} else {
				assert.equal(h.session.mediaEntryPool.snapshot().some((entry: any) => entry.domain === realEntry.domain), false)
			}
			if (frame < ENTRY_TRANSPORT_FAIL_LIMIT) await new Promise(resolve => setTimeout(resolve, ENTRY_TRANSPORT_COOLDOWN_MS + 25))
		}
		assert.equal(h.session.mediaEntryPool.snapshot().some((entry: any) => entry.domain === realEntry.domain), false,
			'three attributable transport failures remove the entry from the real pool')
	} finally { globalThis.fetch = originalFetch }
}

{
	// An all-transport-failed frame cools its three real entries without recording strikes.
	const entries = [realEntry, realEntryB, { domain: 'entry-c', armoredPublicKey: innerKey.publicKey }]
	const h = realPostSession([...entries, realRelay], entries)
	const originalFetch = globalThis.fetch
	globalThis.fetch = (async () => new Response('unavailable', { status: 503 })) as typeof fetch
	try {
		const result = await VoiceV4Session.prototype['postMedia'].call(
			h.session, innerArmor, realRelay, h.scope, h.snapshot, false,
		)
		assert.equal(result, 'unavailable')
		for (const entry of entries) {
			assert.equal(h.session.mediaEntryPool.transportFailCounts.get(entry.domain) ?? 0, 0)
			const remaining = h.session.mediaEntryPool.coolUntilMs.get(entry.domain)! - Date.now()
			assert.ok(remaining > 0 && remaining <= ENTRY_TRANSPORT_COOLDOWN_MS,
				'all-failed frame applies only the three-second cooldown')
		}
	} finally { globalThis.fetch = originalFetch }
}

{
	// C1a: transport failures are settled at frame end with the frame-wide success bit.
	for (const [name, status, gotResponse] of [
		['empty 200', 200, true], ['non-JSON 200', 200, true], ['4xx', 404, true],
		['5xx', 503, true], ['timeout', null, false], ['disconnect', null, false],
	] as Array<[string, number | null, boolean]>) {
		const h = mediaHarness([
			{ domain: 'entry-a', result: transportOutcome(status, gotResponse) },
			{ domain: 'entry-b', result: acceptedOutcome() },
		])
		const result = await VoiceV4Session.prototype.postMedia.call(
			h.session, 'packet', h.relay, h.scope, h.snapshot, false,
		)
		assert.equal(result, 'accepted', `${name} retries to a working entry`)
		assert.deepEqual(h.posts, ['entry-a', 'entry-b'], `${name} tries the alternate entry`)
		const failure = h.records.find(args => args[0] === 'entry-a')!
		assert.equal(failure.length, 8, `${name} records all C1a dimensions`)
		assert.equal(failure[3], status)
		assert.equal(failure[4], gotResponse)
		assert.equal(failure[6], true, `${name} counts only because the same frame succeeded elsewhere`)
	}

	const allFailed = mediaHarness([
		{ domain: 'entry-a', result: transportOutcome(500, true) },
		{ domain: 'entry-b', result: transportOutcome(null, false) },
		{ domain: 'entry-c', result: transportOutcome(200, true) },
	])
	await VoiceV4Session.prototype.postMedia.call(allFailed.session, 'packet', allFailed.relay,
		allFailed.scope, allFailed.snapshot, false)
	assert.equal(allFailed.records.length, 3)
	assert.ok(allFailed.records.every(args => args.length === 8 && args[6] === false),
		'all-failed frames cool entries without counting a transport strike')

	const business = mediaHarness([
		{ domain: 'entry-a', result: { delivery: 'retry', httpStatus: 200, gotResponse: true,
			businessError: 'pool_full', transportFailure: false } },
		{ domain: 'entry-b', result: acceptedOutcome() },
	])
	assert.equal(await VoiceV4Session.prototype.postMedia.call(business.session, 'packet', business.relay,
		business.scope, business.snapshot, false), 'accepted')
	assert.ok(business.records.some(args => args[0] === 'entry-a' && args[3] === 200 && args[4] === true &&
		args[5] === 'pool_full' && args[6] === false), 'HTTP 200 business errors are recorded as business outcomes')
}

{
	// C2: target_voice_session_not_found is a business outcome that ends this frame immediately.
	const h = mediaHarness([
		{ domain: 'entry-a', result: { delivery: 'missing', httpStatus: 200, gotResponse: true,
			businessError: 'target_voice_session_not_found', transportFailure: false } },
		{ domain: 'entry-b', result: acceptedOutcome() },
	])
	assert.equal(await VoiceV4Session.prototype.postMedia.call(h.session, 'packet', h.relay,
		h.scope, h.snapshot, false), 'missing')
	assert.deepEqual(h.posts, ['entry-a'], 'not_found does not fan out to another entry')
	assert.ok(h.records.some(args => args[0] === 'entry-a' && args[1] === 0 && args[2] === false &&
		args[3] === 200 && args[4] === true && args[5] === 'target_voice_session_not_found' && args[6] === false),
		'not_found is recorded as a business result, without an EWMA success sample')
	assert.ok(!h.records.some(args => args[2] === true), 'not_found never updates EWMA')
}

{
	// C1a: an entry that is no longer eligible is removed without a transport strike.
	const h = mediaHarness([
		{ domain: 'entry-a', result: acceptedOutcome() },
		{ domain: 'entry-b', result: acceptedOutcome() },
	])
	h.session.eligible = (_snapshot: unknown, entry: { domain: string }) => entry.domain !== 'entry-a'
	assert.equal(await VoiceV4Session.prototype.postMedia.call(h.session, 'packet', h.relay,
		h.scope, h.snapshot, false), 'accepted')
	assert.deepEqual(h.posts, ['entry-b'], 'ineligible candidates are never posted')
	assert.deepEqual(h.records.filter(args => args[0] === 'disqualify' || args[0] === 'entry-a'), [['disqualify', 'entry-a']],
		'disqualification does not record a transport failure')

	const staleDuringWrap = mediaHarness([
		{ domain: 'entry-a', result: { ...acceptedOutcome(), delivery: 'retry', entryIneligible: true } },
		{ domain: 'entry-b', result: acceptedOutcome() },
	])
	assert.equal(await VoiceV4Session.prototype.postMedia.call(staleDuringWrap.session, 'packet', staleDuringWrap.relay,
		staleDuringWrap.scope, staleDuringWrap.snapshot, false), 'accepted')
	assert.deepEqual(staleDuringWrap.records.filter(args => args[0] === 'disqualify' || args[0] === 'entry-a'),
		[['disqualify', 'entry-a']])
}

{
	// C6: only a matching enable control after 100 s without video progress starts recovery.
	const session = Object.create(VoiceV4Session.prototype) as Record<string, any>
	const relay = { domain: 'VIDEO-RELAY' }
	const videoAbort = new AbortController()
	const voiceAbort = new AbortController()
	const videoWindow = { marker: 'video-window' }
	const voiceWindow = { marker: 'voice-window' }
	const voiceRelay = { domain: 'VOICE-RELAY' }
	const command = {
		command: 'voice_listen', v: 3, sessionId: 'same-video-sid', wk: 'wk', temp: '0xTEMP', timestamp: 1,
		tempSig: 'same-temp-signature', pay: { payer: '0xself', notAfter: 100, maxBytes: 0, maxSeconds: 0, sig: 'old-pay' },
	}
	const videoWire = { sid: 'same-video-sid', listens: { [relay.domain]: command } }
	const voiceWire = { sid: 'same-voice-sid', listens: {} }
	const own = {
		video: { wire: videoWire, relay, abort: videoAbort, ready: false, window: videoWindow,
			lastControl: 77, videoListenReadyAtMs: 1000, lastValidVideoChunkAtMs: 0 },
		voice: { wire: voiceWire, relay: voiceRelay, abort: voiceAbort, ready: true, window: voiceWindow },
	}
	const scopeSignal = new AbortController()
	session.own = own
	session.cfg = { callId: 'call-id', sessionId: 'call-session-id', self: '0xself' }
	session.active = true
	session.stopped = false
	session.lifetime = scopeSignal
	session.routeSnapshot = { revoked: new AbortController().signal }
	let signedText = ''
	session.sign = async (text: string) => { signedText = text; return 'fresh-pay-signature' }
	let openedKind = ''
	session.openRound = async (kind: string) => { openedKind = kind; return true }
	const shouldRecover = (control: Record<string, unknown>, now: number) =>
		VoiceV4Session.prototype['shouldRecoverVideoListen'].call(session, control, now)
	const validEnable = { type: 'voice_video_enable_v1', callId: 'call-id', sessionId: 'call-session-id' }
	assert.equal(shouldRecover(validEnable, 100_999), false, 'does not recover before the 100 s threshold')
	assert.equal(shouldRecover({ ...validEnable, sessionId: 'other-session' }, 101_000), false,
		'rejects enable controls for another session')
	assert.equal(shouldRecover({ ...validEnable, callId: 'other-call' }, 101_000), false,
		'rejects enable controls for another call')
	assert.equal(shouldRecover({ ...validEnable, type: 'voice_video_disable_v1' }, 101_000), false,
		'disable does not start recovery')
	assert.equal(shouldRecover(validEnable, 101_000), true, 'matching authenticated enable after 100 s starts recovery')
	VoiceV4Session.prototype['startVideoListenRecovery'].call(session)
	VoiceV4Session.prototype['startVideoListenRecovery'].call(session)
	await session.videoRecovery
	assert.equal(openedKind, 'video', 'reopens only the video channel')
	assert.match(signedText, /^conet\.voice\.sse\.pay\.v3\ntemp=0xtemp\nnotAfter=\d+\nmaxBytes=0\nmaxSeconds=0$/)
	const signedNotAfter = Number(/\nnotAfter=(\d+)\n/.exec(signedText)?.[1])
	assert.ok(signedNotAfter >= Math.floor(Date.now() / 1000) + 172_499 &&
		signedNotAfter <= Math.floor(Date.now() / 1000) + 172_500, 'uses the P13 48 h minus 300 s expiry')
	assert.equal(videoWire.sid, 'same-video-sid', 'keeps the existing video session id')
	assert.equal(videoWire.listens[relay.domain].sessionId, 'same-video-sid')
	assert.equal(videoWire.listens[relay.domain].tempSig, 'same-temp-signature', 'keeps the existing temporary listen signature')
	assert.equal(videoWire.listens[relay.domain].pay.sig, 'fresh-pay-signature', 're-signs the payment authorization')
	assert.equal(own.video.relay, relay, 'keeps the selected video relay')
	assert.equal(own.video.abort, videoAbort, 'keeps the existing video listen handle')
	assert.equal(videoAbort.signal.aborted, true, 'interrupts the stalled video SSE before re-listening')
	assert.equal(own.video.ready, false, 'marks the stalled video stream unready')
	assert.equal(own.video.window, videoWindow, 'preserves the video replay window')
	assert.equal(own.video.lastControl, 77, 'preserves the video control sequence')
	assert.equal(own.voice.wire.sid, 'same-voice-sid')
	assert.equal(own.voice.relay, voiceRelay)
	assert.equal(own.voice.abort, voiceAbort, 'leaves the audio stream untouched')
	assert.equal(own.voice.window, voiceWindow)
}

{
	// Warm-up: every entry carries frames until each can be measured.
	const entries = ['a', 'b', 'c', 'd', 'e', 'f']
	assert.deepEqual(entryLatencyBand(entries, ms([]), n([]), 0), entries)
	assert.deepEqual(entryLatencyBand(entries, ms([['a', 300]]), n([['a', 3]]), 17), entries)
}

{
	assert.equal(ENTRY_TRANSPORT_COOLDOWN_MS, 3000)
	assert.equal(ENTRY_TRANSPORT_FAIL_LIMIT, 3)
	assert.equal(ENTRY_MAX_POSTS_PER_SEC, 15)
	assert.equal(ENTRY_FALLBACK_MIN_AVAILABLE, 2)
}

{
	// Snapshot is a read-only projection for empty, unsampled, and sampled pools.
	const nodes: Node[] = [{ domain: 'a' }, { domain: 'b' }, { domain: 'c' }]
	const pool = new VoiceEntryPool<Node>(async (count, exclude) =>
		nodes.filter((node) => !exclude.has(node.domain)).slice(0, count), () => 0)
	assert.deepEqual(pool.snapshot(), [])
	const selected = await pool.next(new Set())
	assert.ok(selected)
	const unsampled = pool.snapshot()
	assert.equal(unsampled.length, 3)
	assert.deepEqual(unsampled.find((entry) => entry.domain === selected!.domain), {
		domain: selected!.domain,
		ms: null,
		samples: 0,
	})

	pool.record(selected!.domain, 12.6, true)
	const sampled = pool.snapshot()
	assert.deepEqual(sampled.find((entry) => entry.domain === selected!.domain), {
		domain: selected!.domain,
		ms: 13,
		samples: 1,
	})
	sampled.find((entry) => entry.domain === selected!.domain)!.ms = 999
	assert.equal(pool.snapshot().find((entry) => entry.domain === selected!.domain)!.ms, 13)

	pool.disqualify(selected!.domain)
	assert.equal(pool.snapshot().some((entry) => entry.domain === selected!.domain), false)
}

{
	// After warm-up: only entries within 50 ms of the fastest.
	const entries = ['a', 'b', 'c', 'd', 'e', 'f']
	const ewma = ms([['a', 300], ['b', 320], ['c', 345], ['d', 395], ['e', 600], ['f', 700]])
	const samples = n(entries.map((e) => [e, 5] as [string, number]))
	assert.deepEqual(entryLatencyBand(entries, ewma, samples, 18).sort(), ['a', 'b', 'c'])
	// A lone fast entry does not pull a slow partner in: the fastest close pair wins.
	const lone = ms([['a', 200], ['b', 500], ['c', 520], ['d', 560], ['e', 600], ['f', 700]])
	assert.deepEqual(entryLatencyBand(entries, lone, samples, 18), ['b', 'c'])
	// No two entries close at all: the fastest two.
	const spread = ms([['a', 200], ['b', 300], ['c', 400], ['d', 500], ['e', 600], ['f', 700]])
	assert.deepEqual(entryLatencyBand(entries, spread, samples, 18), ['a', 'b'])
	// Measured entries outside the band get no frames.
	assert.deepEqual(entryLatencyBand(entries, ewma, samples, 3 * ENTRY_BAND_PROBE_EVERY - 1).sort(), ['a', 'b', 'c'])
	// A new, unmeasured candidate gets one pick in eight until it is measured.
	const grown = [...entries, 'g']
	assert.deepEqual(entryLatencyBand(grown, ewma, samples, 3 * ENTRY_BAND_PROBE_EVERY - 1), ['g'])
	assert.deepEqual(entryLatencyBand(grown, ewma, samples, 3 * ENTRY_BAND_PROBE_EVERY).sort(), ['a', 'b', 'c'])
}

{
	// Within the band the entry is random and never the same twice in a row.
	let r = 0
	const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280)
	let last: string | null = null
	const seen = new Set<string>()
	for (let i = 0; i < 200; i += 1) {
		const pick = pickFromBand(['a', 'b', 'c'], last, rnd)
		assert.notEqual(pick, last)
		seen.add(pick as string)
		last = pick
	}
	assert.deepEqual([...seen].sort(), ['a', 'b', 'c'])
	assert.equal(pickFromBand(['a'], 'a'), 'a')
	assert.equal(pickFromBand([], null), null)
}

/** Fake network: each entry has its own post time ± jitter. */
type Node = { domain: string }
const means: Record<string, number> = {}
const universe: Node[] = []
for (let i = 0; i < 25; i += 1) {
	const domain = `e${i}`
	universe.push({ domain })
	means[domain] = 300 + ((i * 37) % 400) // 300–700 ms, like the healthy entries seen live
}
let seed = 11
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const picker = async (count: number, exclude: Set<string>) => {
	const free = universe.filter((u) => !exclude.has(u.domain))
	const out: Node[] = []
	while (out.length < count && free.length) out.push(free.splice(Math.floor(rand() * free.length), 1)[0])
	return out
}

{
	// Excluded domains (relay, mailboxes, tried) are never returned; three attributable
	// transport failures drop an entry, with a 3-second cooldown between attempts.
	const pool = new VoiceEntryPool<Node>(picker, rand)
	const exclude = new Set(['e0', 'e1', 'e2'])
	for (let i = 0; i < 50; i += 1) {
		const node = await pool.next(exclude)
		assert.ok(node && !exclude.has(node.domain))
		pool.record(node!.domain, means[node!.domain], true)
	}
	const before = new Set<string>()
	for (let i = 0; i < 6; i += 1) {
		const node = await pool.next(exclude)
		assert.ok(node)
		for (let failure = 0; failure < ENTRY_TRANSPORT_FAIL_LIMIT; failure += 1) {
			pool.record(node!.domain, 0, false, 500, true, null, true, 10_000 + i * 20_000 + failure * 4_000)
		}
		before.add(node!.domain)
	}
	for (let i = 0; i < 20; i += 1) {
		const node = await pool.next(exclude)
		assert.ok(node)
		assert.ok(!before.has(node!.domain))
	}
}

{
	// Business errors rotate without cooling/dropping; pool-external reports are ignored.
	const pool = new VoiceEntryPool<Node>(async (count, exclude) =>
		universe.filter((node) => !exclude.has(node.domain)).slice(0, count), () => 0,
	)
	const first = await pool.next(new Set(), 100)
	assert.ok(first)
	const startSize = pool.size
	pool.record(first!.domain, 1, false, 200, true, 'not_found', true, 101)
	pool.record('not-in-pool', 1, false, 500, true, null, true, 101)
	assert.equal(pool.size, startSize)
	const second = await pool.next(new Set(), 102)
	assert.ok(second)
	assert.notEqual(second!.domain, first!.domain)
	assert.ok(pool.size <= startSize)
}

{
	// Once the 12-candidate budget is spent and fewer than two in-pool entries remain,
	// the full-table fallback returns one-off entries without growing pool state.
	seed = 30
	const requested = new Set<string>()
	const trackingPicker = async (count: number, exclude: Set<string>) => {
		const fresh = await picker(count, exclude)
		fresh.forEach((node) => requested.add(node.domain))
		return fresh
	}
	const trackedPool = new VoiceEntryPool<Node>(trackingPicker, rand)
	for (let i = 0; i < 80; i += 1) {
		const node = await trackedPool.next(new Set(), 20_000 + i * 1_100)
		assert.ok(node)
		trackedPool.record(node!.domain, means[node!.domain], true, 200, true, null, false, 20_000 + i * 1_100)
		trackedPool.disqualify(node!.domain)
		if (trackedPool.size === 0) break
	}
	assert.ok(requested.size >= ENTRY_POOL_MAX_TRIED)
	for (const domain of requested) trackedPool.disqualify(domain)
	const sizeBeforeFallback = trackedPool.size
	const triedDomains = new Set(requested)
	const fallback = await trackedPool.next(new Set(), 120_000)
	assert.ok(fallback)
	assert.ok(!triedDomains.has(fallback!.domain))
	assert.equal(trackedPool.size, sizeBeforeFallback)
	const nextFallback = await trackedPool.next(new Set(), 120_001)
	assert.ok(nextFallback)
	assert.equal(trackedPool.size, sizeBeforeFallback)
}

{
	// Saturated entries in the latency band must not make next() return null;
	// it expands to another eligible in-band pool entry when possible.
	seed = 8
	const pool = new VoiceEntryPool<Node>(picker, rand)
	const domains = new Set<string>()
	for (let i = 0; i < 180; i += 1) {
		const now = 50_000
		const node = await pool.next(new Set(), now)
		assert.ok(node, `no entry at pick ${i}`)
		domains.add(node!.domain)
		pool.record(node!.domain, means[node!.domain], true, 200, true, null, false, now)
	}
	assert.ok(domains.size >= 2)
	const final = await pool.next(new Set(), 50_000)
	assert.ok(final, 'all-at-cap band must fall back to an eligible band member')
}

/**
 * 80 ms frames for 60 s. Arrival = send + entry time ± 20 ms. Out-of-order share
 * at the peer: random entry per frame (old) vs the per-call band (new).
 */
async function outOfOrder(useBand: boolean, callSeed: number): Promise<number> {
	seed = callSeed
	const pool = new VoiceEntryPool<Node>(picker, rand)
	const arrivals: Array<{ at: number; seq: number }> = []
	for (let seq = 0; seq < 750; seq += 1) {
		const nowMs = seq * 80
		let domain: string
		if (useBand) {
			const node = await pool.next(new Set(), nowMs)
			domain = node!.domain
		} else {
			domain = universe[Math.floor(rand() * universe.length)].domain
		}
		const post = means[domain] + (rand() * 40 - 20)
		if (useBand) pool.record(domain, post, true, 200, true, null, false, nowMs)
		arrivals.push({ at: nowMs + post, seq })
	}
	arrivals.sort((a, b) => a.at - b.at)
	let ooo = 0
	let max = -1
	for (const a of arrivals) {
		if (a.seq < max) ooo += 1
		max = Math.max(max, a.seq)
	}
	return ooo / arrivals.length
}

{
	let sumOld = 0
	let sumNew = 0
	const seeds = [3, 5, 7, 9, 11, 13]
	for (const s of seeds) {
		const oldOoo = await outOfOrder(false, s)
		const newOoo = await outOfOrder(true, s)
		assert.ok(oldOoo > 0.2, `old ooo ${oldOoo}`)
		assert.ok(newOoo < oldOoo / 2, `seed ${s}: new ooo ${newOoo} old ${oldOoo}`)
		sumOld += oldOoo
		sumNew += newOoo
	}
	// About 39 % out of order with a random entry per frame, about 5 % in the band.
	assert.ok(sumNew / seeds.length < sumOld / seeds.length / 3, `avg new ${sumNew / seeds.length} old ${sumOld / seeds.length}`)
}

{
	// Every call starts its own pool: the candidates are picked again.
	seed = 99
	const a = new VoiceEntryPool<Node>(picker, rand)
	await a.next(new Set())
	const b = new VoiceEntryPool<Node>(picker, rand)
	await b.next(new Set())
	assert.notDeepEqual(a.snapshot().map((s) => s.domain).sort(), b.snapshot().map((s) => s.domain).sort())
}

console.log('voice entry pool ok')

{
	// While looking for close entries the pool stays at most target + 2, and a call tries 12 at most.
	seed = 21
	const pool = new VoiceEntryPool<Node>(picker, rand)
	let maxSize = 0
	for (let i = 0; i < 600; i += 1) {
		const node = await pool.next(new Set())
		pool.record(node!.domain, means[node!.domain] + (rand() * 40 - 20), true)
		maxSize = Math.max(maxSize, pool.size)
	}
	assert.ok(maxSize <= 8, `pool grew to ${maxSize}`)
}
console.log('voice entry pool size ok')
