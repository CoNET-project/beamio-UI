import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { getAddress, Wallet } from 'ethers'
import { MemoryRouter } from 'react-router-dom'
import { signOfferV4 } from '../../../../vendor/conet-chat-sdk/dist/voice-v4-offer.js'
import { signVoiceAuth } from '../../../../vendor/conet-chat-sdk/dist/voice-v3.js'
import { verifyOfferV4 } from '@/services/voiceV4Verification'
import type { V4Offer } from '@/services/voiceV4Schema'
import {
	admitIncomingVoiceOffer, exactIncomingVoiceOffer, forgetIncomingVoiceOffer, rememberIncomingVoiceOffer,
	markVoiceCallTerminal, rememberedRingingV4Offers,
} from '@/utils/voiceCallSession'
import ChatList, { BrowserIncomingChatCall } from './ChatList'
import ChatHome from '../index'
import { ShellChatGate } from '@/components/ShellChatUnavailableNotice'
import { setShellChatUiState } from '@/services/shellChatUiState'
import { grantShellChatWarmupPreview, grantShellChatWarmupPreviewForOwner, clearShellChatWarmupPreview } from '@/services/shellChatWarmupPreview'
import { parseIdentityPublicResult } from '@/services/nativeIdentityPublic'
import { resetShellChatStartLoopGuard, startShellChatFromNativeIdentity } from '@/services/shellChatStart'
import { setFirstIdentitySetup } from '@/services/shellFirstIdentitySetup'
import { setShellIdentityPending } from '@/services/shellIdentitySource'
import { readNativeHistoryForWarmup, type NativeChatBridge } from '@/services/nativeConetChatTransport'
import { resetHomeBridgeHandoffForTests, getHomeHandoffGeneration, beginHomeHandoffOperation, setPendingHomeMnemonicHandoff } from '@/services/homeBridgeHandoff'

const mockSetProfiles = jest.fn()
const mockSetBeamioUsers = jest.fn()
const mockStoreSystemData = jest.fn()
const mockInitMessage = jest.fn()
const mockCreateInboundChatSession = jest.fn()
const mockRenderThread = jest.fn()
const mockSetShowFooter = jest.fn()
let mockChatHomeItem: searchResult | null = null
const mockTagDb = {
	resolvePeerSearchResult: () => undefined,
	ensureProfilesForAddresses: async () => undefined,
	searchRemoteAndIngest: async () => undefined,
	profileMap: new Map(),
	resolveTagPlain: () => '',
	avatarImgUrl: () => '',
}
const mockProfile = {
	keyID: getAddress('0xabcdefabcdefabcdefabcdefabcdefabcdefabcd'),
	chats: [] as chatData[],
}

jest.mock('@/providers/DaemonProvider', () => ({
	useDaemonContext: () => ({
		profiles: [mockProfile], setProfiles: mockSetProfiles, beamioUsers: [], setbBeamioUsers: mockSetBeamioUsers,
		chatHomeItem: mockChatHomeItem, setChatHomeItem: (item: searchResult | null) => { mockChatHomeItem = item },
		setShowFooter: mockSetShowFooter,
	}),
}))
jest.mock('@/providers/BeamioTagDatabaseProvider', () => ({ useBeamioTagDatabase: () => mockTagDb }))
jest.mock('@/services/beamioTagWorkerBridge', () => ({}))
jest.mock('@/services/historyListStatus', () => ({ getHistoryListStatus: () => 'loading', requestHistoryRetry: jest.fn(), subscribeHistoryListStatus: () => () => undefined }))
jest.mock('@/services/nativeIdentityPublic', () => ({ ...jest.requireActual('@/services/nativeIdentityPublic'), shellPublicEoaOrEmpty: () => mockProfile.keyID }))
jest.mock('@/services/chat', () => ({
	dedupeChatsByAddress: (chats: chatData[]) => chats,
	emptySearchResultForAddress: (address: string) => ({ address }),
	refreshChatRoutes: jest.fn(),
	initMessage: (...args: unknown[]) => mockInitMessage(...args),
	createInboundChatSession: (...args: unknown[]) => mockCreateInboundChatSession(...args),
}))
jest.mock('../chat', () => ({
	__esModule: true,
	default: (props: unknown) => { mockRenderThread(props); return null },
}))
jest.mock('@/hooks/useScrollCapsuleOpacity', () => ({ useScrollCapsuleOpacity: () => ({}) }))
jest.mock('@/services/beamio', () => ({ storeSystemData: () => mockStoreSystemData() }))
jest.mock('@/components/IpfsImg', () => ({ IpfsImg: () => null }))
jest.mock('@/components/BeamioAddressCapsule', () => ({
	BeamioAddressCapsule: ({ address }: { address: string }) => <span>{address}</span>,
}))
jest.mock('@/components/DeliveryHealthBanner', () => ({ DeliveryHealthBanner: () => null }))
jest.mock('@/locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('openpgp', () => {
	const { TextDecoder, TextEncoder } = require('util')
	const { Buffer } = require('buffer')
	Object.assign(globalThis, { TextDecoder, TextEncoder, Uint8Array: Object.getPrototypeOf(Buffer.prototype).constructor })
	Object.defineProperty(globalThis, 'crypto', { value: require('crypto').webcrypto })
	return jest.requireActual('../../../../node_modules/openpgp/dist/openpgp.min.js')
})

let nextHandle = 0
const handle = () => (++nextHandle).toString(16).padStart(32, 'a')

async function signedOffer(): Promise<V4Offer> {
	const wallet = new Wallet('0x' + '11'.repeat(32))
	const signer = { address: wallet.address, signMessage: (text: string) => wallet.signMessage(text) }
	const createdAt = Date.now()
	const callId = handle()
	const sessionId = handle()
	const expiresAt = createdAt + 90_000
	const base = {
		callId, sessionId, to: mockProfile.keyID.toLowerCase(), createdAt, expiresAt,
		timestamp: createdAt, codec: 'audio/pcm;rate=16000',
	}
	const channel = async (label: 'cv' | 'cV') => {
		const sid = handle()
		const temp = label === 'cv' ? '0x' + '22'.repeat(20) : '0x' + '33'.repeat(20)
		const auth = await signVoiceAuth(signer, {
			callId, sessionId, channel: label, temp, tempPgpFpr: '', validUntil: expiresAt,
		})
		return { sid, key: 'AQ==', wk: 'Ag==', temp, tempPgpFpr: '', auth }
	}
	const cv = await channel('cv')
	const cV = await channel('cV')
	const { from, sig } = await signOfferV4(signer, base, cv, cV)
	return { ...base, type: 'voice_call_offer_v1', proto: 4, cv, cV, from, sig }
}

async function receive(offer: V4Offer) {
	expect(await verifyOfferV4(offer, mockProfile.keyID)).toBe(true)
	expect(admitIncomingVoiceOffer(offer).ok).toBe(true)
	await act(async () => rememberIncomingVoiceOffer(offer))
}

test.each([
	['ended', false],
	['still ringing', true],
] as const)('Home binds a delayed Accept to the selected offer while it is %s', async (_status, selectedStillRings) => {
	const selected = await signedOffer()
	const later = await signedOffer()
	const voiceOffer = { callId: selected.callId, sessionId: selected.sessionId }
	mockChatHomeItem = { address: getAddress(selected.from) } as searchResult
	let resolveThread!: (thread: { address: string; messages: [] }) => void
	const pendingThread = new Promise<{ address: string; messages: [] }>(resolve => { resolveThread = resolve })
	mockInitMessage.mockReturnValueOnce(pendingThread)
	mockCreateInboundChatSession.mockReturnValueOnce(pendingThread)
	try {
		await receive(selected)
		render(<MemoryRouter initialEntries={[{
			pathname: '/chat', state: { autoVoiceCallAction: 'accept', autoVoiceCallOffer: voiceOffer },
		}]}>
			<ChatHome />
		</MemoryRouter>)
		expect(mockInitMessage.mock.calls.length + mockCreateInboundChatSession.mock.calls.length).toBe(1)
		if (!selectedStillRings) await act(async () => markVoiceCallTerminal(selected.callId, selected.sessionId))
		await receive(later)
		const ringing = rememberedRingingV4Offers(mockProfile.keyID, selected.from)
		expect(ringing.includes(later)).toBe(true)
		expect(ringing.includes(selected)).toBe(selectedStillRings)
		await act(async () => resolveThread({ address: selected.from, messages: [] }))
		const forwarded = mockRenderThread.mock.calls.filter(([props]) => props.autoVoiceCallAction === 'accept')
		if (selectedStillRings) {
			expect(forwarded.length).toBeGreaterThan(0)
			expect(forwarded.every(([props]) =>
				props.autoVoiceCallOffer?.callId === selected.callId
				&& props.autoVoiceCallOffer?.sessionId === selected.sessionId)).toBe(true)
		} else {
			expect(forwarded).toHaveLength(0)
		}
		expect(mockInitMessage).not.toHaveBeenCalled()
		expect(mockCreateInboundChatSession).toHaveBeenCalledTimes(1)
		expect(mockProfile.chats).toEqual([])
	} finally {
		await act(async () => {
			forgetIncomingVoiceOffer(selected.callId, selected.sessionId)
			forgetIncomingVoiceOffer(later.callId, later.sessionId)
		})
		mockChatHomeItem = null
	}
})

test('Home preserves the existing no-pair action handoff', async () => {
	const address = '0x' + '22'.repeat(20)
	mockChatHomeItem = { address } as searchResult
	mockInitMessage.mockResolvedValueOnce({ address, messages: [] })
	try {
		await act(async () => render(<MemoryRouter initialEntries={[{
			pathname: '/chat', state: { autoVoiceCallAction: 'accept' },
		}]}>
			<ChatHome />
		</MemoryRouter>))
		expect(mockRenderThread).toHaveBeenCalledWith(expect.objectContaining({
			autoVoiceCallAction: 'accept', autoVoiceCallOffer: undefined,
		}))
		expect(mockCreateInboundChatSession).not.toHaveBeenCalled()
	} finally {
		mockChatHomeItem = null
	}
})

test('warmup preview mounts the real Chat route and loading ChatList before its native read answers', async () => {
	resetHomeBridgeHandoffForTests()
	setShellChatUiState('chat_unavailable', 'warmup_preview_test')
	setFirstIdentitySetup('idle')
	setShellIdentityPending(false)
	const owner = mockProfile.keyID.toLowerCase()
	const handoff = beginHomeHandoffOperation()
	setPendingHomeMnemonicHandoff({ eoa: owner, phrase: 'synthetic one two three four five six seven eight nine ten eleven', tag: 'preview' }, handoff)
	const localPeer = '0x' + '22'.repeat(20)
	mockProfile.chats = [{
		address: localPeer,
		beamio: { address: localPeer, username: 'local-preview-peer' } as searchResult,
		messages: [{ text: 'Local warmup row', from: 'them', createdAt: Date.now() } as ChatMessage],
		chatData: { publicArmored: '', routersArmoreds: '', online: false, routePgpKeyID: '' },
		pin: false, hide: false, muted: false, tag: 'grey', unreadCount: 0,
	}]
	grantShellChatWarmupPreview(owner, getHomeHandoffGeneration())
	let resolveNativeRead!: () => void
	const nativeReadPending = new Promise<void>((resolve) => { resolveNativeRead = resolve })
	function DeferredWarmupHarness() {
		useEffect(() => { void nativeReadPending }, [])
		return <ShellChatGate><MemoryRouter initialEntries={['/chat']}><ChatHome /></MemoryRouter></ShellChatGate>
	}
	try {
		render(<DeferredWarmupHarness />)
		expect(screen.getByTestId('chat-list-loading')).toBeInTheDocument()
		expect(screen.getByText('Local warmup row')).toBeInTheDocument()
		expect(mockRenderThread).not.toHaveBeenCalled()
		fireEvent.click(screen.getByText('Local warmup row').closest('button')!)
		expect(mockRenderThread).not.toHaveBeenCalled()
		await act(async () => resolveNativeRead())
		expect(screen.getByTestId('chat-list-loading')).toBeInTheDocument()
	} finally {
		clearShellChatWarmupPreview()
		setFirstIdentitySetup('idle')
		setShellIdentityPending(false)
		mockProfile.chats = []
		setShellChatUiState('browser_chat', 'warmup_preview_test_cleanup')
		resetHomeBridgeHandoffForTests()
	}
})

test('actual identity parser and shell init accept matching already_exists despite stale setting_up, then mount /chat and issue history RPCs', async () => {
	resetHomeBridgeHandoffForTests()
	resetShellChatStartLoopGuard()
	clearShellChatWarmupPreview()
	const owner = mockProfile.keyID.toLowerCase()
	const generation = getHomeHandoffGeneration()
	const parsed = parseIdentityPublicResult({ eoa: owner, accountKey: `${owner}:default`, pgpReady: false })
	expect(parsed).toMatchObject({ kind: 'ok', eoa: owner, pgpReady: false })
	setShellChatUiState('browser_chat', 'entry_test')
	setFirstIdentitySetup('setting_up')
	setShellIdentityPending(true)
	const retry = jest.fn()
	let previousWindow: unknown
	let originalCustomEvent: typeof CustomEvent
	const onAlreadyExists = (nativeEoa: string) => grantShellChatWarmupPreviewForOwner(nativeEoa, owner, mockProfile.keyID, generation)
	const deps = {
		readIdentity: async () => parsed,
		getNodes: async () => [],
		setAllNodes: jest.fn(), setGossip: jest.fn(), setIdentityPending: jest.fn(), setFirstIdentity: jest.fn(),
		mailboxDomainsFor: () => new Set<string>(), pickEntries: async () => [],
		onListenPlanned: jest.fn(), onController: jest.fn(), startListen: async () => false,
		onLine: jest.fn(), onActivity: jest.fn(), log: jest.fn(), retry,
		readPersistedEoa: () => owner,
		evaluatePgp: async () => ({ kind: 'evaluated' as const, state: 'ok' as const, failureCode: null, offerEntry: false }),
		restorePgp: async () => ({ ok: false as const, code: 'already_exists', failure: null }),
		onAlreadyExists,
		showPgpFailure: jest.fn(), showChatUnavailable: () => setShellChatUiState('chat_unavailable', 'already_exists_terminal'),
		showIdentityPending: jest.fn(),
	}
	try {
		// First start consumes the exact terminal code, captures the profile owner, and grants only its same-generation lease.
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_restored')
		// The next normal identityPublic read is the observed G2 shape: account exists, but no PGP key/route fields are returned.
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('chat_unavailable')
		let sent: Array<Record<string, unknown>> = []
		const bridge: NativeChatBridge = {
			label: 'synthetic shell bridge', eventName: 'cashtreesios',
			postCommand: (command) => { sent.push(command) }, signResponse: () => undefined,
		}
		const target = new EventTarget()
		previousWindow = (globalThis as any).window
		;(globalThis as any).window = Object.assign(target, { setTimeout, clearTimeout })
		originalCustomEvent = globalThis.CustomEvent
		class TestCustomEvent extends Event { detail: unknown; constructor(type: string, init?: { detail?: unknown }) { super(type); this.detail = init?.detail } }
		;(globalThis as any).CustomEvent = TestCustomEvent
		const respond = (reqId: number, result: unknown) => (globalThis as any).window.dispatchEvent(new TestCustomEvent('cashtreesios', { detail: { action: 'chatModuleEvent', event: { type: 'ack', reqId, ok: true, result } } }))
		function RenderRoute() {
			useEffect(() => {
				void readNativeHistoryForWarmup(bridge, () => true)
			}, [])
			return <ShellChatGate><MemoryRouter initialEntries={['/chat']}><ChatHome /></MemoryRouter></ShellChatGate>
		}
		render(<RenderRoute />)
		expect(screen.getByTestId('chat-list-loading')).toBeInTheDocument()
		await waitFor(() => expect(sent.map((item) => item.type)).toEqual(['historyLoad']))
		respond(Number(sent[0].reqId), null)
		await waitFor(() => expect(sent.map((item) => item.type)).toEqual(['historyLoad', 'historyRead']))
		respond(Number(sent[1].reqId), [])
		expect(screen.queryByText(/Setting up/i)).toBeNull()
		expect(mockRenderThread).not.toHaveBeenCalled()
	} finally {
		;(globalThis as any).window = previousWindow
		;(globalThis as any).CustomEvent = originalCustomEvent
		clearShellChatWarmupPreview()
		resetShellChatStartLoopGuard()
		setFirstIdentitySetup('idle')
		setShellIdentityPending(false)
		setShellChatUiState('browser_chat', 'entry_test_cleanup')
		resetHomeBridgeHandoffForTests()
	}
})

test('a verified offer uses checksum account and peer addresses and keeps exact call/session IDs', async () => {
	const offer = await signedOffer()
	try {
		await receive(offer)
		expect(rememberedRingingV4Offers(offer.to).includes(offer)).toBe(true)
		expect(rememberedRingingV4Offers(mockProfile.keyID).includes(offer)).toBe(true)
		expect(rememberedRingingV4Offers(mockProfile.keyID, getAddress(offer.from)).includes(offer)).toBe(true)
		expect(rememberedRingingV4Offers(mockProfile.keyID, mockProfile.keyID)).toHaveLength(0)
		expect(rememberedRingingV4Offers(offer.from)).toHaveLength(0)
		expect(exactIncomingVoiceOffer(offer.callId.toUpperCase(), offer.sessionId)).toBeNull()
		expect(exactIncomingVoiceOffer(offer.callId, offer.sessionId.toUpperCase())).toBeNull()
	} finally {
		forgetIncomingVoiceOffer(offer.callId, offer.sessionId)
	}
})

test('an admitted V4 offer from a stranger can be accepted in ChatList without a chat message', async () => {
	const offer = await signedOffer()
	const onOpen = jest.fn()
	render(<ChatList onOpen={onOpen} />)
	try {
		await receive(offer)
		fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
		expect(onOpen).toHaveBeenCalledWith(
			expect.objectContaining({ address: offer.from, messages: [], unreadCount: 0 }),
			{ autoVoiceCallAction: 'accept', voiceOffer: { callId: offer.callId, sessionId: offer.sessionId } },
		)
		expect(mockProfile.chats).toEqual([])
		expect(mockSetProfiles).not.toHaveBeenCalled()
		expect(mockStoreSystemData).not.toHaveBeenCalled()
	} finally {
		await act(async () => forgetIncomingVoiceOffer(offer.callId, offer.sessionId))
	}
})

test('the other thread offers one fallback and the matching thread owns its own prompt', async () => {
	const offer = await signedOffer()
	const onOpen = jest.fn()
	const onDeclineV4 = jest.fn()
	const renderForPeer = (currentPeer: string) =>
		<BrowserIncomingChatCall onOpen={onOpen} onDeclineV4={onDeclineV4} currentPeer={currentPeer} />
	const { rerender } = render(renderForPeer(mockProfile.keyID))
	try {
		await receive(offer)
		expect(screen.getAllByRole('button', { name: 'Accept' })).toHaveLength(1)
		fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
		expect(onDeclineV4).toHaveBeenCalledWith(offer)
		expect(onOpen).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
		expect(onOpen).toHaveBeenCalledWith(
			expect.objectContaining({ address: offer.from, unreadCount: 0 }),
			{ autoVoiceCallAction: 'accept', voiceOffer: { callId: offer.callId, sessionId: offer.sessionId } },
		)
		rerender(renderForPeer(getAddress(offer.from)))
		expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull()
		rerender(renderForPeer(mockProfile.keyID))
		expect(screen.getByRole('button', { name: 'Accept' })).toBeInTheDocument()
		await act(async () => markVoiceCallTerminal(offer.callId, offer.sessionId))
		expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull()
	} finally {
		await act(async () => forgetIncomingVoiceOffer(offer.callId, offer.sessionId))
	}
})

test('an unadmitted or expired memory entry cannot show a list prompt', async () => {
	jest.useFakeTimers()
	const offer = await signedOffer()
	render(<ChatList />)
	try {
		await act(async () => {
			rememberIncomingVoiceOffer(offer)
			jest.advanceTimersByTime(0)
		})
		expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull()
		forgetIncomingVoiceOffer(offer.callId, offer.sessionId)
		await receive(offer)
		act(() => jest.advanceTimersByTime(0))
		expect(screen.getByRole('button', { name: 'Accept' })).toBeInTheDocument()
		act(() => jest.advanceTimersByTime(75_001))
		expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull()
	} finally {
		forgetIncomingVoiceOffer(offer.callId, offer.sessionId)
		jest.useRealTimers()
	}
})

test('ordinary saved and new message previews survive while the V4 prompt is separate', async () => {
	const offer = await signedOffer()
	const makeChat = (address: string, text: string, createdAt: number): chatData => ({
		address,
		beamio: { address, username: 'preview-peer' } as searchResult,
		messages: [{ text, from: 'them', createdAt } as ChatMessage],
		chatData: { publicArmored: '', routersArmoreds: '', online: false, routePgpKeyID: '' },
		pin: false, hide: false, muted: false, tag: 'grey', unreadCount: 1,
	})
	mockProfile.chats = [
		makeChat(offer.from, 'Recovered ordinary message', offer.createdAt - 86_400_000),
		makeChat('0x' + '22'.repeat(20), 'Fresh ordinary message', offer.createdAt),
	]
	const before = JSON.stringify(mockProfile.chats)
	render(<ChatList />)
	try {
		await receive(offer)
		expect(screen.getByRole('button', { name: 'Accept' })).toBeInTheDocument()
		expect(screen.getByText('Recovered ordinary message')).toBeInTheDocument()
		expect(screen.getByText('Fresh ordinary message')).toBeInTheDocument()
		expect(JSON.stringify(mockProfile.chats)).toBe(before)
	} finally {
		await act(async () => forgetIncomingVoiceOffer(offer.callId, offer.sessionId))
		mockProfile.chats = []
	}
})
