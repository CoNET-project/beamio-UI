/**
 * The waits of the history commands in the worker (TABLE-history-return-format-j71-20261205-r2, sections 1 and 3).
 *
 * A command that cannot run yet is parked, not answered: SESSION (no session has been established yet) or LOCKED (the library has no
 * subkeys yet, or it is locked). It runs again when its wait ends, and it is answered exactly once. No timer is set here: the
 * underlying IO timeouts of the page-side client still turn a wait into a failure. Teardown ends every wait with history_owner_changed.
 */
import { historyFailureCode, type HistoryFailureCode, type HistoryOp } from '../history-codes.js'

export interface ParkedHistoryCommand {
	readonly op: HistoryOp
	readonly wait: 'session' | 'locked'
	/** the session a LOCKED wait belongs to: a replaced session ends the wait with history_owner_changed */
	readonly owner: unknown
	/** R4-03: the park epoch read when the command started. A resume that happened since then means the wake it needs has already passed: it runs again instead of parking. */
	readonly epoch: number
	/** runs the command again: it parks again when its condition still does not hold */
	run(): Promise<void>
	/** the one answer of the command */
	answer(code: HistoryFailureCode): void
}

export interface HistoryPark {
	readonly size: number
	/** counts the resumes; read it when a command starts (see {@link ParkedHistoryCommand.epoch}) */
	readonly epoch: number
	park(command: ParkedHistoryCommand): void
	/** A session was established, or the library was unlocked: every wait runs again. A LOCKED wait of another session ends first. */
	resume(current: unknown): void
	/** The session is being replaced (a new init): the LOCKED waits of the old session end with history_owner_changed. */
	ownerReplaced(): void
	/** The session failed to start: the SESSION waits end with the failure code of their operation. */
	failSession(): void
	/** The unlock failed: the LOCKED waits end with the failure code of their operation. */
	failLocked(): void
	/** Teardown: every wait ends with history_owner_changed. */
	failAll(): void
}

export function createHistoryPark(): HistoryPark {
	const waiting = new Set<ParkedHistoryCommand>()
	let epoch = 0
	const take = (match: (command: ParkedHistoryCommand) => boolean): ParkedHistoryCommand[] => {
		const hit = [...waiting].filter(match)
		for (const command of hit) waiting.delete(command)
		return hit
	}
	return {
		get size() {
			return waiting.size
		},
		get epoch() {
			return epoch
		},
		park(command) {
			// R4-03: the wake (session established / unlocked) came between the start of the command and this park: nobody will wake it again, so it runs now
			if (command.epoch !== epoch) {
				void command.run()
				return
			}
			waiting.add(command)
		},
		resume(current) {
			epoch += 1
			for (const command of take(() => true)) {
				if (command.wait === 'locked' && command.owner !== current) {
					command.answer('history_owner_changed')
					continue
				}
				void command.run()
			}
		},
		ownerReplaced() {
			for (const command of take((c) => c.wait === 'locked')) command.answer('history_owner_changed')
		},
		failSession() {
			for (const command of take((c) => c.wait === 'session')) command.answer(historyFailureCode(command.op, null))
		},
		failLocked() {
			for (const command of take((c) => c.wait === 'locked')) command.answer(historyFailureCode(command.op, null))
		},
		failAll() {
			for (const command of take(() => true)) command.answer('history_owner_changed')
		},
	}
}
