import { act, fireEvent, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import {
	beginBrowserVoiceCall, bindBrowserVoiceCall, attachBrowserVoiceController, finishBrowserVoiceCall,
	acceptBrowserVoiceTerminal, setBrowserVoiceWindow, switchBrowserVoiceAccount, closeBrowserVoiceCall,
} from './browserVoiceCallLifecycle'
import { BrowserChatHost, BrowserChatOutlet } from '@/components/BrowserChatHost'
import MinimizedVoiceCallWindow from '@/components/MinimizedVoiceCallWindow'

const identity = { eoa: '0x' + 'a'.repeat(40), callId: 'c'.repeat(32), sessionId: '1'.repeat(32), generation: '2'.repeat(32) }

function start() {
	const events: string[] = []
	const stop = jest.fn(() => events.push('capture stopped'))
	const close = jest.fn(() => events.push('closed'))
	const forget = jest.fn(() => events.push('sid forgotten'))
	const end = jest.fn(async (notify: boolean) => { events.push(`end(${notify})`); forget() })
	const call = beginBrowserVoiceCall(identity.eoa, {stop, close})!
	bindBrowserVoiceCall(call, identity)
	attachBrowserVoiceController(call, {end})
	return {call, stop, close, end, forget, events}
}

afterEach(() => switchBrowserVoiceAccount(''))

test('authenticated end finishes an off-route call once, without an echo', async () => {
	const {call, stop, end, events} = start()
	const mount = jest.fn()
	const unmount = jest.fn()
	function Thread() {
		const navigate = useNavigate()
		useEffect(() => { mount(); return unmount }, [])
		return <button onClick={() => setBrowserVoiceWindow(call, {
			peerName: 'Peer', avatarSrc: '', statusLabel: 'Voice call', onRestore: () => navigate('/chat'),
		})}>Minimize</button>
	}
	render(<MemoryRouter initialEntries={['/chat']}>
		<BrowserChatHost content={<Thread />}>
			<Link to="/home">Home</Link>
			<Routes>
				<Route path="/chat" element={<BrowserChatOutlet />} />
				<Route path="/home" element={<h1>Home screen</h1>} />
			</Routes>
			<MinimizedVoiceCallWindow />
		</BrowserChatHost>
	</MemoryRouter>)
	fireEvent.click(screen.getByRole('button', {name: 'Minimize'}))
	fireEvent.click(screen.getByRole('link', {name: 'Home'}))
	expect(screen.getByRole('heading', {name: 'Home screen'})).toBeTruthy()
	expect(unmount).not.toHaveBeenCalled()
	fireEvent.click(screen.getByRole('button', {name: 'Return to voice call'}))
	expect(screen.getByRole('button', {name: 'Minimize'})).toBeTruthy()
	expect(mount).toHaveBeenCalledTimes(1)
	fireEvent.click(screen.getByRole('link', {name: 'Home'}))
	const terminal = {...identity, cause: 'authenticated_peer_end' as const}
	act(() => {
		expect(acceptBrowserVoiceTerminal({...terminal, generation: '3'.repeat(32)})).toBe(false)
		expect(acceptBrowserVoiceTerminal({...terminal, eoa: '0x' + 'b'.repeat(40)})).toBe(false)
		expect(acceptBrowserVoiceTerminal({...terminal, callId: 'd'.repeat(32)})).toBe(false)
		expect(acceptBrowserVoiceTerminal({...terminal, sessionId: '4'.repeat(32)})).toBe(false)
		expect(acceptBrowserVoiceTerminal(terminal)).toBe(true)
		expect(stop).toHaveBeenCalledTimes(1)
		expect(acceptBrowserVoiceTerminal(terminal)).toBe(false)
	})
	expect(screen.queryByRole('button', {name: 'Return to voice call'})).toBeNull()
	await Promise.resolve()
	expect(end).toHaveBeenCalledWith(false)
	expect(events).toEqual(['capture stopped', 'closed', 'end(false)', 'sid forgotten'])
	expect(unmount).toHaveBeenCalledTimes(1)
})

test.each([['local_hangup', true], ['system_hangup', true]] as const)(
	'%s closes the same call and preserves the notification policy', async (cause, notifyPeer) => {
		const {call, stop, end, forget} = start()
		expect(finishBrowserVoiceCall(call, {cause, notifyPeer})).toBe(true)
		expect(stop).toHaveBeenCalledTimes(1)
		await Promise.resolve()
		expect(end).toHaveBeenCalledWith(notifyPeer)
		expect(forget).toHaveBeenCalledTimes(1)
	},
)

test('pagehide cleanup is synchronous and repeated reload notifications do not end twice', () => {
	const call = start()
	closeBrowserVoiceCall('page_reload')
	closeBrowserVoiceCall('page_reload')
	expect(call.events).toEqual(['capture stopped', 'closed', 'end(false)', 'sid forgotten'])
})

test('local hangup stops capture before a pending delivery', async () => {
	const stop = jest.fn()
	const close = jest.fn()
	const end = jest.fn(() => new Promise<void>(() => {}))
	const call = beginBrowserVoiceCall(identity.eoa, {stop, close})!
	attachBrowserVoiceController(call, {end})
	finishBrowserVoiceCall(call, {cause: 'local_hangup', notifyPeer: true})
	expect(stop).toHaveBeenCalledTimes(1)
	expect(close).toHaveBeenCalledTimes(1)
	expect(end).not.toHaveBeenCalled()
	await Promise.resolve()
	expect(end).toHaveBeenCalledWith(true)
})

test('account change disposes the old call and an old generation cannot end its replacement', async () => {
	const previous = start()
	switchBrowserVoiceAccount('0x' + 'b'.repeat(40))
	expect(previous.stop).toHaveBeenCalledTimes(1)
	const next = startWithDifferentGeneration()
	expect(acceptBrowserVoiceTerminal({...identity, cause: 'connection_lost'})).toBe(false)
	expect(next.stop).not.toHaveBeenCalled()
	await Promise.resolve()
	expect(previous.end).toHaveBeenCalledWith(false)
})

function startWithDifferentGeneration() {
	const stop = jest.fn()
	const call = beginBrowserVoiceCall(identity.eoa, {stop, close: jest.fn()})!
	bindBrowserVoiceCall(call, {...identity, generation: '3'.repeat(32)})
	return {stop}
}
