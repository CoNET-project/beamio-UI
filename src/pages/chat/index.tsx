import { deviceCachedBeamioTagFor, homeDisplayLabel } from "@/utils/accountNameGuard"
import { useDaemonContext } from "@/providers/DaemonProvider"
import {
	createInboundChatSession, initMessage, dedupeChatsByAddress
} from '@/services/chat'

import { useEffect, useMemo, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useScrollCapsuleOpacity } from "@/hooks/useScrollCapsuleOpacity"
import Chat from './chat'
import { createDraftWriteQueue } from '@/services/chatDraftStore'

import ChatList, { BrowserIncomingChatCall, type ChatListOpenOptions } from './components/ChatList'
import { rememberedRingingV4Offers, sameCallId, type VoiceCallSignal } from '@/utils/voiceCallSession'
import { normalizeAddressKey } from '@/utils/beamioAddressProfileRegistry'
import { useBeamioTagDatabase } from '@/providers/BeamioTagDatabaseProvider'
import { tu } from '@/locale/beamioLocale'
import { decideMountedAcceptHandoff } from '@/pages/chat/incomingVoiceAcceptGuards'
import { getSigningPrivateKeyArmor } from '@/services/derivedSigningArmor'
import {
	callOwnedElsewhere, isThreadShown, mountedThreadAddresses, nextCallOwner,
	normalizeChatAddress, receivesAutoActions,
} from './chatCallSession'

type ChatRouteLocationState = {
	chatBackToDiscoverMerchantCard?: string
	discoverDetailReturnTo?: string
	autoVoiceCallAction?: 'accept' | 'reject'
	autoVoiceCallOffer?: ChatListOpenOptions['voiceOffer']
} | null

/** Longest wait for a background Decline before the hidden thread is dropped anyway. */
const BACKGROUND_REJECT_MAX_MS = 20_000

const Home = ({ onDeclineV4 }: { onDeclineV4?: (offer: VoiceCallSignal) => void }) => {
	const navigate = useNavigate()
	const location = useLocation()
	const {
		profiles,
		beamio,
		setShowFooter,
		setMessageCount,
		allNodes, chatHomeItem, setChatHomeItem,
  	} = useDaemonContext()
	const { resolveTagPlain, avatarImgUrl } = useBeamioTagDatabase()
	const chatAccount = String(profiles?.[0]?.keyID || '').trim().toLowerCase()
	// one write queue of the draft book per account and page: the chat instances of this page share it. It holds no key (chatDraftStore.ts).
	// It is released after the commit that leaves the account or the page, so the flushes of that commit still queue (StrictMode's re-run keeps it).
	const draftWriteQueue = useMemo(() => createDraftWriteQueue(), [chatAccount])
	useEffect(() => {
		draftWriteQueue.keep()
		return () => draftWriteQueue.releaseSoon()
	}, [draftWriteQueue])
	const currentOwnerRef = useRef(chatAccount)
	currentOwnerRef.current = chatAccount
	const [chatData, setChatData] = useState<chatData> ()
	const [chatDataOwner, setChatDataOwner] = useState('')
	const activeChatData = chatData && chatDataOwner === chatAccount ? chatData : undefined
	const previousOwnerRef = useRef(chatAccount)
	const [autoVoiceCallAction, setAutoVoiceCallAction] = useState<'accept' | 'reject' | null>(null)
	const [autoVoiceCallOffer, setAutoVoiceCallOffer] = useState<ChatListOpenOptions['voiceOffer']>()
	const [handoffVoiceError, setHandoffVoiceError] = useState<string | null>(null)
	// Live call owner: the thread whose mounted Chat hosts the call, with its data.
	// Kept apart from the browsed thread (chatData) so opening another chat never moves the call.
	// The host is bound to the account that started the call. After an account switch or clear,
	// a host from the old account is treated as absent, so it is no longer mounted.
	const [callHost, setCallHost] = useState<{ owner: string; data: chatData; account: string } | null>(null)
	const liveCallHost = callHost && callHost.account === chatAccount ? callHost : null
	const callOwner = liveCallHost?.owner ?? null
	const callHostData = liveCallHost?.data
	const voiceCallActive = callOwner !== null
	const reportCallState = (item: chatData, active: boolean) => {
		setCallHost(prev => {
			const live = prev && prev.account === chatAccount ? prev : null
			const owner = nextCallOwner(live?.owner ?? null, item.address, active)
			if (owner === null) return null
			if (live?.owner === owner) return live
			return { owner, data: item, account: chatAccount }
		})
	}
	// Decline from the list's incoming card: the thread mounts hidden only to send
	// the reject, so the caller's conversation never opens.
	const [backgroundReject, setBackgroundReject] = useState(false)
	const [threadHidden, setThreadHidden] = useState(false)
	const [privateKey, setPrivate] = useState('')
	const didInitRef = useRef(false)
	useEffect(() => {
		if (previousOwnerRef.current === chatAccount) return
		previousOwnerRef.current = chatAccount
		setChatData(undefined)
		setChatDataOwner('')
		setAutoVoiceCallAction(null)
		setAutoVoiceCallOffer(undefined)
		setThreadHidden(false)
		setBackgroundReject(false)
		setCallHost(null)
		setPrivate(getSigningPrivateKeyArmor(profiles?.[0]))
	}, [chatAccount, profiles])
	const {
		onScroll: onCapsuleScroll,
		setRef: setScrollRef,
		setLayerRef: setChatCapsuleLayerRef,
	} = useScrollCapsuleOpacity(!chatData || threadHidden)
	const ownEoa = profiles?.[0]?.keyID?.trim() ?? ''
	// The signed-in tag lives on the wallet profile. The tag database is only a
	// lookup for other addresses and is empty until that address has been searched.
	const accountTag = (beamio?.accountName ?? '').trim().replace(/^@+/, '')
	const resolvedOwnTag = resolveTagPlain(ownEoa).replace(/^@+/, '')
	const plainTag = accountTag || resolvedOwnTag
	// no name known for this account: the device cache for this EOA, then the short address (never a fixed name)
	const ownTag = homeDisplayLabel(plainTag || deviceCachedBeamioTagFor(ownEoa), ownEoa)
	const profileImage = beamio?.image != null ? String(beamio.image).trim() : ''
	const ownAvatar = profileImage || avatarImgUrl(plainTag || undefined, ownEoa)



	// 初始化：设置 profile、显示 footer
	useEffect(() => {
		const profile: profile | undefined = profiles?.[0]
		if (!profile) return
		if (didInitRef.current) return
		didInitRef.current = true
		setPrivate(getSigningPrivateKeyArmor(profile))
	}, [profiles])

	useEffect(() => {
		if (location.pathname.toLowerCase() !== '/chat' || chatData) return
		setShowFooter(true)
	}, [chatData, location.pathname, setShowFooter])

	useEffect(() => {
		if (voiceCallActive || !threadHidden) return
		setThreadHidden(false)
		setChatData(undefined)
		setChatDataOwner('')
		setShowFooter(true)
	}, [setShowFooter, threadHidden, voiceCallActive])

	// 从全局 Search 选中用户后：chatHomeItem 由 App 设置并 navigate('/chat')，此处统一处理
	useEffect(() => {
		const profile: profile | undefined = profiles?.[0]
		if (!profile || !chatHomeItem) return
		selectedItemProcess(chatHomeItem)
		setChatHomeItem(null)
	}, [chatHomeItem])

	const selectedItemProcess = async (item11: searchResult) => {
		const profile: profile = profiles?.[0]
		if (!profile) return
		const owner = String(profile.keyID || '').trim().toLowerCase()
		const { autoVoiceCallAction: routeAction, autoVoiceCallOffer: routeOffer, ...restOfState } =
			(location.state as ChatRouteLocationState) ?? {}
		const chatAlreadyOpen = !!(chatData?.address && chatDataOwner === owner)
		const peer = normalizeAddressKey(item11.address)
		const offerStillRinging = (offer: NonNullable<typeof routeOffer>) =>
			rememberedRingingV4Offers(profile.keyID, item11.address).some(
				(candidate) =>
					sameCallId(candidate.callId, offer.callId) && sameCallId(candidate.sessionId, offer.sessionId),
			)

		// S2 latent: Chat already mounted — still hand off Accept (same peer) or open the caller's thread.
		if (chatAlreadyOpen) {
			const handoff = decideMountedAcceptHandoff({
				chatAlreadyOpen: true,
				hasAcceptAction: routeAction === 'accept',
				hasOffer: !!routeOffer,
				samePeer: normalizeAddressKey(chatData!.address) === peer,
				offerStillRinging: routeOffer ? offerStillRinging(routeOffer) : false,
			})
			if (handoff.kind === 'noop') return
			if (handoff.kind === 'inline_held' || handoff.kind === 'forward_accept') {
				navigate(location.pathname, { replace: true, state: restOfState })
				if (handoff.kind === 'inline_held') {
					setHandoffVoiceError(tu('call.held.answer'))
					return
				}
				setAutoVoiceCallAction('accept')
				setAutoVoiceCallOffer(routeOffer)
				setThreadHidden(false)
				setShowFooter(false)
				return
			}
			// open_other_peer: fall through and open that peer's thread.
		}

		let thread: chatData | null
		if (routeOffer) {
			// The portal action is a one-time handoff, including when its offer has already ended.
			navigate(location.pathname, { replace: true, state: restOfState })
			const chats = Array.isArray(profile.chats) ? profile.chats : []
			const openPeerThread = async (): Promise<chatData | null> =>
				chats.find((chat) => chat?.address && normalizeAddressKey(chat.address) === peer)
				?? await createInboundChatSession(item11.address, getSigningPrivateKeyArmor(profile), item11, { skipKeyFetch: true })

			if (!offerStillRinging(routeOffer)) {
				// S2 latent: offer ended before handoff — open thread and show existing inline alert.
				thread = await openPeerThread()
				if (thread && currentOwnerRef.current === owner) {
					setAutoVoiceCallAction(null)
					setAutoVoiceCallOffer(undefined)
					setChatData({ ...thread })
					setChatDataOwner(owner)
					setShowFooter(false)
					setHandoffVoiceError(tu('call.held.answer'))
				}
				return
			}
			thread = await openPeerThread()
			if (!offerStillRinging(routeOffer)) {
				if (thread && currentOwnerRef.current === owner) {
					setAutoVoiceCallAction(null)
					setAutoVoiceCallOffer(undefined)
					setChatData({ ...thread })
					setChatDataOwner(owner)
					setShowFooter(false)
					setHandoffVoiceError(tu('call.held.answer'))
				}
				return
			}
		} else {
			thread = await initMessage(profile, item11)
		}
		if (!thread) return
		if (currentOwnerRef.current !== owner) return

		setAutoVoiceCallAction(routeAction ?? null)
		setAutoVoiceCallOffer(routeOffer)
		setChatData({ ...thread })
		setChatDataOwner(owner)
		setShowFooter(false)
	}

	// The hidden thread has sent its Decline (or gave up): drop it; the list stays.
	const finishBackgroundReject = () => {
		if (!backgroundReject) return
		setBackgroundReject(false)
		setAutoVoiceCallAction(null)
		setAutoVoiceCallOffer(undefined)
		setChatData(undefined)
		setChatDataOwner('')
		setShowFooter(true)
	}
	const finishBackgroundRejectRef = useRef(finishBackgroundReject)
	finishBackgroundRejectRef.current = finishBackgroundReject
	const onBackgroundRejectDone = useRef(() => finishBackgroundRejectRef.current()).current

	useEffect(() => {
		if (!backgroundReject) return
		const timer = window.setTimeout(() => finishBackgroundRejectRef.current(), BACKGROUND_REJECT_MAX_MS)
		return () => window.clearTimeout(timer)
	}, [backgroundReject])

	// Chat instances to keep mounted: the call host (hidden while browsing another chat)
	// and the browsed thread. Each keeps its own key, so neither remounts on switching.
	const browsedAddr = activeChatData ? normalizeChatAddress(activeChatData.address) : null
	const threadInstances = mountedThreadAddresses(callOwner, browsedAddr).flatMap(addr => {
		const item = addr === browsedAddr ? activeChatData : callHostData
		if (!item) return []
		return [{
			item,
			shown: isThreadShown(addr, browsedAddr, threadHidden, backgroundReject),
			browsing: receivesAutoActions(item.address, browsedAddr),
		}]
	})

	const openChat = (item: chatData, options?: ChatListOpenOptions) => {
		// The call's own thread: show it again. Its host stays mounted and keeps the call.
		// Any other thread opens normally; the call is not moved or re-targeted.
		if (callOwner !== null && normalizeChatAddress(item.address) === callOwner) {
			setChatData(item)
			setChatDataOwner(chatAccount)
			setAutoVoiceCallAction(null)
			setAutoVoiceCallOffer(undefined)
			setThreadHidden(false)
			setBackgroundReject(false)
			setShowFooter(false)
			return
		}
		// User picked another thread from the list — drop Discover return target.
		const state = location.state as ChatRouteLocationState
		if (state?.chatBackToDiscoverMerchantCard) {
			navigate(location.pathname, { replace: true, state: {} })
		}
		setAutoVoiceCallAction(options?.autoVoiceCallAction ?? null)
		setAutoVoiceCallOffer(options?.voiceOffer)
		setChatData(item)
		setChatDataOwner(chatAccount)
		setThreadHidden(false)
		if (options?.autoVoiceCallAction === 'reject') {
			setBackgroundReject(true)
			return
		}
		setBackgroundReject(false)
		setShowFooter(false)
	}

  return (
		<div className="w-full h-full min-h-0 h-screen bg-[#F1F8ED] overflow-hidden relative flex flex-col pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
		{/* ✅ 当没选中聊天对象时：固定胶囊 + ChatList。通话进行中返回列表时仍保留会话，避免卸掉通话。 */}
		{(!activeChatData || threadHidden || backgroundReject) && (
			<>
				{/* 与 Home / Wallet / Discover：Footer 同款图标 + 胶囊样式，随滚动渐隐 */}
				<div
					ref={setChatCapsuleLayerRef}
					className="fixed left-4 right-4 z-40 flex items-center justify-start transition-opacity duration-300"
					style={{
						top: 'max(1rem, env(safe-area-inset-top, 0px))',
					}}
					aria-hidden
				>
					<div className="flex items-center gap-2.5 rounded-full border border-slate-100/90 bg-white py-2 pl-2 pr-4 shadow-[0_4px_24px_rgba(15,23,42,0.08)] dark:border-slate-700/80 dark:bg-slate-800">
						<img
							src={ownAvatar}
							alt=""
							className="h-10 w-10 shrink-0 rounded-full object-cover"
						/>
						<span className="max-w-[12rem] truncate text-[15px] font-bold tracking-tight text-[#0F172A] dark:text-slate-100">
							{ownTag.startsWith('@') ? ownTag : `@${ownTag}`}
						</span>
					</div>
				</div>

				{/* 滚动容器：与 Home / Wallet 一致 */}
				<div
					ref={setScrollRef}
					onScroll={onCapsuleScroll}
					className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden bg-[#F1F8ED] pb-[env(safe-area-inset-bottom)]"
					style={{ WebkitOverflowScrolling: 'touch', flex: '1 1 0%', minHeight: 0 }}
				>
					<div
						className="shrink-0"
						style={{ minHeight: 'calc(max(1rem, env(safe-area-inset-top, 0px)) + 5rem)' }}
					/>
					<ChatList
						title="Chat"
						onOpen={openChat}
						onDeclineV4={onDeclineV4}
					/>
				</div>
			</>
		)}

		{activeChatData && !threadHidden && !backgroundReject && (
			<BrowserIncomingChatCall currentPeer={activeChatData.address} onOpen={openChat} onDeclineV4={onDeclineV4} />
		)}
		{/* ✅ 选中后：Chat 全屏浮层 */}
		{threadInstances.map(({ item, shown, browsing }) => (
			<div key={normalizeChatAddress(item.address)} className={shown ? 'contents' : 'hidden'} aria-hidden={!shown}>
			<Chat
				onBack={() => {
					if (voiceCallActive) {
						setThreadHidden(true)
						setShowFooter(true)
						return
					}
					const state = location.state as ChatRouteLocationState
					setAutoVoiceCallAction(null)
					setAutoVoiceCallOffer(undefined)
					const backCard = state?.chatBackToDiscoverMerchantCard?.trim() ?? ''
					const returnTo = state?.discoverDetailReturnTo?.trim()
					setChatData(undefined)
					setChatDataOwner('')
					setMessageCount(0)
					if (backCard) {
						navigate('/discover', {
							replace: true,
							state: {
								openDiscoverMerchantCard: backCard,
								...(returnTo && returnTo.startsWith('/')
									? { discoverDetailReturnTo: returnTo }
									: {}),
							},
						})
						return
					}
					setShowFooter(true)
				}}
				onVoiceCallActive={active => reportCallState(item, active)}
				onShowThread={() => {
					// Restore from the call host shows that host's thread again.
					setChatData(item)
					setChatDataOwner(chatAccount)
					setThreadHidden(false)
					setShowFooter(false)
				}}
				threadHidden={threadHidden}
				chatData={item}
				voiceCallOwnedElsewhere={callOwnedElsewhere(item.address, callOwner)}
				hiddenInstance={!shown}
				draftWriteQueue={draftWriteQueue}
				allNodes={allNodes}
				privateKey={privateKey}
				autoVoiceCallAction={browsing ? autoVoiceCallAction : null}
				autoVoiceCallOffer={browsing ? autoVoiceCallOffer : undefined}
				onAutoVoiceCallActionHandled={() => {
					setAutoVoiceCallAction(null)
					setAutoVoiceCallOffer(undefined)
				}}
				onAutoVoiceRejectDone={browsing ? onBackgroundRejectDone : undefined}
				handoffVoiceError={browsing ? handoffVoiceError : null}
				onHandoffVoiceErrorConsumed={() => setHandoffVoiceError(null)}
			/>
			</div>
		))}
		</div>
	)
}

export default Home
