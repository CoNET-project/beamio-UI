/**
 * Browser busy probe shared by every mounted chat thread.
 *
 * registerBrowserVoiceCallProbe keeps a single global slot. Each mounted thread registers
 * its own state here; the slot holds one aggregate that reports live if any thread is in a
 * call. A thread mounting or unmounting therefore never overwrites or clears another
 * thread's call state. The slot is cleared only when the last thread unmounts.
 */
import { useEffect, useRef } from 'react'
import { registerBrowserVoiceCallProbe } from '@/utils/voiceCallSession'

type ProbeState = { live: boolean; callId?: string; sessionId?: string }
type ThreadProbe = () => ProbeState

const threads = new Map<object, ThreadProbe>()

function aggregateProbe(): ProbeState {
	for (const probe of threads.values()) {
		const state = probe()
		if (state.live) return state
	}
	return { live: false }
}

export function useBrowserVoiceCallProbe(getState: ThreadProbe): void {
	const latest = useRef(getState)
	latest.current = getState
	useEffect(() => {
		const key = {}
		threads.set(key, () => latest.current())
		registerBrowserVoiceCallProbe(aggregateProbe)
		return () => {
			threads.delete(key)
			if (threads.size === 0) registerBrowserVoiceCallProbe(null)
		}
	}, [])
}
