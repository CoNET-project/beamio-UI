/** @jest-environment node */
/**
 * After passcode retirement: afterUiUnlock never sends passcodeStatus / passcodeUnlock.
 * Incoming-call answer confirmation still uses confirmV4AnswerUnlock → nativeIdentityCheck
 * (not one of the six deleted commands; called from App.tsx, not afterUiUnlock).
 */
import { NativeVoiceV4Bridge } from '../nativeVoiceV4Bridge'
import { afterUiUnlock, confirmV4AnswerUnlock } from './uiUnlockNative'
import type { V4Offer } from '../voiceV4Schema'

const offer: V4Offer = require('../../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json').offer
const generation = 'd'.repeat(32)
const call = { callId: offer.callId, sessionId: offer.sessionId, eoa: offer.to, generation }
const request = { ...call, remainingMs: 10000, phase: 'input' }
const probe = async () => ({ answered: true, capabilities: ['wallet.passcode.v1'] })
const resume = () => jest.fn(async () => ({ ok: true, generation, result: { phase: 'answer_authorized' } }))

function waitingBridge() {
	const bridge = new NativeVoiceV4Bridge()
	bridge.noteReady({ eoa: call.eoa, ready: true }, call.eoa)
	bridge.noteUnlock(request)
	expect(bridge.bindPendingUnlock(offer, call.eoa)).toBe(true)
	return bridge
}

describe('afterUiUnlock with waiting V4 answer (after passcode retirement)', () => {
	it('with v3 cipher: only syncCipher; never passcodeStatus / passcodeUnlock; continue', async () => {
		const bridge = waitingBridge()
		const sent: Record<string, unknown>[] = []
		const syncCipher = jest.fn(async () => {})
		const send = jest.fn(async (cmd: Record<string, unknown>) => {
			sent.push(cmd)
			return { type: 'ack', ok: true, reqId: cmd.reqId }
		})
		expect(await afterUiUnlock({ shell: true, eoa: call.eoa, passcode: '123456' }, {
			probe, send, voice: bridge, readCipher: async () => ({ eoa: call.eoa, v: 3, ct: 'x' }), syncCipher,
		})).toBe('continue')
		expect(syncCipher).toHaveBeenCalledTimes(1)
		expect(sent).toEqual([])
		expect(send).not.toHaveBeenCalled()
	})

	it('without cipher: continue and send nothing (no hold on missing passcode unlock)', async () => {
		const bridge = waitingBridge()
		const sent: Record<string, unknown>[] = []
		const send = jest.fn(async (cmd: Record<string, unknown>) => {
			sent.push(cmd)
			return null
		})
		expect(await afterUiUnlock({ shell: true, eoa: call.eoa, passcode: '123456' }, {
			probe, send, voice: bridge, readCipher: async () => null,
		})).toBe('continue')
		expect(sent).toEqual([])
	})
})

it('confirmV4AnswerUnlock: binds nativeIdentityCheck and rejects an ACK after the call changes generation', async () => {
	const bridge = waitingBridge()
	bridge.noteUiReady(call.eoa)
	const command = resume()
	expect(await bridge.resumeAnswer(call.eoa, command)).toBe(false)
	const replacement = 'e'.repeat(32)
	const send = jest.fn(async (cmd: Record<string, unknown>) => {
		expect(cmd).toMatchObject({ ...call, type: 'nativeIdentityCheck' })
		expect(cmd).not.toHaveProperty('passcode')
		bridge.noteUnlock({ ...request, generation: replacement })
		bridge.bindPendingUnlock(offer, call.eoa)
		return { type: 'ack', reqId: cmd.reqId, generation, ok: true, result: { match: true, eoa: call.eoa } }
	})
	expect(await confirmV4AnswerUnlock(call.eoa, bridge, send)).toBe(false)
	expect(await bridge.resumeAnswer(call.eoa, command)).toBe(false)
	expect(await confirmV4AnswerUnlock(call.eoa, bridge, async cmd => ({
		type: 'ack', reqId: cmd.reqId, generation: replacement, ok: true, result: { match: true, eoa: call.eoa },
	}))).toBe(true)
	expect(await bridge.resumeAnswer(call.eoa, async id => {
		expect(id).toEqual({ ...call, generation: replacement })
		return { ok: true, generation: replacement, result: { phase: 'answer_authorized' } }
	})).toBe(true)
})

it.each(['lock', 'terminal', 'expired', 'account switch'] as const)('confirmV4AnswerUnlock revokes an in-flight unlock on %s', async reason => {
	const bridge = waitingBridge()
	bridge.noteUiReady(call.eoa)
	const send = async (cmd: Record<string, unknown>) => {
		switch (reason) {
			case 'lock': bridge.noteUiLocked(); break
			case 'terminal': bridge.noteTerminal({ ...call, cause: 'local_hangup' }); break
			case 'account switch': bridge.noteReady({ eoa: offer.from, ready: true }, offer.from); break
			case 'expired': bridge.noteUnlock({ ...request, remainingMs: 1 }, Date.now() - 1); break
		}
		return { type: 'ack', reqId: cmd.reqId, generation, ok: true, result: { match: true, eoa: call.eoa } }
	}
	expect(await confirmV4AnswerUnlock(call.eoa, bridge, send)).toBe(false)
	const command = resume()
	expect(await bridge.resumeAnswer(call.eoa, command)).toBe(false)
	expect(command).not.toHaveBeenCalled()
})
