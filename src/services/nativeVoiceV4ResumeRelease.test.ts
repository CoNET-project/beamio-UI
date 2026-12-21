/** @jest-environment node */
import { readFileSync } from 'fs'
import { join } from 'path'
import { NativeVoiceV4Bridge } from './nativeVoiceV4Bridge'
import type { V4Offer } from './voiceV4Schema'

type ResumeAck = { ok: boolean; generation?: string; result?: { phase?: string }; error?: string }

// The repo-tracked lifecycle vector (the same bridge vector the other bridge tests read through the authority loader).
const vector = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'voice-v4', 'vectors', 'lifecycle', 'native-bridge-r4.json'), 'utf8'))
const offer = vector.outgoing.payload.offer as V4Offer
const generation = vector.generation as string
const callee = offer.to
const authorized: ResumeAck = { ok: true, generation, result: { phase: 'answer_authorized' } }

const readyCallee = (bridge: NativeVoiceV4Bridge) => {
	bridge.noteReady({ ...vector.nativeReady.payload, eoa: callee }, callee)
	bridge.bind(offer, callee, generation)
}
const unlockedCallee = async (bridge: NativeVoiceV4Bridge) => {
	bridge.noteUnlock({ ...vector.unlock.payload, remainingMs: 10000 }, Date.now())
	bridge.noteUiReady(callee)
	expect(bridge.bindPendingUnlock(offer, callee)).toBe(true)
	const context = bridge.answerUnlockContext(callee)!
	expect(await bridge.requestAnswerUnlock(context, { type: 'nativeIdentityCheck', reqId: 1, eoa: callee },
		async () => ({ type: 'ack', reqId: 1, generation, ok: true, result: { match: true, eoa: callee } }))).toBe('unlocked')
}

describe('resume send after a failed resume (H32 resumeSent)', () => {
	it('a non-timeout failure frees the send: the next event resumes once and succeeds', async () => {
		const bridge = new NativeVoiceV4Bridge()
		readyCallee(bridge)
		await unlockedCallee(bridge)
		const command = jest.fn((): Promise<ResumeAck> => Promise.resolve(authorized))
		command.mockImplementationOnce((): Promise<ResumeAck> => Promise.resolve({ ok: false, generation, error: 'not_ready' }))
		expect(await bridge.resumeAnswer(callee, command)).toBe(false)
		expect(await bridge.resumeAnswer(callee, command)).toBe(true)
		expect(command).toHaveBeenCalledTimes(2)
		expect(await bridge.resumeAnswer(callee, command)).toBe(true)
		expect(command).toHaveBeenCalledTimes(2)
	})

	it('a thrown resume frees the send too, and the next event can resume', async () => {
		const bridge = new NativeVoiceV4Bridge()
		readyCallee(bridge)
		await unlockedCallee(bridge)
		const command = jest.fn((): Promise<ResumeAck> => Promise.resolve(authorized))
		command.mockImplementationOnce((): Promise<ResumeAck> => Promise.reject(new Error('bridge down')))
		expect(await bridge.resumeAnswer(callee, command)).toBe(false)
		expect(await bridge.resumeAnswer(callee, command)).toBe(true)
		expect(command).toHaveBeenCalledTimes(2)
	})

	it('a resume in flight blocks a second send; once it fails the send is free again', async () => {
		const bridge = new NativeVoiceV4Bridge()
		readyCallee(bridge)
		await unlockedCallee(bridge)
		let release: (ack: ResumeAck) => void = () => undefined
		const command = jest.fn((): Promise<ResumeAck> => Promise.resolve(authorized))
		command.mockImplementationOnce(() => new Promise<ResumeAck>(resolve => { release = resolve }))
		const first = bridge.resumeAnswer(callee, command)
		expect(await bridge.resumeAnswer(callee, command)).toBe(false)
		expect(command).toHaveBeenCalledTimes(1)
		release({ ok: false, generation, error: 'not_ready' })
		expect(await first).toBe(false)
		expect(await bridge.resumeAnswer(callee, command)).toBe(true)
		expect(command).toHaveBeenCalledTimes(2)
	})
})
