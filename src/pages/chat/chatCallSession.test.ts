/**
 * @jest-environment node
 *
 * The live call's owner and the browsed thread are separate states.
 * Synthetic addresses only. Covers the switch, restore, recipient, hang-up and account cases at the decision level;
 * the React wiring in index.tsx and chat.tsx is checked by the static assertions at the end.
 */
import * as fs from 'fs'
import * as path from 'path'
import {
	callOwnedElsewhere,
	isThreadShown,
	markThreadRead,
	mountedThreadAddresses,
	nextCallOwner,
	receivesAutoActions,
	threadAfterReveal,
	visibleThread,
} from './chatCallSession'

const A = '0x' + 'a'.repeat(40)
const B = '0x' + 'b'.repeat(40)
const C = '0x' + 'c'.repeat(40)

describe('call owner vs browsed thread', () => {
	it('a: A→B→C switch keeps one call on A and shows the tapped peer each time', () => {
		let owner = nextCallOwner(null, A, true)
		expect(owner).toBe(A)
		// B mounts and reports idle: it does not take or release the call.
		owner = nextCallOwner(owner, B, false)
		expect(owner).toBe(A)
		expect(mountedThreadAddresses(owner, B)).toEqual([A, B])
		expect(visibleThread(owner, B, false)).toBe(B)
		// C is tapped next: still one host for A, and C is the thread on screen.
		expect(mountedThreadAddresses(owner, C)).toEqual([A, C])
		expect(visibleThread(owner, C, false)).toBe(C)
		expect(mountedThreadAddresses(owner, C).filter(x => x === A)).toHaveLength(1)
		// The call host is mounted but hidden while C is on screen.
		expect(isThreadShown(A, C, false, false)).toBe(false)
	})

	it('b: returning to the list and tapping B opens B, not A', () => {
		const owner = A
		// Back to the list: nothing is on screen, the host stays mounted.
		expect(visibleThread(owner, B, true)).toBeNull()
		expect(mountedThreadAddresses(owner, B)).toEqual([A, B])
		// Tap B from the list.
		expect(visibleThread(owner, B, false)).toBe(B)
		expect(isThreadShown(B, B, false, false)).toBe(true)
		expect(isThreadShown(A, B, false, false)).toBe(false)
	})

	it('c: explicit restore goes back to A, and only then', () => {
		expect(threadAfterReveal(A, B)).toBe(A)
		expect(visibleThread(A, threadAfterReveal(A, B), false)).toBe(A)
		// A is the only instance once it is the browsed thread: no second mount.
		expect(mountedThreadAddresses(A, A)).toEqual([A])
		// Without a live call, restore has nothing to return to: the browsed thread stays.
		expect(threadAfterReveal(null, B)).toBe(B)
	})

	it('d: a late call event from another thread does not move the browsed thread', () => {
		const owner = A
		const browsed = C
		// Late "active" from B does not take the call.
		expect(nextCallOwner(owner, B, true)).toBe(A)
		// Late "inactive" from B does not release A's call.
		expect(nextCallOwner(owner, B, false)).toBe(A)
		// The page on screen is still C.
		expect(visibleThread(nextCallOwner(owner, B, false), browsed, false)).toBe(C)
	})

	it('e: hang-up keeps the current thread and does not force the list or A', () => {
		// A ends its own call: ownership is released.
		const owner = nextCallOwner(A, A, false)
		expect(owner).toBeNull()
		// The thread the user is on (B) stays on screen.
		expect(mountedThreadAddresses(owner, B)).toEqual([B])
		expect(visibleThread(owner, B, false)).toBe(B)
		// Hang-up while the list is shown leaves the list shown.
		expect(visibleThread(owner, B, true)).toBeNull()
	})

	it('f: unread is cleared only for the opened thread', () => {
		const chats = [
			{ address: A, unreadCount: 3, lastReadTs: 1 },
			{ address: B, unreadCount: 5, lastReadTs: 1 },
		]
		const next = markThreadRead(chats, B, 99)
		expect(next).not.toBeNull()
		expect(next![1]).toEqual({ address: B, unreadCount: 0, lastReadTs: 99 })
		// A keeps its unread count; the original array is not mutated.
		expect(next![0]).toBe(chats[0])
		expect(next![0].unreadCount).toBe(3)
		expect(chats[1].unreadCount).toBe(5)
		// A thread not in the list leaves state untouched.
		expect(markThreadRead(chats, C, 99)).toBeNull()
	})

	it('g: a message sent from B is addressed to B, never to A', () => {
		// The composer belongs to the thread on screen.
		const composerPeer = visibleThread(A, B, false)
		expect(composerPeer).toBe(B)
		expect(composerPeer).not.toBe(A)
		// Auto actions (accept/reject/handoff) go only to the browsed thread, not to the call host.
		expect(receivesAutoActions(B, B)).toBe(true)
		expect(receivesAutoActions(A, B)).toBe(false)
	})

	it('h: switching threads does not dial again or create a second call instance', () => {
		// B reporting "outgoing" while A owns the live call does not claim it.
		expect(nextCallOwner(A, B, true)).toBe(A)
		// Repeated switching keeps one owner and a single host entry.
		let owner: string | null = A
		for (const tapped of [B, C, B, C]) {
			owner = nextCallOwner(owner, tapped, false)
		}
		expect(owner).toBe(A)
		expect(mountedThreadAddresses(owner, C).filter(x => x === A)).toHaveLength(1)
	})

	it('i: a non-host thread is marked as not owning the call (native shell path shares the same rule)', () => {
		expect(callOwnedElsewhere(B, A)).toBe(true)
		expect(callOwnedElsewhere(A, A)).toBe(false)
		expect(callOwnedElsewhere(B, null)).toBe(false)
		// Same decision the shell listeners use: a non-host thread must not drive the call.
		expect(nextCallOwner(A, B, true)).toBe(A)
	})
})

describe('static wiring checks', () => {
	const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf8')

	it('index.tsx no longer forces the call thread for every tap, and mounts the host beside the browsed thread', () => {
		const src = read('index.tsx')
		expect(src).toContain('onVoiceCallActive={active => reportCallState(item, active)}')
		expect(src).toContain('voiceCallOwnedElsewhere={callOwnedElsewhere(item.address, callOwner)}')
		expect(src).toContain('threadInstances.map(')
		expect(src).not.toMatch(/if \(voiceCallActive\) \{\s*setThreadHidden\(false\)\s*setShowFooter\(false\)\s*return\s*\}/)
	})

	it('chat.tsx: native listeners and startVoiceCall skip when another thread owns the call', () => {
		const src = read('chat.tsx')
		const guard = 'if (voiceCallOwnedElsewhereRef.current) return'
		const hits = src.split(guard).length - 1
		// onShowActiveCall, onActive, onTerminal (native listeners) + startVoiceCall (second dial)
		// + onPeerStopped and onNativeCallAction (they write the call record; a thread that does not own the call must not write it)
		expect(hits).toBe(6)
	})

	/** the first statement of a function body, comments and blank lines skipped */
	const firstStatement = (src: string, head: string): string => {
		const i = src.indexOf(head)
		expect(i).toBeGreaterThan(-1)
		const rest = src.slice(i + head.length)
		return rest.split('\n').map(s => s.trim()).find(s => s && !s.startsWith('//')) ?? ''
	}

	it('chat.tsx: forceClearUnread returns first when the instance is hidden', () => {
		const src = read('chat.tsx')
		expect(firstStatement(src, 'const forceClearUnread = () => {')).toBe('if (hiddenInstanceRef.current) return')
	})

	it('chat.tsx: clearUnreadIfNeeded returns before it marks the one-shot flag', () => {
		const src = read('chat.tsx')
		expect(firstStatement(src, 'const clearUnreadIfNeeded = () => {')).toBe('if (hiddenInstanceRef.current) return')
		const from = src.indexOf('const clearUnreadIfNeeded = () => {')
		const body = src.slice(from, src.indexOf('forceClearUnread()', from))
		expect(body.indexOf('hiddenInstanceRef.current')).toBeLessThan(body.indexOf('clearedRef.current = true'))
	})

	it('chat.tsx: the send recipient is this instance prop, not a module-level variable', () => {
		const src = read('chat.tsx')
		expect(src).toContain('const chatDataRef = useRef(chatData)')
		expect(src).toContain('chatDataRef.current = chatData')
		expect(src).toContain('const toAddress = chatData.address')
		expect(src).not.toMatch(/^(let|var) [^\n]*(toAddress|peer)/m)
	})
})
