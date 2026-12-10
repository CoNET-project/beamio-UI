import { checkIncomingVoiceOffer } from './incomingVoiceOfferGate'
import type { TrustedRoute } from '@/utils/recipientPublicKey'

const passing: Extract<TrustedRoute, { ok: true }> = {
	ok: true,
	publicArmored: 'public',
	 routersArmoreds: 'route',
	fingerprint: 'fingerprint',
	refreshed: {
		ok: true,
		changed: false,
		publicArmored: 'public',
		routersArmoreds: 'route',
		fingerprint: 'fingerprint',
		fingerprintChanged: false,
		encryptionFingerprint: 'encryption',
	},
}

describe('incoming Voice V4 offer gate', () => {
	it('honors busy before resolving a caller key or checking relays', async () => {
		const resolveKey = jest.fn(async () => passing)
		const checkRelays = jest.fn(async () => true)
		await expect(checkIncomingVoiceOffer({
			busyAtAdmission: true,
			isSettled: () => false,
			isBusyNow: () => true,
			resolveKey,
			checkRelays,
		})).resolves.toEqual({ kind: 'busy' })
		expect(resolveKey).not.toHaveBeenCalled()
		expect(checkRelays).not.toHaveBeenCalled()
	})

	it('does not run a relay check for a mismatched or unconfirmed caller key', async () => {
		const checkRelays = jest.fn(async () => true)
		const mismatch: TrustedRoute = { ok: false, code: 'fingerprint_changed' }
		await expect(checkIncomingVoiceOffer({
			busyAtAdmission: false, isSettled: () => false, isBusyNow: () => false,
			resolveKey: async () => mismatch, checkRelays,
		})).resolves.toEqual({ kind: 'key_mismatch' })
		const unconfirmed: TrustedRoute = { ok: false, code: 'route_unconfirmed' }
		await expect(checkIncomingVoiceOffer({
			busyAtAdmission: false, isSettled: () => false, isBusyNow: () => false,
			resolveKey: async () => unconfirmed, checkRelays,
		})).resolves.toEqual({ kind: 'unconfirmed' })
		expect(checkRelays).not.toHaveBeenCalled()
	})

	it('rechecks busy after resolving the caller key and skips relay lookup', async () => {
		let busy = false
		const checkRelays = jest.fn(async () => true)
		const pending = checkIncomingVoiceOffer({
			busyAtAdmission: false,
			isSettled: () => false,
			isBusyNow: () => busy,
			resolveKey: async () => { busy = true; return passing },
			checkRelays,
		})
		await expect(pending).resolves.toEqual({ kind: 'busy', trust: passing })
		expect(checkRelays).not.toHaveBeenCalled()
	})

	it('rechecks cancellation and busy state after the async relay check', async () => {
		let settled = false
		let busy = false
		let releaseRelay!: (value: boolean) => void
		const relayWait = new Promise<boolean>(resolve => { releaseRelay = resolve })
		const pending = checkIncomingVoiceOffer({
			busyAtAdmission: false,
			isSettled: () => settled,
			isBusyNow: () => busy,
			resolveKey: async () => passing,
			checkRelays: () => relayWait,
		})
		settled = true
		busy = true
		releaseRelay(true)
		await expect(pending).resolves.toEqual({ kind: 'settled' })
	})

	it('returns busy if another call starts while relay verification is pending', async () => {
		let busy = false
		let releaseRelay!: (value: boolean) => void
		const relayWait = new Promise<boolean>(resolve => { releaseRelay = resolve })
		const pending = checkIncomingVoiceOffer({
			busyAtAdmission: false,
			isSettled: () => false,
			isBusyNow: () => busy,
			resolveKey: async () => passing,
			checkRelays: () => relayWait,
		})
		busy = true
		releaseRelay(true)
		await expect(pending).resolves.toEqual({ kind: 'busy', trust: passing })
	})

	it('returns the checked trust material for ring or declined handling without recording it itself', async () => {
		await expect(checkIncomingVoiceOffer({
			busyAtAdmission: false, isSettled: () => false, isBusyNow: () => false,
			resolveKey: async () => passing, checkRelays: async () => true,
		})).resolves.toEqual({ kind: 'ring', trust: passing })
		await expect(checkIncomingVoiceOffer({
			busyAtAdmission: false, isSettled: () => false, isBusyNow: () => false,
			resolveKey: async () => passing, checkRelays: async () => false,
		})).resolves.toEqual({ kind: 'relay_failed', trust: passing })
	})
})
