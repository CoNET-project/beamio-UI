/**
 * C4: the start route's `not_ready_unreadable` branch (eef9dd72's skip) is unreachable on this line. c984f16c removed the route, and this
 * test pins that: the source files never name it, and nativeStartRoute never returns it for any input combination.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { nativeStartRoute } from './accountJudgement'

const FILES = ['accountJudgement.ts', 'accountPresence.ts', 'nativeRecovery.ts'].map((f) => join(__dirname, f))
const APP_ENTRY = join(__dirname, '..', 'components', 'AppEntryGate.tsx')
const ROUTES = ['restore', 'native_locked', 'onboard', 'retry', 'legacy']

describe('C4: not_ready_unreadable is unreachable', () => {
	it('no source file on the start path names the removed route', () => {
		for (const file of [...FILES, APP_ENTRY]) {
			expect(readFileSync(file, 'utf8')).not.toContain('not_ready_unreadable')
		}
	})

	it('nativeStartRoute returns only the five routes, and never the removed reason', () => {
		const pres = [{ kind: 'valid' }, { kind: 'absent' }, { kind: 'invalid' }, { kind: 'locked' }, { kind: 'cipher' }, { kind: 'unknown', reason: 'read_error' }, { kind: 'unknown', reason: 'unsupported' }, { kind: 'unknown' }]
		const walletStates = ['present', 'absent', 'not_ready', 'locked', 'unavailable', 'corrupt', 'unknown', 'not_reported', 'timeout'] as const
		const hasKeys = [true, false, 'not_reported', 'unknown'] as const
		const walletStatuses = ['no_key', 'not_ready', 'unknown', 'locked', 'unlocked']
		const notReady = [null, 'key_only', 'unreadable', 'passcode_not_provided', 'not_ready']
		for (const pre of pres) {
			for (const walletState of walletStates) {
				for (const hasKey of hasKeys) {
					for (const walletStatus of walletStatuses) {
						for (const passcodePending of [false, true]) {
							for (const notReadyReason of notReady) {
								const out = nativeStartRoute({ pre, walletState, hasKey, walletStatus, passcodePending, notReadyReason })
								expect(ROUTES).toContain(out.route)
								expect(out.reason).not.toBe('not_ready_unreadable')
							}
						}
					}
				}
			}
		}
	})
})
