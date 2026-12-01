/**
 * @jest-environment node
 */
/**
 * 2026-11-30 (PWA engineering seat): a pre-read is logged as sent only when the transport has delivered it. A request that is refused on the
 * way (no transport, an unsupported shell, an origin or trust refusal) logs no sent line; it is answered as before (unknown, the real reason kept).
 * SYNTHETIC values only.
 */
import { queryNativeMnemonicPreread } from './nativeRecovery'

const logs: string[] = []
jest.mock('@/utils/cashTreesNativePwaLog', () => ({
	publishNativePwaLog: (_level: string, message: string) => {
		;(globalThis as { __prereadSentLogs?: string[] }).__prereadSentLogs!.push(String(message))
	},
}))

beforeEach(() => {
	;(globalThis as { __prereadSentLogs?: string[] }).__prereadSentLogs = logs
	logs.length = 0
})

const sentLines = () => logs.filter((l) => l.includes('[preread] sent'))
const resultLines = () => logs.filter((l) => l.includes('[preread] result'))

describe('pre-read sent is logged on delivery only', () => {
	it('a request the transport never delivers (refused, not supported) logs no sent line and keeps its real reason', async () => {
		const answer = await queryNativeMnemonicPreread(() => 7, async () => ({ kind: 'not_supported' }))
		expect(answer).toEqual({ kind: 'unknown', reason: 'unsupported' })
		expect(sentLines()).toEqual([])
		expect(resultLines().length).toBe(1)
	})

	it('a request that is refused by the transport (unavailable) logs no sent line', async () => {
		const answer = await queryNativeMnemonicPreread(() => 8, async () => ({ kind: 'unavailable' }))
		expect(answer).toEqual({ kind: 'unknown' })
		expect(sentLines()).toEqual([])
	})

	it('a delivered request logs exactly one sent line, before its result', async () => {
		const answer = await queryNativeMnemonicPreread(
			() => 9,
			async (_cmd, _timeoutMs, onSent) => {
				onSent?.()
				onSent?.()
				return { kind: 'unavailable' }
			},
		)
		expect(answer).toEqual({ kind: 'unknown' })
		expect(sentLines().length).toBe(1)
		expect(logs.findIndex((l) => l.includes('[preread] sent'))).toBeLessThan(logs.findIndex((l) => l.includes('[preread] result')))
	})
})
