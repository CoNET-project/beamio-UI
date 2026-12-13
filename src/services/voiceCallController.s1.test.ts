/**
 * @jest-environment node
 *
 * P6: first_fetch_pending is not trusted caller material and must not fill a peer route.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })

const mockIsNative = jest.fn(() => false)
const mockVerifyOfferV4 = jest.fn<Promise<boolean>, [unknown, string]>(async () => true)
const mockCreateAcceptV4 = jest.fn<Promise<never>, [unknown, unknown, unknown]>(async () => {
	throw new Error('s1_probe_reached_createAcceptV4')
})
const mockCallAllowed = jest.fn(() => true)
const mockResolveTrustedRoute = jest.fn()
const mockRecordFirstPinFor = jest.fn()
const mockLookupRecipientRecord = jest.fn(async () => null)

jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: () => mockIsNative(),
}))
jest.mock('./voiceV4Verification', () => ({
	verifyOfferV4: (offer: unknown, recipient: string) => mockVerifyOfferV4(offer, recipient),
}))
jest.mock('./voiceV4Flow', () => ({
	createAcceptV4: (wallet: unknown, offer: unknown, store: unknown) =>
		mockCreateAcceptV4(wallet, offer, store),
}))
jest.mock('./voiceV4Inbox', () => ({
	retainIncomingV4: jest.fn(async () => true),
	forgetOutgoingV4: jest.fn(),
}))
jest.mock('./voiceV4Media', () => ({ V4_RELAY_INTEROP_READY: true }))
jest.mock('./voiceEphemeralV4', () => ({ browserVoiceEphemeralV4: {} }))
jest.mock('./voiceV4Relay', () => ({}))
jest.mock('./nativeVoiceV4Bridge', () => ({}))
jest.mock('./nativeVoiceV4Handoff', () => ({}))
jest.mock('./callCapability', () => ({
	callAllowed: () => mockCallAllowed(),
}))
jest.mock('./callCapabilityRuntime', () => ({
	getCallCapabilityState: () => ({}),
}))
jest.mock('./chatWorkerBridge', () => ({
	startWorkerVoiceListen: jest.fn(async () => true),
	stopWorkerVoiceListen: jest.fn(async () => {}),
	forgetWorkerVoiceCall: jest.fn(),
}))
jest.mock('./chat', () => ({
	sendMessage: jest.fn(async () => false),
	getOwnMailboxRouteArmor: () => '',
	lookupRecipientRecord: () => mockLookupRecipientRecord(),
}))
jest.mock('@/utils/recipientPublicKey', () => ({
	resolveTrustedRoute: (contact: unknown, lookup: unknown) => mockResolveTrustedRoute(contact, lookup),
	recordFirstPinFor: (address: unknown, trust: unknown) => mockRecordFirstPinFor(address, trust),
}))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({
	publishNativePwaLog: () => {},
}))

import * as fs from 'fs'
import * as path from 'path'
import { createHash } from 'crypto'
import { recoverVoiceCallOfferSigner, type VoiceCallSignal } from '@/utils/voiceCallSession'
import { createVoiceCallController, resolvePeerVoiceMaterialAsync } from './voiceCallController'

const SHARED = path.join(__dirname, '__fixtures__/voice-v4/vectors/wire/offer-admission-shared.json')

function loadPositiveV4(): VoiceCallSignal {
	const shared = JSON.parse(fs.readFileSync(SHARED, 'utf8')) as {
		cases: Array<{ id: string; offer: VoiceCallSignal }>
	}
	const hit = shared.cases.find((c) => c.id === 'positive_v4_offer')
	if (!hit) throw new Error('missing positive_v4_offer')
	return hit.offer
}

describe('P6 caller material trust', () => {
	let nowSpy: jest.SpyInstance<number, []> | undefined

	beforeEach(() => {
		jest.clearAllMocks()
		mockIsNative.mockReturnValue(false)
		mockVerifyOfferV4.mockResolvedValue(true)
		mockCallAllowed.mockReturnValue(true)
		mockCreateAcceptV4.mockImplementation(async () => {
			throw new Error('s1_probe_reached_createAcceptV4')
		})
	})

	afterEach(() => {
		nowSpy?.mockRestore()
		nowSpy = undefined
	})

	it('fixture sha256 unchanged', () => {
		const buf = fs.readFileSync(SHARED)
		expect(buf.length).toBe(33699)
		expect(createHash('sha256').update(buf).digest('hex')).toBe(
			'a31a96a0692434dd02d9731ebbf2efbeaa2243be96a88b13c4d1379aa26bf985',
		)
	})

	it('first_fetch_pending held material remains empty and does not record a first pin', async () => {
		mockResolveTrustedRoute.mockResolvedValue({
			ok: false,
			code: 'first_fetch_pending',
			held: { publicArmored: 'HELD-PGP', routersArmoreds: 'HELD-ROUTE', fingerprint: 'fp' },
		})
		const material = await resolvePeerVoiceMaterialAsync(
			[{ address: '0x19e7E376E7C213B70E7E7e46Cc70a5dD086dAff2A', chatData: {} }],
			'0x19e7E376E7C213B70E7E7e46Cc70a5dD086dAff2A',
			'0x' + '11'.repeat(32),
		)
		expect(material).toEqual({ peerPgp: '', peerRoute: '' })
		expect(mockRecordFirstPinFor).not.toHaveBeenCalled()
	})

	it('acceptIncoming is reached for verified V4 even when peerPgp/peerRoute are empty', async () => {
		const offer = loadPositiveV4()
		expect(recoverVoiceCallOfferSigner(offer)).toBeTruthy()
		const ctrl = createVoiceCallController({
			privateKey: '0x' + '11'.repeat(32),
			localCallId: offer.callId,
			peerEoa: offer.from,
			peerPgp: '',
			peerRoute: '',
			allNodes: [],
		})
		nowSpy = jest.spyOn(Date, 'now').mockReturnValue(offer.createdAt + 1_000)
		const result = await ctrl.acceptIncoming(offer)
		expect(result).toBeNull()
		expect(mockVerifyOfferV4).toHaveBeenCalled()
		expect(mockCreateAcceptV4).toHaveBeenCalled()
	})

	it('rejects expired offer at offer.expiresAt without calling createAcceptV4', async () => {
		const offer = loadPositiveV4()
		expect(recoverVoiceCallOfferSigner(offer)).toBeTruthy()
		nowSpy = jest.spyOn(Date, 'now').mockReturnValue(offer.expiresAt)
		const ctrl = createVoiceCallController({
			privateKey: '0x' + '11'.repeat(32),
			localCallId: offer.callId,
			peerEoa: offer.from,
			peerPgp: '',
			peerRoute: '',
			allNodes: [],
		})
		const result = await ctrl.acceptIncoming(offer)
		expect(result).toBeNull()
		expect(mockVerifyOfferV4).toHaveBeenCalled()
		expect(mockCreateAcceptV4).not.toHaveBeenCalled()
	})

	it('recover address ≠ from must not answer', () => {
		const offer = loadPositiveV4()
		const mismatched = {
			...offer,
			from: '0x0000000000000000000000000000000000000001',
		} as VoiceCallSignal
		expect(recoverVoiceCallOfferSigner(mismatched)).toBeNull()
	})

	it('route_unconfirmed / fingerprint_changed stay empty (existing held copy)', async () => {
		for (const code of ['route_unconfirmed', 'fingerprint_changed'] as const) {
			mockResolveTrustedRoute.mockResolvedValue({
				ok: false,
				code,
				held: { publicArmored: 'X', routersArmoreds: 'Y', fingerprint: 'fp' },
			})
			const material = await resolvePeerVoiceMaterialAsync(
				[{ address: '0x19e7E376E7C213B70E7E7e46Cc70a5dD086dAff2A', chatData: {} }],
				'0x19e7E376E7C213B70E7E7e46Cc70a5dD086dAff2A',
				'0x' + '11'.repeat(32),
			)
			expect(material).toEqual({ peerPgp: '', peerRoute: '' })
		}
	})
})
