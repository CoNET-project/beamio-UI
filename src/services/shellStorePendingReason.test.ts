/**
 * @jest-environment node
 *
 * F4: only the store that is migrating or whose import is not done gets its own label (native_store_pending), so the gate can end that
 * wait at the 12 s read deadline. Every other native_retry answer keeps its label and its wait (a native lock, a timeout, an untrusted source,
 * a store not ready). The classifier shellStorageErrorReason itself is unchanged.
 */
import { shellStorageErrorReason, shellStorePendingReason } from './shellStoreWait'

describe('F4: the store-pending label', () => {
	it('migrating and import_not_done are native_store_pending (the deadline ends the wait)', () => {
		expect(shellStorePendingReason('shell_record_migrating')).toBe('native_store_pending')
		expect(shellStorePendingReason('shell_record_import_not_done')).toBe('native_store_pending')
	})

	it.each([
		'storage_locked',
		'shell_record_not_ready',
		'shell_record_timeout',
		'shell_record_native_unavailable',
		'shell_record_untrusted_source',
		'shell_record_locked',
		'shell_record_record_unreadable',
	])('%s keeps its label (not a store-pending answer)', (message) => {
		expect(shellStorePendingReason(message)).toBeNull()
	})

	it('the classifier is unchanged: migrating and import_not_done are still native_retry', () => {
		expect(shellStorageErrorReason('shell_record_migrating')).toBe('native_retry')
		expect(shellStorageErrorReason('shell_record_import_not_done')).toBe('native_retry')
		expect(shellStorageErrorReason('storage_locked')).toBe('native_retry')
	})
})
