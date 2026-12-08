/**
 * @jest-environment node
 */
/**
 * The chat page wiring of the dial reserve (contract C1, C2, C7). The decisions are pure and tested in utils/nativeDialReserve.test.ts;
 * this file pins where the page asks them: the waiter at the prepare dispatch, the wait before the offer, the failure path, the reply
 * read before the callId guard, and the cleanup. Source pins, like callUpgradeTap.static.test.ts.
 */
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')

describe('chat dial reserve wiring', () => {
	it('the waiter is created at the prepare dispatch, and the C7 read happens only when the shell was prepared', () => {
		const dispatched = chat.indexOf("markCallTiming('prepare-dispatched'")
		const waiter = chat.indexOf('const prepareWaiter = nativePrepared ? awaitPrepareReply(prepareId) : null')
		expect(dispatched).toBeGreaterThan(0)
		expect(waiter).toBeGreaterThan(dispatched)
		expect(chat).toMatch(/const reserveDeclaredRead = nativePrepared \? dialReserveDeclared\(\) : null/)
		expect(chat).toMatch(/prepareWaiterRef\.current = prepareWaiter/)
	})

	it('the offer waits for the prepare answer only through awaitsPrepareReply, and only before controller.startOutgoing', () => {
		const decision = chat.indexOf('awaitsPrepareReply({ nativePrepared, reserveDeclared }) && prepareWaiter')
		const offer = chat.indexOf('const channel = await timeCallStep(\'offer-ready\', () => controller.startOutgoing())')
		expect(decision).toBeGreaterThan(0)
		expect(offer).toBeGreaterThan(decision)
		const block = chat.slice(decision, offer)
		expect(block).toMatch(/await prepareWaiter\.outcome/)
		expect(block).toMatch(/if \(!prepareOutcomeProceeds\(prepareOutcome\)\)/)
	})

	it('a refused or unanswered prepare ends in failDial with the existing text and returns before any offer', () => {
		const decision = chat.indexOf('if (!prepareOutcomeProceeds(prepareOutcome))')
		const block = chat.slice(decision, decision + 500)
		expect(block).toMatch(/failDial\('Voice call could not start\.'\)\s*return/)
		expect(block).toMatch(/if \(prepareOutcome === 'timeout'\) closePreparedScreen\(\)/)
		expect(block).toMatch(/else nativeStarted = true/)
	})

	it('the prepare reply is read before the callId guard, so a reply without a callId reaches its waiter', () => {
		const reply = chat.indexOf('if (isPrepareDialerReply(detail)) {')
		const guard = chat.indexOf('if (!detail?.action || (!detail.callId && !detail.sessionId)) return')
		expect(reply).toBeGreaterThan(0)
		expect(guard).toBeGreaterThan(reply)
		expect(chat.slice(reply, guard)).toMatch(/prepareWaiterRef\.current\?\.reply\(detail\)\s*return/)
	})

	it('the waiter reference is cleared in finally, only when it is still this dial\'s waiter', () => {
		expect(chat).toMatch(/if \(prepareWaiterRef\.current === prepareWaiter\) prepareWaiterRef\.current = null/)
	})
})
