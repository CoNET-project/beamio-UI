/**
 * S2 wiring, checked on the source: every pwaWalletSync send of the transport passes admitSeq before the gate and discards a reply of an
 * older generation; the handoff maps a locked reply to a wait, not to a failed view; the resend reads the channel's in-flight flag.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..')
const text = (f: string) => readFileSync(join(SRC, f), 'utf8')

describe('S2 channel wiring', () => {
	it('the plaintext sender admits the seq before the gate and discards an older generation reply', () => {
		const s = text('services/pwaWalletSyncTransport.ts')
		const i = s.indexOf('export async function sendPwaWalletSync(')
		const j = s.indexOf('export function', i + 10)
		const body = s.slice(i, j > i ? j : i + 2000)
		expect(body.indexOf('admitSeq(seq)')).toBeGreaterThan(0)
		expect(body.indexOf('admitSeq(seq)')).toBeLessThan(body.indexOf('throughPwaSyncGate('))
		expect(body).toContain('if (generation !== currentSyncGeneration()) return { code: \'stale_seq\' }')
	})

	it('the cipher sender admits the seq before the gate and discards an older generation reply', () => {
		const s = text('services/pwaWalletSyncTransport.ts')
		const i = s.indexOf('export async function sendPwaWalletSyncCipher(')
		const body = s.slice(i, i + 2600)
		expect(body.indexOf('admitSeq(seq)')).toBeGreaterThan(0)
		expect(body.indexOf('admitSeq(seq)')).toBeLessThan(body.indexOf('throughPwaSyncGate('))
		expect(body).toContain('if (generation !== currentSyncGeneration()) return { code: \'stale_seq\' }')
	})

	it('the handoff maps a locked reply to a wait, not to a failed view', () => {
		const s = text('services/homeBridgeHandoff.ts')
		const i = s.indexOf("if (code === 'locked') return { result: 'skipped', stage: 'locked_wait'")
		expect(i).toBeGreaterThan(0)
		expect(s.slice(i - 400, i)).not.toContain("publishHandoffView({ kind: 'failed'")
	})

	it('the resend reads the channel in-flight flag', () => {
		const s = text('components/AppEntryGate.tsx')
		expect(s).toContain('inFlight: pwaSyncInFlight(),')
	})
})
