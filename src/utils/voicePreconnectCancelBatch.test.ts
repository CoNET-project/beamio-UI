/**
 * @jest-environment node
 *
 * Pre-connect cancel, batch and record class (Chat call protocol §5A). The offer is the shared fixture positive case;
 * its keys are the fixture's TEST ONLY deterministic scalars (never accounts or production). Real EIP-191 signatures.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('./cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('./cashTreesNativeNfc', () => ({ dispatchNativeSystemCallAction: jest.fn() }))

import * as fs from 'fs'
import * as path from 'path'
import { Wallet } from 'ethers'
import {
	makePreconnectCancelSignal,
	preconnectCancelRecordStatus,
	verifiedVoiceOfferFromLine,
	voiceCallHandlesEndedInBatch,
} from './voiceCallSession'

const FIXTURE = path.join(__dirname, '../services/__fixtures__/voice-v4/vectors/wire/offer-admission-shared.json')
const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))
const positive = fixture.cases.find((c: { id: string }) => c.id === 'positive_v4_offer')
const offer = positive.offer as { callId: string; sessionId: string; from: string; to: string; expiresAt: number; createdAt: number }
const CALLER = new Wallet(fixture.testOnlyKeys.callerPrivateKeyHex32.startsWith('0x') ? fixture.testOnlyKeys.callerPrivateKeyHex32 : '0x' + fixture.testOnlyKeys.callerPrivateKeyHex32)
const OTHER = new Wallet('0x' + fixture.testOnlyKeys.otherPrivateKeyHex32)
const NOW = Number(fixture.nowMs)

beforeEach(() => {
	jest.spyOn(Date, 'now').mockReturnValue(NOW)
})
afterEach(() => {
	jest.restoreAllMocks()
})

/** A signed chat line: envelope text is the JSON, signed by `signer`, envelope.from = `signer` address. */
async function line(signer: Wallet, text: string): Promise<string> {
	return JSON.stringify({ timestamp: NOW, text, from: signer.address, signMessage: await signer.signMessage(text) })
}

describe('record class of a verified pre-connect cancel (Chat call protocol §5A)', () => {
	test('arrival after the ring deadline records the timeout/missed class', () => {
		expect(preconnectCancelRecordStatus({ createdAt: NOW }, NOW + 60_000 + 1)).toBe('timed_out')
	})
	test('arrival exactly at the ring deadline records the timeout/missed class', () => {
		expect(preconnectCancelRecordStatus({ createdAt: NOW }, NOW + 60_000)).toBe('timed_out')
	})
	test('arrival before the ring deadline records cancelled', () => {
		expect(preconnectCancelRecordStatus({ createdAt: NOW }, NOW + 60_000 - 1)).toBe('cancelled')
	})
	test('an offer without a readable creation time records cancelled (stated reason: class cannot be read)', () => {
		expect(preconnectCancelRecordStatus({}, 10 ** 13)).toBe('cancelled')
		expect(preconnectCancelRecordStatus(null, 10 ** 13)).toBe('cancelled')
	})
})

describe('offer and cancel in one batch (shared fixture offer, signed)', () => {
	test('the shared positive offer verifies as a chat line (the batch precondition)', async () => {
		const text = JSON.stringify(offer)
		expect(verifiedVoiceOfferFromLine(await line(CALLER, text))).not.toBeNull()
	})

	test('a cancel after its offer in the same batch marks the call ended, so the offer does not ring', async () => {
		const offerLine = await line(CALLER, JSON.stringify(offer))
		const cancel = makePreconnectCancelSignal({ callId: offer.callId, sessionId: offer.sessionId, from: offer.from, to: offer.to, expiresAt: offer.expiresAt }, NOW)
		const cancelLine = await line(CALLER, JSON.stringify(cancel))
		const ended = voiceCallHandlesEndedInBatch([offerLine, cancelLine], undefined, offer.to)
		expect(ended.has(offer.callId)).toBe(true)
		expect(ended.has(offer.sessionId)).toBe(true)
	})

	test('a cancel before its offer in the same batch also marks the call ended', async () => {
		const offerLine = await line(CALLER, JSON.stringify(offer))
		const cancel = makePreconnectCancelSignal({ callId: offer.callId, sessionId: offer.sessionId, from: offer.from, to: offer.to, expiresAt: offer.expiresAt }, NOW)
		const cancelLine = await line(CALLER, JSON.stringify(cancel))
		expect(voiceCallHandlesEndedInBatch([cancelLine, offerLine], undefined, offer.to).has(offer.callId)).toBe(true)
	})

	test('a cancel signed by another key does not end the batch offer', async () => {
		const offerLine = await line(CALLER, JSON.stringify(offer))
		const cancel = makePreconnectCancelSignal({ callId: offer.callId, sessionId: offer.sessionId, from: offer.from, to: offer.to, expiresAt: offer.expiresAt }, NOW)
		const forged = await line(OTHER, JSON.stringify(cancel))
		expect(voiceCallHandlesEndedInBatch([offerLine, forged], undefined, offer.to).size).toBe(0)
	})
})
