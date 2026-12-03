/** Synthetic IDB callback timing only. No browser wallet data is opened or changed. */
import { runIdbBlobProbe, BLOB_PROBE_DB_NAME } from './idbBlobCompat'

type OpenMode = 'late_success' | 'error' | 'blocked' | 'hang'

function controlledIdb(mode: OpenMode) {
	const events: string[] = []
	const db = {
		objectStoreNames: { contains: () => true },
		transaction: () => { throw new Error('open probe must not write after late open timeout') },
		close: () => events.push('close'),
	}
	const idb = {
		open(name: string) {
			events.push(`open:${name}`)
			const request: Record<string, unknown> = { result: db }
			if (mode === 'late_success') {
				setTimeout(() => {
					events.push('success')
					;(request.onsuccess as (() => void) | undefined)?.()
				}, 2_100)
			} else if (mode === 'error') {
				setTimeout(() => {
					events.push('error')
					;(request.onerror as (() => void) | undefined)?.()
				}, 0)
			} else if (mode === 'blocked') {
				setTimeout(() => {
					events.push('blocked')
					;(request.onblocked as (() => void) | undefined)?.()
				}, 0)
			}
			return request
		},
		deleteDatabase(name: string) {
			events.push(`delete:${name}`)
			const request: Record<string, unknown> = {}
			setTimeout(() => (request.onsuccess as (() => void) | undefined)?.(), 0)
			return request
		},
	}
	return { idb: idb as unknown as IDBFactory, events }
}

const deps = (idb: IDBFactory) => ({
	idb,
	isBlob: (value: unknown) => typeof Blob !== 'undefined' && value instanceof Blob,
	newBlob: () => new Blob(['']),
	install: () => false,
})

describe('IndexedDB open timeout remains distinct from an explicit storage failure', () => {
	it('a successful open arriving after the probe deadline is inconclusive and its probe database is closed and deleted', async () => {
		jest.useFakeTimers()
		try {
			const controlled = controlledIdb('late_success')
			const pending = runIdbBlobProbe(deps(controlled.idb))
			jest.advanceTimersByTime(2_000)
			await Promise.resolve()
			expect(await pending).toBe('probe_inconclusive')
			expect(controlled.events).not.toContain(`delete:${BLOB_PROBE_DB_NAME}`)
			jest.advanceTimersByTime(100)
			await Promise.resolve()
			expect(controlled.events).toContain('success')
			expect(controlled.events).toContain('close')
			expect(controlled.events).toContain(`delete:${BLOB_PROBE_DB_NAME}`)
		} finally {
			jest.useRealTimers()
		}
	})

	it('an explicit open error remains unavailable and is not treated as a confirmed empty wallet', async () => {
		const controlled = controlledIdb('error')
		expect(await runIdbBlobProbe(deps(controlled.idb))).toBe('storage_unavailable')
		expect(controlled.events).toContain('error')
		expect(controlled.events).not.toContain('close')
	})

	it('an explicit blocked response keeps the existing unavailable mapping', async () => {
		const controlled = controlledIdb('blocked')
		expect(await runIdbBlobProbe(deps(controlled.idb))).toBe('storage_unavailable')
		expect(controlled.events).toContain('blocked')
	})

	it('an open that remains pending is inconclusive rather than proof that storage is unavailable or empty', async () => {
		jest.useFakeTimers()
		try {
			const controlled = controlledIdb('hang')
			const pending = runIdbBlobProbe(deps(controlled.idb))
			jest.advanceTimersByTime(2_000)
			await Promise.resolve()
			expect(await pending).toBe('probe_inconclusive')
			expect(controlled.events).not.toContain('close')
			expect(controlled.events).not.toContain(`delete:${BLOB_PROBE_DB_NAME}`)
		} finally {
			jest.useRealTimers()
		}
	})
})
