/**
 * The history return format (TABLE-history-return-format-j71-20261205-r2): the fixed failure codes and the parked waits of the worker.
 * Synthetic values; no network, no IndexedDB. Run: npx tsx scripts/testHistoryReturnFormat.ts
 */
import { historyFailureCode, isLockedCause } from '../src/history-codes.js'
import { createHistoryPark, type ParkedHistoryCommand } from '../src/worker/history-park.js'

let failures = 0
let passes = 0
const check = (name: string, ok: boolean): void => {
	if (ok) passes++
	else failures++
	console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
}

// --- fixed codes -----------------------------------------------------------
check('a fixed code is kept as it is', historyFailureCode('read', new Error('history_owner_changed')) === 'history_owner_changed')
check('bad_request is kept', historyFailureCode('page', new Error('bad_request')) === 'bad_request')
check('cursor_invalid is a bad argument', historyFailureCode('page', new Error('cursor_invalid')) === 'bad_request')
check('a coded cursor error is a bad argument', historyFailureCode('page', Object.assign(new Error('x'), { code: 'cursor_invalid' })) === 'bad_request')
check('a free-text read failure is history_read_failed', historyFailureCode('read', new Error('Chat worker did not respond')) === 'history_read_failed')
check('a free-text load failure is history_load_incomplete', historyFailureCode('load', new Error('pointer_read_failed')) === 'history_load_incomplete')
check('a free-text page failure is history_read_failed', historyFailureCode('page', new Error('Cannot read properties of null')) === 'history_read_failed')
check('a string cause is classified too', historyFailureCode('load', 'history_load_incomplete') === 'history_load_incomplete')
check('locked is a wait, never a failure code', isLockedCause(new Error('locked')) && !isLockedCause(new Error('history_read_failed')))

// --- parked waits ----------------------------------------------------------
type Outcome = { ran: number; answered: string[]; epoch?: number }
const epochOf = (out: Outcome): number => out.epoch ?? 0
const command = (op: ParkedHistoryCommand['op'], wait: ParkedHistoryCommand['wait'], owner: unknown, out: Outcome): ParkedHistoryCommand => ({
	op,
	wait,
	owner,
	epoch: epochOf(out),
	run: async () => {
		out.ran += 1
	},
	answer: (code) => {
		out.answered.push(code)
	},
})

{
	const park = createHistoryPark()
	const a: Outcome = { ran: 0, answered: [] }
	park.park(command('read', 'session', null, a))
	check('a session wait is parked, not answered', park.size === 1 && a.answered.length === 0)
	park.resume('session-1')
	check('a session wait runs again when the session is established', a.ran === 1 && park.size === 0 && a.answered.length === 0)
}

{
	const park = createHistoryPark()
	const owner: Outcome = { ran: 0, answered: [] }
	const other: Outcome = { ran: 0, answered: [] }
	park.park(command('page', 'locked', 'session-1', owner))
	park.park(command('page', 'locked', 'session-0', other))
	park.resume('session-1')
	check('a locked wait of the same session runs again', owner.ran === 1 && owner.answered.length === 0)
	check('a locked wait of a replaced session ends with history_owner_changed', other.ran === 0 && other.answered.join() === 'history_owner_changed')
}

{
	const park = createHistoryPark()
	const sessionRead: Outcome = { ran: 0, answered: [] }
	const sessionLoad: Outcome = { ran: 0, answered: [] }
	const lockedPage: Outcome = { ran: 0, answered: [] }
	park.park(command('read', 'session', null, sessionRead))
	park.park(command('load', 'session', null, sessionLoad))
	park.park(command('page', 'locked', 'session-1', lockedPage))
	park.failSession()
	check('a failed start ends the session read with history_read_failed', sessionRead.answered.join() === 'history_read_failed')
	check('a failed start ends the session load with history_load_incomplete', sessionLoad.answered.join() === 'history_load_incomplete')
	check('a failed start leaves the locked wait', lockedPage.answered.length === 0 && park.size === 1)
	park.failLocked()
	check('a failed unlock ends the locked page with history_read_failed', lockedPage.answered.join() === 'history_read_failed' && park.size === 0)
}

{
	const park = createHistoryPark()
	const a: Outcome = { ran: 0, answered: [] }
	const b: Outcome = { ran: 0, answered: [] }
	park.park(command('load', 'session', null, a))
	park.park(command('page', 'locked', 'session-1', b))
	park.ownerReplaced()
	check('a replaced session ends its locked wait, and not the session wait', b.answered.join() === 'history_owner_changed' && a.answered.length === 0 && park.size === 1)
	park.failAll()
	check('teardown ends every wait with history_owner_changed, and leaves none', a.answered.join() === 'history_owner_changed' && park.size === 0)
}

{
	// each command is answered once: a wait that is ended, then resumed, runs nothing more
	const park = createHistoryPark()
	const out: Outcome = { ran: 0, answered: [] }
	park.park(command('read', 'session', null, out))
	park.failAll()
	park.resume('session-1')
	check('an ended wait is not run again', out.ran === 0 && out.answered.length === 1)
}

{
	// R4-03: the wake came between the start of a command and its park: it runs again instead of parking (a lost wake would hang it for ever)
	const park = createHistoryPark()
	const out: Outcome = { ran: 0, answered: [], epoch: park.epoch }
	park.resume('session-1') // the unlock / session event passes while the command is still on its way to park
	park.park(command('read', 'locked', 'session-1', out))
	check('a resume before the park: the command runs again and is not parked', out.ran === 1 && park.size === 0 && out.answered.length === 0)
	const later: Outcome = { ran: 0, answered: [], epoch: park.epoch }
	park.park(command('read', 'locked', 'session-1', later))
	check('a command that started after the last resume parks as before', later.ran === 0 && park.size === 1)
	park.resume('session-1')
	check('and the next resume runs it', later.ran === 1 && park.size === 0)
}

console.log(`history return format: ${passes} passed, ${failures} failed`)
if (failures) process.exit(1)
