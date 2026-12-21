/**
 * The single global busy slot must stay with the live call while another thread mounts
 * and unmounts. Real voiceCallSession (registerBrowserVoiceCallProbe, browserVoiceCallBusyFor)
 * and the real hook; synthetic call ids only.
 */
import React from 'react'
import { render } from '@testing-library/react'
import { browserVoiceCallBusyFor, registerBrowserVoiceCallProbe } from '@/utils/voiceCallSession'
import { useBrowserVoiceCallProbe } from './browserVoiceCallProbeOwner'

// voiceCallSession pulls in the worker client (import.meta) and the native log; stub them as the existing probe test does.
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('@/workers/beamioTag/client', () => ({ BeamioTagWorkerClient: class {} }))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))

const CALL_A = { callId: 'call-A', sessionId: 'sess-A' }
const OTHER_CALL = { callId: 'call-other', sessionId: 'sess-other' }

function Thread({ name, live }: { name: string; live: boolean }) {
	useBrowserVoiceCallProbe(() => ({
		live,
		callId: live ? CALL_A.callId : undefined,
		sessionId: live ? CALL_A.sessionId : undefined,
	}))
	return <div data-thread={name} />
}

afterEach(() => registerBrowserVoiceCallProbe(null))

describe('shared browser busy probe', () => {
	it('A in a call stays busy after thread B mounts and unmounts', () => {
		const view = render(<Thread name="A" live />)
		expect(browserVoiceCallBusyFor(OTHER_CALL)).toBe(true)
		// B mounts while A is in a call, then unmounts.
		view.rerender(
			<>
				<Thread name="A" live />
				<Thread name="B" live={false} />
			</>,
		)
		expect(browserVoiceCallBusyFor(OTHER_CALL)).toBe(true)
		view.rerender(<Thread name="A" live />)
		expect(browserVoiceCallBusyFor(OTHER_CALL)).toBe(true)
		// A's own call is never reported busy for itself.
		expect(browserVoiceCallBusyFor(CALL_A)).toBe(false)
	})

	it('after the call ends the probe is back to normal: idle, then a new thread can be busy and clears on unmount', () => {
		const view = render(
			<>
				<Thread name="A" live />
			</>,
		)
		// A's call ends; A stays mounted and reports idle.
		view.rerender(<Thread name="A" live={false} />)
		expect(browserVoiceCallBusyFor(OTHER_CALL)).toBe(false)
		// A new call on B is reported normally.
		view.rerender(
			<>
				<Thread name="A" live={false} />
				<Thread name="B" live />
			</>,
		)
		expect(browserVoiceCallBusyFor(OTHER_CALL)).toBe(true)
		view.rerender(<Thread name="A" live={false} />)
		expect(browserVoiceCallBusyFor(OTHER_CALL)).toBe(false)
		// Last thread unmounts: slot released.
		view.unmount()
		expect(browserVoiceCallBusyFor(OTHER_CALL)).toBe(false)
	})
})
