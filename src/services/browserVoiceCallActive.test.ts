/** @jest-environment node */
/**
 * J1025 一（页面侧）：浏览器路径的 voiceV4Active 记录。只记录已绑定身份、且代次相符的 active 事件；
 * 通话结束或收到终止即清除。建通失败仍按原终止原因结束本通（不变）。
 */
jest.mock('@/utils/minimizedVoiceCallWindow', () => ({ publishMinimizedVoiceCallWindow: () => {} }))

import {
	acceptBrowserVoiceActive,
	acceptBrowserVoiceTerminal,
	attachBrowserVoiceController,
	beginBrowserVoiceCall,
	bindBrowserVoiceCall,
	finishBrowserVoiceCall,
	isBrowserVoiceCallActive,
	subscribeBrowserVoiceCall,
} from './browserVoiceCallLifecycle'

const EOA = '0x' + 'a'.repeat(40)
const CALL = 'c'.repeat(32)
const SESSION = 's'.repeat(32)
const GEN = 'g'.repeat(32)

let open: ReturnType<typeof beginBrowserVoiceCall> = null

function begin(media = { stop: jest.fn(), close: jest.fn() }) {
	open = beginBrowserVoiceCall(EOA, media)
	return { lease: open!, media }
}

function boundCall() {
	const { lease, media } = begin()
	expect(bindBrowserVoiceCall(lease, { eoa: EOA, callId: CALL, sessionId: SESSION, generation: GEN })).toBe(true)
	return { lease, media }
}

afterEach(() => {
	// Retire the call a case left open, so the next case starts with no current call.
	if (open) finishBrowserVoiceCall(open, { cause: 'local_hangup', notifyPeer: false })
	open = null
})

describe('J1025 一: the page records voiceV4Active for its bound call only', () => {
	test('an active event for the bound call marks that call active, and only that call', () => {
		boundCall()
		expect(acceptBrowserVoiceActive({ eoa: EOA, callId: CALL, sessionId: SESSION, generation: GEN })).toBe(true)
		expect(isBrowserVoiceCallActive(CALL, SESSION)).toBe(true)
		expect(isBrowserVoiceCallActive(CALL, 'x'.repeat(32))).toBe(false)
		expect(isBrowserVoiceCallActive('x'.repeat(32), SESSION)).toBe(false)
	})

	test('an active event whose generation does not match the bound call is not recorded', () => {
		boundCall()
		expect(acceptBrowserVoiceActive({ eoa: EOA, callId: CALL, sessionId: SESSION, generation: 'h'.repeat(32) })).toBe(false)
		expect(isBrowserVoiceCallActive(CALL, SESSION)).toBe(false)
	})

	test('an active event for a call with no bound identity is not recorded', () => {
		begin()
		expect(acceptBrowserVoiceActive({ eoa: EOA, callId: CALL, sessionId: SESSION, generation: GEN })).toBe(false)
		expect(isBrowserVoiceCallActive(CALL, SESSION)).toBe(false)
	})

	test('ending the call clears its active mark', () => {
		const { lease } = boundCall()
		acceptBrowserVoiceActive({ eoa: EOA, callId: CALL, sessionId: SESSION, generation: GEN })
		expect(finishBrowserVoiceCall(lease, { cause: 'local_hangup', notifyPeer: false })).toBe(true)
		expect(isBrowserVoiceCallActive(CALL, SESSION)).toBe(false)
	})

	test('a terminal for the call clears its active mark', () => {
		const { lease } = boundCall()
		attachBrowserVoiceController(lease, { end: async () => {} })
		acceptBrowserVoiceActive({ eoa: EOA, callId: CALL, sessionId: SESSION, generation: GEN })
		expect(acceptBrowserVoiceTerminal({ eoa: EOA, callId: CALL, sessionId: SESSION, generation: GEN, cause: 'connection_lost' })).toBe(true)
		expect(isBrowserVoiceCallActive(CALL, SESSION)).toBe(false)
	})

	test('a setup failure before active still ends the bound call with its own cause (unchanged)', () => {
		const { media } = boundCall()
		expect(acceptBrowserVoiceTerminal({ eoa: EOA, callId: CALL, sessionId: SESSION, generation: GEN, cause: 'voice_accept_or_relay_failed' })).toBe(true)
		expect(media.close).toHaveBeenCalledWith(expect.objectContaining({ cause: 'voice_accept_or_relay_failed', notifyPeer: false }))
	})

	test('first valid active notifies subscribers once; duplicate active does not notify again', () => {
		boundCall()
		const listener = jest.fn()
		const unsubscribe = subscribeBrowserVoiceCall(listener)
		try {
			expect(acceptBrowserVoiceActive({ eoa: EOA, callId: CALL, sessionId: SESSION, generation: GEN })).toBe(true)
			expect(listener).toHaveBeenCalledTimes(1)
			expect(acceptBrowserVoiceActive({ eoa: EOA, callId: CALL, sessionId: SESSION, generation: GEN })).toBe(true)
			expect(listener).toHaveBeenCalledTimes(1)
		} finally {
			unsubscribe()
		}
	})
})
