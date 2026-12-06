/**
 * @jest-environment node
 *
 * Incoming offer admission: Voice V4 only (proto 3 recovery removed). Shared D78 vectors + V4 positive path.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('./cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))

import * as fs from 'fs'
import * as path from 'path'
import { createHash } from 'crypto'
import {
	admitIncomingVoiceOffer,
	offerReplacesLiveCall,
	recoverVoiceCallOfferSigner,
	setIncomingOfferTagLookup,
	type VoiceCallSignal,
} from './voiceCallSession'
import { offerV4SchemaOk } from '@/services/voiceV4Schema'
import { voiceOfferDedup } from './voiceOfferDedup'

const SHARED = path.join(
	__dirname,
	'../services/__fixtures__/voice-v4/vectors/wire/offer-admission-shared.json',
)

type SharedCase = {
	id: string
	expect: 'accept' | 'reject'
	failureCode: string | null
	offer: VoiceCallSignal
}

const shared = JSON.parse(fs.readFileSync(SHARED, 'utf8')) as {
	nowMs: number
	cases: SharedCase[]
}

beforeEach(() => {
	setIncomingOfferTagLookup(null)
})

describe('shared offer-admission-shared.json (D78 / D80)', () => {
	it('fixture bytes match frozen sha256', () => {
		const buf = fs.readFileSync(SHARED)
		expect(buf.length).toBe(23410)
		expect(createHash('sha256').update(buf).digest('hex')).toBe(
			'89ddd4cbacdd65d1f1a0cf4e752c0b8854062d48de653ddf9bf9445d22d28263',
		)
	})

	it.each(shared.cases.map((c) => [c.id, c] as const))('%s', (_id, c) => {
		const schemaOk = offerV4SchemaOk(c.offer)
		const signer = recoverVoiceCallOfferSigner(c.offer)
		if (c.expect === 'accept') {
			expect(schemaOk).toBe(true)
			expect(signer).toBeTruthy()
			const first = admitIncomingVoiceOffer(c.offer, shared.nowMs)
			expect(first).toEqual({ ok: true, callerEoa: String(signer) })
			expect(admitIncomingVoiceOffer(c.offer, shared.nowMs)).toEqual({ ok: false, reason: 'duplicate' })
			return
		}
		const admitted = admitIncomingVoiceOffer(c.offer, shared.nowMs)
		expect(admitted.ok).toBe(false)
		if (c.id === 'reject_proto3_callerSignature') {
			expect(schemaOk).toBe(false)
			expect(signer).toBeNull()
			expect(admitted).toEqual({ ok: false, reason: 'no_signer' })
		}
		if (c.id === 'reject_callId_eq_sessionId' || c.id.startsWith('reject_codec_')) {
			expect(schemaOk).toBe(false)
			expect(signer).toBeNull()
		}
		if (c.id === 'reject_sig_not_from') {
			expect(signer).toBeNull()
		}
	})
})


describe('admitIncomingVoiceOffer — proto 3 removed', () => {
	it('proto 3 callerSignature never recovers a signer', () => {
		const offer = {
			type: 'voice_call_offer_v1',
			proto: 3,
			callId: 'proto3-call-aaaaaaaaaaaaaaaaaaaaaaaa',
			sessionId: 'proto3-sess-bbbbbbbbbbbbbbbbbbbbbbbb',
			from: '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a',
			to: '0x1563915e194d8cfba1943570603f7606a3115508',
			codec: 'audio/pcm;rate=16000',
			callerPgp: 'cGdw',
			callerRoute: 'cm91dGU=',
			createdAt: shared.nowMs,
			timestamp: shared.nowMs,
			expiresAt: shared.nowMs + 900_000,
			callerSignature: '0x' + 'ab'.repeat(65),
		} as VoiceCallSignal
		expect(recoverVoiceCallOfferSigner(offer)).toBeNull()
		expect(admitIncomingVoiceOffer(offer, shared.nowMs)).toEqual({ ok: false, reason: 'no_signer' })
	})

	it('isAdmitted is read-only around a refused proto 3 handle', () => {
		const callId = 'refused-call-cccccccccccccccccccccccc'
		const sessionId = 'refused-sess-dddddddddddddddddddddddd'
		expect(voiceOfferDedup.isAdmitted(callId, sessionId)).toBe(false)
		expect(
			admitIncomingVoiceOffer(
				{
					type: 'voice_call_offer_v1',
					proto: 3,
					callId,
					sessionId,
					from: '0x3333333333333333333333333333333333333333',
					to: '0x1563915e194d8cfba1943570603f7606a3115508',
					codec: 'opus',
					createdAt: shared.nowMs,
					timestamp: shared.nowMs,
					expiresAt: shared.nowMs + 900_000,
				} as VoiceCallSignal,
				shared.nowMs,
			).ok,
		).toBe(false)
		expect(voiceOfferDedup.isAdmitted(callId, sessionId)).toBe(false)
	})
})

describe('offerReplacesLiveCall (v70 §77)', () => {
	const now = Date.now()
	const live = new Set(['live-s'])
	const ringing = (over: Record<string, unknown> = {}) => ({
		callId: 'o-1',
		sessionId: 'other-s',
		createdAt: now,
		timestamp: now,
		expiresAt: now + 900_000,
		...over,
	})
	test('a ringing offer that arrived after the current call started replaces it', () => {
		expect(offerReplacesLiveCall(ringing(), live, now - 60_000)).toBe(true)
	})
	test('the current call itself never replaces it', () => {
		expect(offerReplacesLiveCall(ringing({ sessionId: 'live-s' }), live, now - 60_000)).toBe(false)
	})
	test('an older offer (before the current call started) does not replace it', () => {
		expect(
			offerReplacesLiveCall(ringing({ createdAt: now - 120_000, timestamp: now - 120_000 }), live, now - 60_000),
		).toBe(false)
	})
	test('a terminal or expired offer does not replace it', () => {
		expect(offerReplacesLiveCall(ringing({ expiresAt: now - 1 }), live, now - 60_000)).toBe(false)
	})
	test('no live call or unknown start: nothing is detached', () => {
		expect(offerReplacesLiveCall(ringing(), new Set(), now - 60_000)).toBe(false)
		expect(offerReplacesLiveCall(ringing(), live, 0)).toBe(false)
	})
})
