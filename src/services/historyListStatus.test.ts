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
	it('a browser is always settled: its list and its empty state are unchanged', () => {
		mockShell = false
		expect(getHistoryListStatus()).toBe('settled')
		setHistoryListStatus('loading')
		expect(getHistoryListStatus()).toBe('settled')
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
