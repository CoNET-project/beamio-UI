/**
 * @jest-environment node
 *
 * S2/S3 Accept guards (D65 / D68): peer-material timeout, answerEnded fail chrome,
 * !beginCall alert, mounted Accept handoff. Does not call acceptIncoming.
 */
import * as fs from 'fs'
import * as path from 'path'
import {
	PEER_MATERIAL_ACCEPT_TIMEOUT_MS,
	acceptChromeAfterFail,
	acceptFailMessageForEndedOrTimeout,
	beginCallBlockedMessage,
	beginCallBlockedReason,
	decideMountedAcceptHandoff,
	missingCallerAcceptOutcome,
	racePeerMaterialAccept,
} from './incomingVoiceAcceptGuards'

const HELD = 'Call not answered: the caller\'s key is not verified or could not be read. Verify the contact in chat, then try again.'
const TEMP = 'The PGP key source is temporarily unavailable. Chat retries automatically.'
const BUSY = 'Voice call is already in progress.'
const NO_ACCOUNT = 'Your account is not available yet. Try again in a moment.'

describe('S2 peer-material timeout / answerEnded', () => {
	it('racePeerMaterialAccept times out a hanging resolveTrustedRoute-style fetch and leaves timedOut', async () => {
		const scheduled: Array<{ fn: () => void; ms: number }> = []
		const resultPromise = racePeerMaterialAccept(
			() => new Promise(() => {}),
			PEER_MATERIAL_ACCEPT_TIMEOUT_MS,
			(fn, ms) => {
				scheduled.push({ fn, ms })
				return scheduled.length
			},
			() => {},
		)
		expect(scheduled).toHaveLength(1)
		expect(scheduled[0].ms).toBe(15_000)
		scheduled[0].fn()
		const result = await resultPromise
		expect(result.timedOut).toBe(true)
		expect(result.material).toEqual({ peerPgp: '', peerRoute: '' })
		const chrome = acceptChromeAfterFail(acceptFailMessageForEndedOrTimeout(TEMP))
		expect(chrome.incomingVoiceAction).toBe('idle')
		expect(chrome.voiceError).toBe(TEMP)
		expect(chrome.hasVisibleAlert).toBe(true)
	})

	it('answerEnded() outcome resets Accept chrome to idle with a visible alert', () => {
		const chrome = acceptChromeAfterFail(acceptFailMessageForEndedOrTimeout(TEMP))
		expect(chrome).toEqual({
			incomingVoiceAction: 'idle',
			voiceError: TEMP,
			hasVisibleAlert: true,
		})
	})

	it('pins chat.tsx Accept path to racePeerMaterialAccept + failAccept on timeout/ended', () => {
		const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')
		const answer = chat.slice(chat.indexOf('const acceptVoiceCall ='), chat.indexOf('const rejectVoiceCall ='))
		expect(answer).toMatch(/racePeerMaterialAccept\(/)
		expect(answer).toMatch(/failAccept\(acceptFailMessageForEndedOrTimeout\(/)
		expect(answer).toMatch(/const failAccept = \(message: string\) => \{[\s\S]*?setIncomingVoiceAction\('idle'\)/)
		// Must not leave accepting without writing voiceError on the peer-material path.
		expect(answer).not.toMatch(/if \(answerEnded\(\)\) \{\s*return\s*\}/)
	})
})

describe('S2 mounted Accept handoff must not drop silently', () => {
	it('same peer still ringing → forward_accept (Chat must receive autoVoiceCallAction)', () => {
		expect(
			decideMountedAcceptHandoff({
				chatAlreadyOpen: true,
				hasAcceptAction: true,
				hasOffer: true,
				samePeer: true,
				offerStillRinging: true,
			}),
		).toEqual({ kind: 'forward_accept' })
	})

	it('same peer ended → inline_held (page-inline alert, not silent)', () => {
		expect(
			decideMountedAcceptHandoff({
				chatAlreadyOpen: true,
				hasAcceptAction: true,
				hasOffer: true,
				samePeer: true,
				offerStillRinging: false,
			}),
		).toEqual({ kind: 'inline_held' })
	})

	it('different peer with Accept → open_other_peer (not noop)', () => {
		expect(
			decideMountedAcceptHandoff({
				chatAlreadyOpen: true,
				hasAcceptAction: true,
				hasOffer: true,
				samePeer: false,
				offerStillRinging: true,
			}),
		).toEqual({ kind: 'open_other_peer' })
	})

	it('index.tsx uses decideMountedAcceptHandoff and sets handoffVoiceError or auto accept', () => {
		const home = fs.readFileSync(path.join(__dirname, 'index.tsx'), 'utf8')
		expect(home).toMatch(/decideMountedAcceptHandoff\(/)
		expect(home).toMatch(/setHandoffVoiceError\(tu\('call\.held\.answer'\)\)/)
		expect(home).toMatch(/setAutoVoiceCallAction\('accept'\)/)
		expect(home).not.toMatch(
			/if \(!profile \|\| \(chatData\?\.address && chatDataOwner === String\(profile\.keyID/,
		)
	})
})

describe('S3 !beginCall / missing caller — alert, idle, no acceptIncoming', () => {
	it('lease busy maps to busy text; wallet maps to no-account; never acceptIncoming', () => {
		expect(beginCallBlockedReason(true)).toBe('lease_busy')
		expect(beginCallBlockedMessage(true, { busy: BUSY, noAccount: NO_ACCOUNT })).toBe(BUSY)
		expect(beginCallBlockedMessage(false, { busy: BUSY, noAccount: NO_ACCOUNT })).toBe(NO_ACCOUNT)
		const chrome = acceptChromeAfterFail(beginCallBlockedMessage(true, { busy: BUSY, noAccount: NO_ACCOUNT }))
		expect(chrome.incomingVoiceAction).toBe('idle')
		expect(chrome.hasVisibleAlert).toBe(true)
	})

	it('missing recoverable caller signature leaves idle alert and forbids acceptIncoming', () => {
		const out = missingCallerAcceptOutcome(HELD)
		expect(out.action).toBe('idle')
		expect(out.alert).toBe(HELD)
		expect(out.shouldCallAcceptIncoming).toBe(false)
	})

	it('pins chat.tsx !beginCall and missing-caller exits to setVoiceError before acceptIncoming', () => {
		const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')
		const answer = chat.slice(chat.indexOf('const acceptVoiceCall ='), chat.indexOf('const rejectVoiceCall ='))
		const beginFail = answer.indexOf('if (!beginCall())')
		const acceptIncoming = answer.indexOf('acceptIncoming(')
		expect(beginFail).toBeGreaterThan(0)
		expect(acceptIncoming).toBeGreaterThan(beginFail)
		expect(answer.slice(beginFail, acceptIncoming)).toMatch(/beginCallBlockedMessage\(/)
		expect(answer.slice(beginFail, acceptIncoming)).toMatch(/setVoiceError\(/)
		expect(answer).toMatch(/missingCallerAcceptOutcome\(/)
		// Pre-accept exits must not reach acceptIncoming when beginCall failed (return before).
		const beginBlock = answer.slice(beginFail, beginFail + 400)
		expect(beginBlock).toMatch(/return/)
	})
})
