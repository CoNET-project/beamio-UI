/**
 * S2 wiring, checked on the source: every pwaWalletSync send of the transport passes admitSeq before the gate and discards a reply of an
 * older generation; the handoff maps a locked reply to a wait, not to a failed view; the resend reads the channel's in-flight flag.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..')
const text = (f: string) => readFileSync(join(SRC, f), 'utf8')

describe('S2 channel wiring', () => {
	it('the plaintext sender sends through the channel send entry (seq admission and generation are judged there)', () => {
		const s = text('services/pwaWalletSyncTransport.ts')
		const i = s.indexOf('export async function sendPwaWalletSync(')
		const j = s.indexOf('export function', i + 10)
		const body = s.slice(i, j > i ? j : i + 2000)
		expect(body).toContain('sent = await channelSend(seq, () => sendShellWalletSyncCommand(cmd))')
		expect(body).toContain("if (sent.kind === 'stale') return { code: 'stale_seq' }")
	})

	it('the cipher sender sends through the channel send entry', () => {
		const s = text('services/pwaWalletSyncTransport.ts')
		const i = s.indexOf('export async function sendPwaWalletSyncCipher(')
		const body = s.slice(i, i + 2600)
		expect(body).toContain('sent = await channelSend(seq, () => sendShellWalletSyncCommand(cmd as never))')
		expect(body).toContain("if (sent.kind === 'stale') return { code: 'stale_seq' }")
	})

	it('the channel send entry admits the seq before the gate and discards an older generation reply', () => {
		const s = text('services/pwaSyncChannel.ts')
		const i = s.indexOf('export async function channelSend<T>(')
		const body = s.slice(i, i + 500)
		expect(body.indexOf('admitSeq(seq)')).toBeGreaterThan(0)
		expect(body.indexOf('admitSeq(seq)')).toBeLessThan(body.indexOf('throughPwaSyncGate(send)'))
		expect(body).toContain('if (generation !== syncGeneration) return { kind: \'stale\' }')
	})

	it('the seq admission, the generation and the in-flight judgment are made only in the channel module', () => {
		const judged = ['admitSeq(', 'currentSyncGeneration(', 'syncGeneration !==', 'pwaSyncInFlight(', 'syncsInFlight.size']
		for (const f of ['services/homeBridgeHandoff.ts', 'services/coldStartSync.ts', 'services/shellMnemonicSync.ts', 'services/pwaWalletSyncTransport.ts', 'services/pwaEmptySignal.ts']) {
			const src = text(f)
			for (const j of judged) expect([f, src.includes(j)]).toEqual([f, false])
		}
		expect(text('services/pwaSyncChannel.ts')).toContain('admitSeq(seq)')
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

describe('S2: no-passcode restore close runs one ordinary sync', () => {
	it('the close handler clears the marker and then runs the page sync, only in the no-passcode branch', () => {
		const s = text('components/AppEntryGate.tsx')
		const i = s.indexOf('// S2 (c3): without a passcode the marker is cleared')
		expect(i).toBeGreaterThan(0)
		const body = s.slice(i, i + 400)
		expect(body).toContain('if (hasPasscode) return')
		expect(body.indexOf('clearShellSignedOut()')).toBeLessThan(body.indexOf('syncPageMnemonicToShell()'))
	})
})
