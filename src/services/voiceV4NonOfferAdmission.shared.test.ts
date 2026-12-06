/**
 * @jest-environment node
 *
 * Shared non-offer admission vectors (Voice V4, three SDKs). The fixture is the Android copy at 6b1d7af, byte for byte.
 * Each layer is checked by the PWA function that decides that kind of case:
 *   sdk_inbound_discard              isUnknownVoiceProtocolChatType(plaintext line)   expect reject <=> classifier true
 *   host_accept and sdk_inbound accept   verifyAcceptV4(accept, offer, nowMs)         expect accept <=> true
 *   sdk_inbound reject_unknown_voice_type   isUnknownVoiceProtocolChatType(signal line)
 * The sdk_inbound control and chat-end cases have no separately callable PWA function (the decision is inline in
 * classifyProtectedV4, after PGP decryption). They are listed as todo and are not asserted. No expectation is changed here.
 *
 * VOICE_V4_NON_OFFER_VECTOR_PATH is a test-only override, used by the negative control with a copy outside the repository.
 */
import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import { isUnknownVoiceProtocolChatType } from '@/utils/voiceCallSignal'
import { verifyAcceptV4, verifyOfferV4 } from './voiceV4Verification'
import type { V4Accept, V4Offer } from './voiceV4Schema'

const FIXTURE = join(__dirname, '__fixtures__', 'voice-v4', 'vectors', 'wire', 'non-offer-admission-shared.json')
const VECTOR = process.env.VOICE_V4_NON_OFFER_VECTOR_PATH || FIXTURE
const FIXTURE_SHA256 = 'ad834624965cf9eed6560bbac7d931cf76e4fca76b97af154a827283c6a01a59'
const FIXTURE_BYTES = 94578

type Layer = 'sdk_inbound' | 'sdk_inbound_discard' | 'host_accept'
type SharedCase = {
	id: string
	layer: Layer
	expect: 'accept' | 'reject'
	failureCode: string | null
	discard?: boolean
	plaintext?: string
	offer?: V4Offer
	accept?: V4Accept
	signal?: Record<string, unknown>
}

const raw = readFileSync(VECTOR)
const shared = JSON.parse(raw.toString('utf8')) as { nowMs: number; localEoa: string; cases: SharedCase[] }
const byLayer = (layer: Layer): SharedCase[] => shared.cases.filter((c) => c.layer === layer)
const acceptCases = shared.cases.filter((c) => c.accept !== undefined)
const unknownTypeCase = 'reject_unknown_voice_type'
const notAsserted = byLayer('sdk_inbound')
	.filter((c) => c.accept === undefined && c.id !== unknownTypeCase)
	.map((c) => c.id)

describe('shared non-offer-admission-shared.json (Voice V4 three-SDK vector; Android fixture 6b1d7af)', () => {
	it('fixture bytes match the frozen sha256 and size, and are ASCII only', () => {
		expect(raw.length).toBe(FIXTURE_BYTES)
		expect(createHash('sha256').update(raw).digest('hex')).toBe(FIXTURE_SHA256)
		expect(raw.every((b) => b < 0x80)).toBe(true)
	})

	it('32 cases: 15 sdk_inbound, 16 sdk_inbound_discard, 1 host_accept; 21 asserted, 11 not asserted', () => {
		expect(shared.cases.length).toBe(32)
		expect(byLayer('sdk_inbound').length).toBe(15)
		expect(byLayer('sdk_inbound_discard').length).toBe(16)
		expect(byLayer('host_accept').length).toBe(1)
		expect(notAsserted.length).toBe(11)
	})

	it('vector internal: the discard flag equals expect === reject on every discard-layer case', () => {
		for (const c of byLayer('sdk_inbound_discard')) {
			expect([c.id, c.discard]).toEqual([c.id, c.expect === 'reject'])
		}
	})

	it('precondition: the offer of the accept cases verifies at nowMs (recipient = its to)', async () => {
		const offer = shared.cases.find((c) => c.id === 'positive_accept_in_window')!.offer!
		expect(await verifyOfferV4(offer, offer.to, shared.nowMs)).toBe(true)
	})

	describe('sdk_inbound_discard: PWA inbound unknown voice* guard on the plaintext line', () => {
		it.each(byLayer('sdk_inbound_discard').map((c) => [c.id, c] as const))('%s', (_id, c) => {
			expect(isUnknownVoiceProtocolChatType(c.plaintext)).toBe(c.expect === 'reject')
		})
	})

	describe('accept admission: verifyAcceptV4(accept, offer, nowMs) for host_accept and sdk_inbound accept cases', () => {
		it.each(acceptCases.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
			expect(await verifyAcceptV4(c.accept, c.offer!, shared.nowMs)).toBe(c.expect === 'accept')
		})
	})

	describe('sdk_inbound unknown voice* type: the inbound guard on the signal line', () => {
		it(unknownTypeCase, () => {
			const c = shared.cases.find((x) => x.id === unknownTypeCase)!
			expect(isUnknownVoiceProtocolChatType(JSON.stringify(c.signal))).toBe(c.expect === 'reject')
		})
	})

	describe('not asserted (待裁): sdk_inbound control and chat-end cases, no separately callable PWA admission function', () => {
		for (const id of notAsserted) it.todo(id)
	})
})
