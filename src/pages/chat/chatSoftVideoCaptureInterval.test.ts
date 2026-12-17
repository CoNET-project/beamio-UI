// Soft video capture loop: interval by uplink state (static source check; the loop lives inside a React callback, so the
// schedule is not run here). Covers: 67 ms while BV01 is active, 200 ms on BJP2, state read at each scheduling, one loop only,
// timer stopped on stop. The behaviour of the switch paths is checked against the named lines below.
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')

function scheduleBlock(): string {
	const start = chat.indexOf('const schedule = () => {')
	const end = chat.indexOf('schedule()\n\t\t} catch (error) {', start)
	expect(start).toBeGreaterThan(0)
	expect(end).toBeGreaterThan(start)
	return chat.slice(start, end)
}

describe('soft video capture interval (static source check)', () => {
	it('the two intervals are 67 ms for BV01 and 200 ms for BJP2', () => {
		expect(chat).toMatch(/const SOFT_VIDEO_BV01_CAPTURE_MS = 67\b/)
		expect(chat).toMatch(/const SOFT_VIDEO_BJP2_CAPTURE_MS = 200\b/)
	})

	it('the delay is read from the uplink state at each scheduling, not cached', () => {
		const block = scheduleBlock()
		expect(block).toMatch(/const delay = bv01UplinkRef\.current \? SOFT_VIDEO_BV01_CAPTURE_MS : SOFT_VIDEO_BJP2_CAPTURE_MS/)
		expect(block).toMatch(/\}, delay\)/)
	})

	it('no literal 200 ms timer remains in the capture loop', () => {
		expect(scheduleBlock()).not.toMatch(/\}, 200\)/)
	})

	it('one loop only: the tick reschedules in its finally, guarded by cancelled and the generation; stop clears the timer', () => {
		const block = scheduleBlock()
		expect(block.match(/timer = setTimeout\(/g)?.length).toBe(1)
		expect(block).toMatch(/finally \{\s*if \(!cancelled && videoGeneration === softVideoToggleGenRef\.current\) schedule\(\)/)
		const stopStart = chat.indexOf('const stop = () => {')
		const stopBlock = chat.slice(stopStart, chat.indexOf('const schedule = () => {', stopStart))
		expect(stopBlock).toMatch(/cancelled = true/)
		expect(stopBlock).toMatch(/if \(timer !== undefined\) clearTimeout\(timer\)/)
	})

	it('closing video and hanging up stop the loop: stopSoftLocalVideo calls the stop, and the hang-up path calls stopSoftLocalVideo', () => {
		expect(chat).toMatch(/const stopSoftLocalVideo = useCallback\(\(\) => \{[\s\S]*?softVideoCaptureStopRef\.current\?\.\(\)/)
		expect(chat.match(/stopSoftLocalVideo\(\)/g)!.length).toBeGreaterThanOrEqual(3)
	})
})
