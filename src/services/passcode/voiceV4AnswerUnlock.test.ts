/** @jest-environment node */
import { NativeVoiceV4Bridge } from '../nativeVoiceV4Bridge'
import { requestNativeAck } from '../nativeChatRouteRegister'
import { installBeamioChatReceiver } from '@/utils/androidChatChannel'
import { installBeamioShellReceiver } from '@/utils/beamioShellChannel'
import { requestNativeV4Command } from '../nativeVoiceV4Handoff'
import { PASSCODE_CAPABILITY } from './passcodeCommands'
import { afterUiUnlock, confirmV4AnswerUnlock } from './uiUnlockNative'
import type { V4Offer } from '../voiceV4Schema'

const offer: V4Offer = require('../../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json').offer
const generation = 'd'.repeat(32)
const call = {callId: offer.callId, sessionId: offer.sessionId, eoa: offer.to, generation}
const request = {...call, remainingMs: 10000, phase: 'input'}
const probe = async () => ({answered: true, capabilities: [PASSCODE_CAPABILITY]})
const resume = () => jest.fn(async () => ({ok: true, generation, result: {phase: 'answer_authorized'}}))

function waitingBridge() {
	const bridge = new NativeVoiceV4Bridge()
	bridge.noteReady({eoa: call.eoa, ready: true}, call.eoa)
	bridge.noteUnlock(request)
	expect(bridge.bindPendingUnlock(offer, call.eoa)).toBe(true)
	return bridge
}

describe.each(['passcodeUnlock','nativeIdentityCheck'] as const)('%s', type => {
	const result = {eoa: call.eoa, ...(type === 'passcodeUnlock' ? {unlocked: true} : {match: true})}
	const status = {type: 'ack', ok: true, result: {nativeLocked: type === 'passcodeUnlock'}}

	it('binds the command to the waiting call and waits for its own successful ACK before resuming', async () => {
		const bridge = waitingBridge()
		const command = resume()
		const syncCipher = jest.fn(async () => {})
		const send = jest.fn(async (cmd: Record<string, unknown>) => {
			if (cmd.type === 'passcodeStatus') return status
			expect(cmd).toMatchObject({...call, type, reqId: expect.any(Number)})
			expect(await bridge.resumeAnswer(call.eoa, command)).toBe(false)
			// A repeat host event for the same waiting call preserves the original binding.
			bridge.noteUnlock(request)
			return {type: 'ack', ok: true, reqId: cmd.reqId, generation, result}
		})
		expect(await afterUiUnlock({shell: true, eoa: call.eoa, passcode: '123456'}, {
			probe, send, voice: bridge, readCipher: async () => ({eoa: call.eoa}), syncCipher,
		})).toBe('continue')
		expect(syncCipher).toHaveBeenCalledTimes(1)
		bridge.noteUiReady(call.eoa)
		expect(await bridge.resumeAnswer(call.eoa, command)).toBe(true)
		expect(await bridge.resumeAnswer(call.eoa, command)).toBe(true)
		expect(command).toHaveBeenCalledTimes(1)
		expect(command).toHaveBeenCalledWith(call)
	})

	it.each([
		['missing generation', {generation: undefined}],
		['wrong generation', {generation: 'e'.repeat(32)}],
		['wrong request', {reqId: 1}],
		['wrong account', {result: {...result, eoa: offer.from}}],
		['missing result', {result: {}}],
		['refusal', {ok: false}],
	])('does not resume on %s', async (_case, patch) => {
		const bridge = waitingBridge()
		const send = async (cmd: Record<string, unknown>) => cmd.type === 'passcodeStatus' ? status
			: {type: 'ack', ok: true, reqId: cmd.reqId, generation, result, ...patch}
		expect(await afterUiUnlock({shell: true, eoa: call.eoa, passcode: '123456'}, {probe, send, voice: bridge})).toBe('hold')
		bridge.noteUiReady(call.eoa)
		expect(await bridge.resumeAnswer(call.eoa, resume())).toBe(false)
	})
})

it('confirms an already open UI with a bound identity request and rejects an ACK after the call changes generation', async () => {
	const bridge = waitingBridge()
	bridge.noteUiReady(call.eoa)
	const command = resume()
	expect(await bridge.resumeAnswer(call.eoa, command)).toBe(false)
	const replacement = 'e'.repeat(32)
	const send = jest.fn(async (cmd: Record<string, unknown>) => {
		expect(cmd).toMatchObject({...call, type: 'nativeIdentityCheck'})
		expect(cmd).not.toHaveProperty('passcode')
		bridge.noteUnlock({...request, generation: replacement})
		bridge.bindPendingUnlock(offer, call.eoa)
		return {type: 'ack', reqId: cmd.reqId, generation, ok: true, result: {match: true, eoa: call.eoa}}
	})
	expect(await confirmV4AnswerUnlock(call.eoa, bridge, send)).toBe(false)
	expect(await bridge.resumeAnswer(call.eoa, command)).toBe(false)
	expect(await confirmV4AnswerUnlock(call.eoa, bridge, async cmd => ({
		type: 'ack', reqId: cmd.reqId, generation: replacement, ok: true, result: {match: true, eoa: call.eoa},
	}))).toBe(true)
	expect(await bridge.resumeAnswer(call.eoa, async id => {
		expect(id).toEqual({...call, generation: replacement})
		return {ok: true, generation: replacement, result: {phase: 'answer_authorized'}}
	})).toBe(true)
})

it.each(['lock', 'terminal', 'expired', 'account switch'] as const)('revokes an in-flight unlock on %s', async reason => {
	const bridge = waitingBridge()
	bridge.noteUiReady(call.eoa)
	const send = async (cmd: Record<string, unknown>) => {
		switch (reason) {
			case 'lock': bridge.noteUiLocked(); break
			case 'terminal': bridge.noteTerminal({...call, cause: 'local_hangup'}); break
			case 'account switch': bridge.noteReady({eoa: offer.from, ready: true}, offer.from); break
			case 'expired': bridge.noteUnlock({...request, remainingMs: 1}, Date.now() - 1); break
		}
		return {type: 'ack', reqId: cmd.reqId, generation, ok: true, result: {match: true, eoa: call.eoa}}
	}
	expect(await confirmV4AnswerUnlock(call.eoa, bridge, send)).toBe(false)
	const command = resume()
	expect(await bridge.resumeAnswer(call.eoa, command)).toBe(false)
	expect(command).not.toHaveBeenCalled()
})

describe.each(['ios', 'android'] as const)('%s injected bridges', platform => {
	it.each(['passcodeUnlock', 'nativeIdentityCheck'] as const)('sends %s before resume and ignores an older ACK with the same reqId', async type => {
		const bridge = waitingBridge()
		const target = new EventTarget()
		const injected = Object.assign(target, {top: target, self: target}) as EventTarget & Record<string, unknown>
		Object.assign(globalThis, {window: injected})
		const calls: string[] = []
		class TestCustomEvent extends Event {
			constructor(name: string, options: {detail: unknown}) {
				super(name)
				this.detail = options.detail
			}
			readonly detail: unknown
		}
		const originalCustomEvent = globalThis.CustomEvent
		Object.assign(globalThis, {CustomEvent: TestCustomEvent})
		const sendEvent = (name: string, detail: object) => target.dispatchEvent(new TestCustomEvent(name, {detail}))
		const sentChat = (cmd: Record<string, unknown>, reply: (event: object) => void) => {
			calls.push(String(cmd.type))
			if (cmd.type === 'passcodeStatus') {
				reply({type: 'ack', reqId: cmd.reqId, ok: true, result: {nativeLocked: type === 'passcodeUnlock'}})
				return
			}
			expect(cmd).toMatchObject({...call, type})
			if (type === 'nativeIdentityCheck') expect(cmd).not.toHaveProperty('passcode')
			const ack = {type: 'ack', reqId: cmd.reqId, ok: true, generation, result: {
				eoa: call.eoa, ...(type === 'passcodeUnlock' ? {unlocked: true} : {match: true}),
			}}
			reply({...ack, generation: 'e'.repeat(32)})
			reply(ack)
		}
		const resumeAck = (cmd: Record<string, unknown>) => {
			calls.push(String(cmd.action))
			return {type: 'ack', reqId: cmd.reqId, ok: true, generation, result: {phase: 'answer_authorized'}}
		}
		if (platform === 'ios') {
			injected.CashTreesIOS = {
				chatModuleCommand: ({command}: {command: Record<string, unknown>}) => sentChat(command,
					event => sendEvent('cashtreesios', {action: 'chatModuleEvent', event})),
				voiceV4ResumeAnswer: (cmd: Record<string, unknown>) => sendEvent('cashtreesios', resumeAck(cmd)),
			}
		} else {
			const chat = {onmessage: null as ((ev: unknown) => void) | null, postMessage: (raw: string) => sentChat(JSON.parse(raw),
				event => chat.onmessage?.({data: JSON.stringify({action: 'chatModuleEvent', event})}))}
			const shell = {onmessage: null as ((ev: unknown) => void) | null, postMessage: (raw: string) =>
				shell.onmessage?.({data: JSON.stringify(resumeAck(JSON.parse(raw)))})}
			injected.BeamioChat = chat
			injected.BeamioShell = shell
		}
		const removeChat = installBeamioChatReceiver()
		const removeShell = installBeamioShellReceiver()
		try {
			const send = async (cmd: Record<string, unknown>) => {
				const answer = await requestNativeAck(cmd, 100, cmd.reqId as number)
				return answer.kind === 'payload' ? answer.payload : null
			}
			expect(await afterUiUnlock({shell: true, eoa: call.eoa, passcode: '123456'}, {probe, send, voice: bridge})).toBe('continue')
			bridge.noteUiReady(call.eoa)
			expect(await bridge.resumeAnswer(call.eoa, id => requestNativeV4Command('voiceV4ResumeAnswer', id))).toBe(true)
			expect(calls).toEqual(['passcodeStatus', type, 'voiceV4ResumeAnswer'])
		} finally {
			removeChat?.()
			removeShell?.()
			delete (globalThis as {window?: unknown}).window
			Object.assign(globalThis, {CustomEvent: originalCustomEvent})
		}
	})
})
