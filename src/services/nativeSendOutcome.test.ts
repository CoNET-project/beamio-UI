/**
 * @jest-environment node
 */
// A failed native send says whether it may have reached the entry. Only a provable refusal before the send, or an entry
// answer that it did not store, is `not_sent`; every other failure is `unknown` (never posted again automatically).
import { nativeSendOutcomeOf, sendViaNative, type NativeSendClient } from './nativeSendProtocol'
import { armorDigest, asPgpMessageArmor } from './sendAnswer'

const ARMOR = '-----BEGIN PGP MESSAGE-----\n\nAAAA\n-----END PGP MESSAGE-----'
const DIGEST = armorDigest(asPgpMessageArmor(ARMOR) ?? ARMOR)

const SID = 'native-sid-1'
const base = (client: Partial<NativeSendClient>, extra: Record<string, unknown> = {}) => ({
	client: client as NativeSendClient,
	reuse: true,
	to: {} as never,
	payload: 'synthetic',
	sendId: SID,
	armor: { record: async () => undefined, armor: undefined } as never,
	...extra,
})

describe('native send failure outcome', () => {
	it('a prepare failure is not sent', async () => {
		const r = await sendViaNative(base({
			sendPrepare: async () => { throw new Error('bridge refused') },
			sendArmored: async () => null,
		}))
		expect(r).toMatchObject({ ok: false, code: 'native_prepare_failed' }); expect(nativeSendOutcomeOf(r)).toBe('not_sent')
	})

	it('a bridge error on the armored send is unknown', async () => {
		const r = await sendViaNative(base({
			sendPrepare: async () => ({ sendId: SID, armor: ARMOR, armorDigest: DIGEST }),
			sendArmored: async () => { throw new Error('timeout') },
		}))
		expect(r.ok).toBe(false)
		expect(nativeSendOutcomeOf(r)).toBe('unknown')
	})

	it('an unreadable answer is unknown', async () => {
		const r = await sendViaNative(base({
			sendPrepare: async () => ({ sendId: SID, armor: ARMOR, armorDigest: DIGEST }),
			sendArmored: async () => null,
		}))
		expect(r).toMatchObject({ ok: false, code: 'native_answer_unreadable' }); expect(nativeSendOutcomeOf(r)).toBe('unknown')
	})

	it('a timed-out entry answer is unknown, a stored-refusal entry answer is not sent', async () => {
		const prep = async () => ({ sendId: SID, armor: ARMOR, armorDigest: DIGEST })
		const timeout = await sendViaNative(base({ sendPrepare: prep, sendArmored: async () => ({ sendId: SID, sent: true, entryAnswer: { kind: 'timeout' } } as never) }))
		expect(nativeSendOutcomeOf(timeout)).toBe('unknown')
		const rejected = await sendViaNative(base({ sendPrepare: prep, sendArmored: async () => ({ sendId: SID, sent: false, entryAnswer: { kind: 'rejected' } } as never) }))
		expect(rejected).toMatchObject({ ok: false, code: 'native_rejected' }); expect(nativeSendOutcomeOf(rejected)).toBe('not_sent')
	})

	it('a successful send carries no outcome', async () => {
		const r = await sendViaNative(base({
			sendPrepare: async () => ({ sendId: SID, armor: ARMOR, armorDigest: DIGEST }),
			sendArmored: async () => ({ sendId: SID, sent: true, entryAnswer: { kind: 'empty_200' } } as never),
		}))
		expect(r.ok).toBe(true)
		expect(nativeSendOutcomeOf(r)).toBeUndefined()
	})
})
