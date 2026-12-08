/**
 * The silent-busy mark on an incoming offer (contract I1). The mark is kept by the line text it came with, and the set is bounded.
 */
import { isSilentBusyLine, noteSilentBusyLine } from './voiceSilentBusy'

describe('I1 silent-busy mark', () => {
	it('an unmarked line is not silent busy; a marked line is', () => {
		expect(isSilentBusyLine('line-unmarked-1')).toBe(false)
		noteSilentBusyLine('line-marked-1')
		expect(isSilentBusyLine('line-marked-1')).toBe(true)
		expect(isSilentBusyLine('line-unmarked-1')).toBe(false)
	})

	it('an empty line is never marked', () => {
		noteSilentBusyLine('')
		expect(isSilentBusyLine('')).toBe(false)
	})

	it('the set is bounded: the oldest mark is dropped and the newest kept', () => {
		noteSilentBusyLine('bounded-oldest')
		for (let i = 0; i < 256; i += 1) noteSilentBusyLine(`bounded-${i}`)
		expect(isSilentBusyLine('bounded-oldest')).toBe(false)
		expect(isSilentBusyLine('bounded-255')).toBe(true)
	})
})
