/** @jest-environment node */
/**
 * After passcode retirement: afterUiUnlock never sends passcodeStatus / passcodeUnlock.
 * Incoming-call answer confirmation still uses confirmV4AnswerUnlock → nativeIdentityCheck
 * (not one of the six deleted commands; called from App.tsx, not afterUiUnlock).
 */
import { NativeVoiceV4Bridge } from '../nativeVoiceV4Bridge'
import { afterUiUnlock, confirmV4AnswerUnlock } from './uiUnlockNative'
import { requestNativeAck } from '../nativeChatRouteRegister'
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

it('repeated bind and resume attempts for the same call generation send only one resume command', async () => {
	const bridge = waitingBridge()
	bridge.noteUiReady(call.eoa)
	const command = resume()
	expect(await bridge.resumeAnswer(call.eoa, command)).toBe(false)
	expect(await confirmV4AnswerUnlock(call.eoa, bridge, async cmd => ({
		type: 'ack', reqId: cmd.reqId, generation, ok: true, result: { match: true, eoa: call.eoa },
	}))).toBe(true)
	expect(await bridge.resumeAnswer(call.eoa, command)).toBe(true)
	expect(await bridge.resumeAnswer(call.eoa, command)).toBe(true)
	expect(command).toHaveBeenCalledTimes(1)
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

// U-04 (J1324): the bridge accepts an answer only when the ACK is the one for this request, this generation and this account.
it.each([
	['no generation', (cmd: Record<string, unknown>) => ({ type: 'ack', reqId: cmd.reqId, ok: true, result: { match: true, eoa: call.eoa } })],
	['a wrong generation', (cmd: Record<string, unknown>) => ({ type: 'ack', reqId: cmd.reqId, generation: 'e'.repeat(32), ok: true, result: { match: true, eoa: call.eoa } })],
	['a foreign reqId', (cmd: Record<string, unknown>) => ({ type: 'ack', reqId: Number(cmd.reqId) + 1, generation, ok: true, result: { match: true, eoa: call.eoa } })],
	['a result for another account', (cmd: Record<string, unknown>) => ({ type: 'ack', reqId: cmd.reqId, generation, ok: true, result: { match: true, eoa: '0x' + '1'.repeat(40) } })],
	['no result', (cmd: Record<string, unknown>) => ({ type: 'ack', reqId: cmd.reqId, generation, ok: true })],
	['ok false', (cmd: Record<string, unknown>) => ({ type: 'ack', reqId: cmd.reqId, generation, ok: false, result: { match: true, eoa: call.eoa } })],
	['match false', (cmd: Record<string, unknown>) => ({ type: 'ack', reqId: cmd.reqId, generation, ok: true, result: { match: false, eoa: call.eoa } })],
	['error locked', (cmd: Record<string, unknown>) => ({ type: 'ack', reqId: cmd.reqId, generation, ok: false, error: 'locked' })],
])('confirmV4AnswerUnlock: an ACK with %s does not unlock the answer', async (_label, ackOf) => {
	const bridge = waitingBridge()
	bridge.noteUiReady(call.eoa)
	const command = resume()
	const send = jest.fn(async (cmd: Record<string, unknown>) => ackOf(cmd))
	expect(await confirmV4AnswerUnlock(call.eoa, bridge, send)).toBe(false)
	expect(send).toHaveBeenCalledTimes(1)
	expect(await bridge.resumeAnswer(call.eoa, command)).toBe(false)
	expect(command).not.toHaveBeenCalled()
})

// U-04 (J1324): the real transport. A stale-generation ACK and a foreign-reqId ACK are ignored; the matching ACK confirms the unlock.
describe.each(['ios', 'android'] as const)('the answer ACK over the %s transport', channel => {
	const g = globalThis as unknown as { window?: unknown }
	let target: EventTarget & Record<string, unknown>
	beforeEach(() => {
		target = new EventTarget() as EventTarget & Record<string, unknown>
		g.window = target
	})
	afterEach(() => {
		delete g.window
	})
	it('a stale-generation ACK and a foreign reqId are ignored; the matching ACK confirms the unlock once', async () => {
		const eventName = channel === 'ios' ? 'cashtreesios' : 'cashtreesandroid'
		const reply = (event: Record<string, unknown>) => {
			const ev = new Event(eventName)
			Object.assign(ev, { detail: { action: 'chatModuleEvent', event } })
			target.dispatchEvent(ev)
		}
		const answer = (cmd: Record<string, unknown>) => {
			const ack = { type: 'ack', reqId: cmd.reqId, generation, ok: true, result: { match: true, eoa: call.eoa } }
			reply({ ...ack, generation: 'e'.repeat(32) })
			reply({ ...ack, reqId: Number(cmd.reqId) + 1 })
			reply(ack)
		}
		if (channel === 'ios') {
			target.CashTreesIOS = { chatModuleCommand: (p: { command: Record<string, unknown> }) => answer(p.command) }
		} else {
			target.CashTreesAndroid = { chatModuleCommand: (json: string) => answer(JSON.parse(json)) }
		}
		const bridge = waitingBridge()
		bridge.noteUiReady(call.eoa)
		const command = resume()
		const send = async (cmd: Record<string, unknown>) => {
			const r = await requestNativeAck(cmd, 8_000, cmd.reqId as number)
			return r.kind === 'payload' ? r.payload : null
		}
		expect(await confirmV4AnswerUnlock(call.eoa, bridge, send)).toBe(true)
		expect(await bridge.resumeAnswer(call.eoa, command)).toBe(true)
		expect(command).toHaveBeenCalledTimes(1)
	})
})
