/**
 * R4-08 (H-3): the empty signal goes through the pwaWalletSync gate. During a pgpRestore it is held and sent after the restore (also a failed one);
 * with no restore it is sent at once. The wire shape is unchanged. SYNTHETIC.
 */
const mockSent: Array<Record<string, unknown>> = []
jest.mock('./shellRecordTransport', () => ({
	sendShellWalletSyncCommand: async (cmd: Record<string, unknown>) => {
		mockSent.push(cmd)
		return { kind: 'payload', payload: { type: 'ack', ok: true, result: {} } }
	},
	shellRecordTransportKind: () => 'window',
}))
jest.mock('./shellContext', () => ({ isShellContext: () => true }))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => undefined }))
import { sendPwaEmptySignalIfExplicitEmpty } from './pwaEmptySignal'
import { withPgpRestoreGate } from './pwaSyncRestoreGate'

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
beforeEach(() => {
	mockSent.length = 0
})

describe('pwaEmptySignal through the gate', () => {
	it('with no restore pending it is sent at once, with the unchanged wire shape', async () => {
		await expect(sendPwaEmptySignalIfExplicitEmpty({ storageStatus: 'empty' })).resolves.toBe('sent')
		expect(mockSent).toHaveLength(1)
		expect(Object.keys(mockSent[0]).sort()).toEqual(['pwaState', 'reqId', 'seq', 'type'])
		expect(mockSent[0]).toMatchObject({ type: 'pwaEmptySignal', pwaState: 'explicit_empty' })
	})
	it('during a restore it is held, and sent only after the restore has finished', async () => {
		let finish: () => void = () => undefined
		const restore = withPgpRestoreGate(() => new Promise<void>((resolve) => void (finish = resolve)))
		await tick()
		const signal = sendPwaEmptySignalIfExplicitEmpty({ storageStatus: 'empty' })
		await tick()
		expect(mockSent).toHaveLength(0)
		finish()
		await restore
		await expect(signal).resolves.toBe('sent')
		expect(mockSent).toHaveLength(1)
	})
	it('a failed restore opens the gate: the signal is held while the restore runs, and still sent after it failed', async () => {
		// R4-08 case 3 made discriminating: the restore fails LATER, so a signal that ignored the gate would already have been sent while it ran
		let fail: (e: Error) => void = () => undefined
		const restore = withPgpRestoreGate(() => new Promise<void>((_resolve, reject) => void (fail = reject)))
		const restoreResult = restore.then(() => 'ok', (e: Error) => e.message)
		await tick()
		const signal = sendPwaEmptySignalIfExplicitEmpty({ storageStatus: 'empty' })
		await tick()
		expect(mockSent).toHaveLength(0) // held: would be 1 if the gate were ignored
		fail(new Error('restore failed'))
		expect(await restoreResult).toBe('restore failed')
		await expect(signal).resolves.toBe('sent')
		expect(mockSent).toHaveLength(1)
	})
	it('a record that is not explicit empty sends nothing, gate or not', async () => {
		await expect(sendPwaEmptySignalIfExplicitEmpty({ storageStatus: 'locked' })).resolves.toBe('skipped')
		expect(mockSent).toHaveLength(0)
	})
})
