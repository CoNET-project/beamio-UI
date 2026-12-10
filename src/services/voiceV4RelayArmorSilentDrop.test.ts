/**
 * @jest-environment node
 *
 * D556c item 4 / continuation 6(b): missing relayArmor is a closed-set failure.
 * It must be refused by offerV4SchemaOk / acceptV4SchemaOk (and thus verifyOfferV4 /
 * verifyAcceptV4) and must never become declined or F7 via voiceV4RelayCheck.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })

import { Wallet } from 'ethers'
import { offerV4SchemaOk, acceptV4SchemaOk } from './voiceV4Schema'
import { verifyOfferV4, verifyAcceptV4 } from './voiceV4Verification'
import {
	classifyAcceptRelays,
	classifyOfferRelays,
	declineWhenRelayCheckFails,
} from './voiceV4RelayCheck'
import { gateShellAcceptRelaysBeforeForward } from './shellAcceptRelayGate'

const { offer: OFFER, accept: ACCEPT } = require('../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json')

function stripRelayArmor(channel: Record<string, unknown>): Record<string, unknown> {
	const { relayArmor: _drop, ...rest } = channel
	return rest
}

describe('missing relayArmor → closed-set silent drop (not declined, not F7)', () => {
	test('offer / accept schema and verify* refuse a channel with no relayArmor', async () => {
		const badOffer = { ...OFFER, cv: stripRelayArmor(OFFER.cv) }
		expect(offerV4SchemaOk(badOffer)).toBe(false)
		expect(await verifyOfferV4(badOffer, OFFER.to, OFFER.createdAt)).toBe(false)

		const badAccept = { ...ACCEPT, ev: stripRelayArmor(ACCEPT.ev) }
		expect(acceptV4SchemaOk(badAccept, OFFER)).toBe(false)
		expect(await verifyAcceptV4(badAccept, OFFER, ACCEPT.createdAt)).toBe(false)
	})

	test('classify* reports closed_set when relayArmor is missing; declineWhenRelayCheckFails does not decline', async () => {
		const missing = { cv: stripRelayArmor(OFFER.cv), cV: OFFER.cV }
		expect(await classifyOfferRelays(missing as never, async () => true)).toBe('closed_set')

		const decline = jest.fn(async () => true)
		expect(await declineWhenRelayCheckFails(missing as never, decline, async () => true)).toBe(false)
		expect(decline).not.toHaveBeenCalled()

		expect(await classifyAcceptRelays({ ev: stripRelayArmor(ACCEPT.ev), eV: ACCEPT.eV } as never, async () => true)).toBe('closed_set')
	})

	test('shell gate: missing relayArmor blocks without F7 send and without connection_lost end', async () => {
		const wallet = Wallet.createRandom()
		const send = jest.fn(async () => true)
		const endLocal = jest.fn()
		const offer = {
			callId: 'ab'.repeat(16),
			sessionId: 'cd'.repeat(16),
			to: '0x' + '2'.repeat(40),
			expiresAt: Date.now() + 3_600_000,
		}
		const accept = {
			ev: { sid: '11'.repeat(16) },
			eV: {
				sid: '22'.repeat(16),
				relayArmor: '-----BEGIN PGP PUBLIC KEY BLOCK-----\nx\n-----END PGP PUBLIC KEY BLOCK-----',
			},
		}
		const result = await gateShellAcceptRelaysBeforeForward({
			accept,
			offer,
			privateKey: wallet.privateKey,
			chats: [],
			nodes: [],
			callRows: null,
			send,
			resolvePeer: async () => ({ peerPgp: 'p', peerRoute: 'r' }),
			endLocalAsConnectionLost: endLocal,
			isInfra: async () => true,
		})
		expect(result).toBe('blocked')
		expect(send).not.toHaveBeenCalled()
		expect(endLocal).not.toHaveBeenCalled()
	})
})
