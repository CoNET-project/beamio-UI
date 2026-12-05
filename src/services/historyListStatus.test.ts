/**
 * @jest-environment node
 */
import { connectHistoryRetry, requestHistoryRetry, getHistoryListStatus, resetHistoryListStatusForTest, setHistoryListStatus, subscribeHistoryListStatus } from './historyListStatus'

let mockShell = true
jest.mock('./shellContext', () => ({ isShellContext: () => mockShell }))

beforeEach(() => {
	mockShell = true
	resetHistoryListStatusForTest()
})

describe('the chat list status', () => {
	it('a shell starts "loading" and becomes "settled" when the read settles; listeners hear it once', () => {
		const seen: string[] = []
		subscribeHistoryListStatus((s) => seen.push(s))
		expect(getHistoryListStatus()).toBe('loading')
		setHistoryListStatus('settled')
		setHistoryListStatus('settled')
		expect(getHistoryListStatus()).toBe('settled')
		expect(seen).toEqual(['settled'])
	})
	// Q-4 (J67/J71/J72, already ruled): the browser shows the status it is given, as a shell does. This replaces the former pin
	// "a browser is always settled", which hid the loading and the error lines in the browser (not a new ruling).
	it('a browser shows the status it is given, as a shell does: loading, error, settled; listeners hear each change', () => {
		mockShell = false
		const seen: string[] = []
		subscribeHistoryListStatus((s) => seen.push(s))
		expect(getHistoryListStatus()).toBe('loading')
		setHistoryListStatus('error')
		expect(getHistoryListStatus()).toBe('error')
		setHistoryListStatus('settled')
		expect(getHistoryListStatus()).toBe('settled')
		expect(seen).toEqual(['error', 'settled'])
	})
})

describe('the retry button', () => {
	it('loads the history again and starts the full read over, until disconnected', () => {
		const calls: string[] = []
		const stop = connectHistoryRetry(() => calls.push('load'), () => calls.push('retry'))
		requestHistoryRetry()
		expect(calls).toEqual(['load', 'retry'])
		stop()
		requestHistoryRetry()
		expect(calls).toEqual(['load', 'retry'])
	})
})
