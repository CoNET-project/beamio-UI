import { IpfsImg } from '@/components/IpfsImg';
import React, { useMemo, useEffect, useRef, useCallback, useState, useSyncExternalStore } from "react"
import { CoNET_Data, setCoNET_Data } from '@/utils/globals'
import {ethers} from 'ethers'
import {
	ChevronRight,
	Menu,
	Pin as PinIcon,
	BellOff,
	ArrowUpRight,
	ArrowDownLeft,
	AlertTriangle
} from "lucide-react"
import { useDaemonContext } from "@/providers/DaemonProvider"
import { useBeamioTagDatabase } from "@/providers/BeamioTagDatabaseProvider"
import { dedupeChatsByAddress, emptySearchResultForAddress, refreshChatRoutes } from '@/services/chat'
import {storeSystemData} from '@/services/beamio'
import { BeamioAddressCapsule } from '@/components/BeamioAddressCapsule'
import { localCallerAvatarDataUri } from '@/utils/callerAvatar'
import {
	claimedVoiceCallerAddress, claimedVoiceCallerTag, findPhoneCallByIds, formatLookedUpBeamioTag,
	INCOMING_VOICE_OFFER_AVAILABLE, isVoiceCallOfferActive, isVoiceCallTerminal, rememberedRingingV4Offers,
	storedVoiceSignal, VOICE_CALL_IDENTITY_WARNING, voiceCallClaimMismatchesKey, voiceCallOfferRingingUntil,
	type VoiceCallSignal,
} from '@/utils/voiceCallSession'
import { normalizeAddressKey } from '@/utils/beamioAddressProfileRegistry'
import { tu } from '@/locale/beamioLocale'
import { chatShareLinkListPreview } from '@/utils/chatShareLinkPreview'
import { chatGenericLinkListPreview } from '@/utils/chatGenericLinkPreview'
import { isCashTreesNativeWebView } from '@/utils/cashTreesNativeNfc'
import { DeliveryHealthBanner } from '@/components/DeliveryHealthBanner'
import { getHistoryListStatus, requestHistoryRetry, subscribeHistoryListStatus } from '@/services/historyListStatus'
import { isShellContext } from '@/services/shellContext'
import { qaLine } from '@/utils/qaLog'

// 注意：不再接受 `list` prop。ChatList 内部直接从 useDaemonContext().profiles[0].chats
// 读取并通过 useMemo 派生 items，避免与 profile.chats 出现两个数据源不一致的风险
// （历史 bug：index.tsx 错传 `list={profiles[0]?.chat}` typo 导致死代码）。
export type ChatListOpenOptions = {
	autoVoiceCallAction: 'accept' | 'reject'
	voiceOffer?: Pick<VoiceCallSignal, 'callId' | 'sessionId'>
}

type ChatListProps = {
  onOpen?: (item: chatData, options?: ChatListOpenOptions) => void
  onDeclineV4?: (offer: VoiceCallSignal) => void
  readOnlyPreview?: boolean
  onEdit?: () => void
  onMenu?: () => void
  title?: string
}

const fmtAddr = (a = "") => ((a && a !== ethers.ZeroAddress) ? `${a.slice(0, 6)}…${a.slice(-4)}` : "")

function fmtListTime(ts?: number) {
  if (!ts) return ""
  const d = new Date(ts)
  if (!isFinite(d.getTime())) return ""

  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfThatDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

  const oneDay = 24 * 60 * 60 * 1000
  const diff = startOfToday - startOfThatDay

  if (diff === 0) {
    return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  }
  if (diff === oneDay) return tu('yesterday')

  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

const getImg = (avatarSeed: string) =>
	`https://api.dicebear.com/8.x/fun-emoji/svg?seed=${encodeURIComponent(avatarSeed).toString()}`

const displayName = (item: searchResult) => {
	const lastname = item?.last_name?.split('\r\n')||[]
	const fullName = `${item?.first_name || ''} ${/^\{/.test(lastname[0]) ? '': lastname[0] || ''}`.trim()
	return fullName || item.username || item.address
}

/** Prefer @beamioTag; never show a raw 42-char address as the primary chat title. */
const formatChatListTitle = (beamio: searchResult | undefined | null, address: string): string => {
	const u = (beamio?.username || '').trim()
	if (u && u !== '未知') return u.startsWith('@') ? u : `@${u}`
	const lastname = beamio?.last_name?.split('\r\n') || []
	const fullName = `${beamio?.first_name || ''} ${/^\{/.test(lastname[0] || '') ? '' : lastname[0] || ''}`.trim()
	if (fullName) return fullName
	return fmtAddr(address)
}

const unknowAcc = (address: string):searchResult => {
	const ret: searchResult = {
		address,
		created_at: 0,
		first_name: '',
		last_name: '',
		follow_count: '',
		follower_count: '',
		username: '未知',
		image: ''
	}
	return ret
}



function tagColor(tag: chatData["tag"]) {
	if (tag === "red") return "bg-rose-500"
	if (tag === "green") return "bg-emerald-500"
	return "bg-[#1652f0]"
}

function Avatar({
	address,
	beamio: beamioProp,
	online = false,
}: {
	address: string
	beamio?: searchResult
	online?: boolean
}) {
	const {beamioUsers, setbBeamioUsers} = useDaemonContext()
	const { resolvePeerSearchResult, ensureProfilesForAddresses } = useBeamioTagDatabase()
	const [fromBeamio, setfromBeamio] = useState<searchResult|undefined> (beamioProp)
	const [userImg, setUserImg] = useState('')

	const avatarSrc = useMemo(() => {
		if (!fromBeamio) return ""
		const img = (fromBeamio.image || "").trim()
		if (img) return img
		const seed = (fromBeamio.username || fromBeamio.address || "beamio").trim()
		return getImg(seed)
	  }, [fromBeamio])

	const findingRef = useRef(false)
	const profileUsername = beamioProp?.username || ""
	const profileImage = (beamioProp?.image || "").trim()
	const tagApiRef = useRef({
		ensureProfilesForAddresses,
		resolvePeerSearchResult,
		beamioUsers,
		setbBeamioUsers,
		beamioProp,
	})
	tagApiRef.current = {
		ensureProfilesForAddresses,
		resolvePeerSearchResult,
		beamioUsers,
		setbBeamioUsers,
		beamioProp,
	}

	useEffect(() => {
		if (!address) return
		let cancelled = false
		const run = async () => {
			if (findingRef.current) return
			findingRef.current = true
			try {
				const api = tagApiRef.current
				const seeded =
					api.beamioProp &&
					(api.beamioProp.address || "").toLowerCase() === address.toLowerCase()
						? api.beamioProp
						: undefined
				if (seeded) {
					setfromBeamio((prev) =>
						prev?.username === seeded.username && (prev?.image || "") === (seeded.image || "")
							? prev
							: seeded,
					)
					const seededImg = (seeded.image || "").trim()
					setUserImg(seededImg || getImg(seeded.username || seeded.address || "beamio"))
				}
				const known = api.resolvePeerSearchResult(address)
				if (!known?.username?.trim()) {
					await api.ensureProfilesForAddresses([address])
				}
				if (cancelled) return
				const latest = tagApiRef.current
				const account =
					latest.resolvePeerSearchResult(address) ??
					latest.beamioUsers.find(n => (n?.address || "").toLowerCase() === address.toLowerCase()) ??
					seeded ??
					unknowAcc(address)
				const setUsers = latest.setbBeamioUsers as unknown as React.Dispatch<React.SetStateAction<searchResult[]>>
				setUsers(prev => {
					const addr = (account.address || "").toLowerCase()
					if (prev.some(u => (u.address || "").toLowerCase() === addr)) return prev
					return [...prev, account]
				})
				setfromBeamio((prev) =>
					prev?.username === account.username && (prev?.image || "") === (account.image || "")
						? prev
						: account,
				)
				const img = (account.image || "").trim()
				setUserImg(img || getImg(account.username || account.address || "beamio"))
			} finally {
				findingRef.current = false
			}
		}
		void run()
		return () => {
			cancelled = true
		}
	}, [address, profileUsername, profileImage])
	return (
		<div className="relative h-12 w-12 flex-shrink-0">
		{avatarSrc ? (
			<IpfsImg
				key={avatarSrc}
				src={avatarSrc}
				alt=""
				className="h-12 w-12 rounded-full object-cover ring-1 ring-black/5"
			/>
		) : (
			<div className="h-12 w-12 rounded-full bg-[linear-gradient(180deg,#9db3d9_0%,#6f88be_100%)] grid place-items-center ring-1 ring-black/5">
			<span className="text-white font-semibold text-[16px] tracking-wide">
				{displayName(fromBeamio||unknowAcc(address))}
			</span>
			
			
			</div>
		)}

		{/* online 点 */}
		{online && (
			<span className="absolute -right-0.5 -bottom-0.5 h-3.5 w-3.5 rounded-full bg-emerald-500 ring-2 ring-white" />
		)}
		</div>
	)
}



type BrowserIncomingChatCallProps = Pick<ChatListProps, 'onOpen' | 'onDeclineV4'> & {
	items?: chatData[]
	currentPeer?: string
}

/** The list card also covers a call to a peer whose thread is not currently open. */
export function BrowserIncomingChatCall({ items, currentPeer, onOpen, onDeclineV4 }: BrowserIncomingChatCallProps) {
	const { profiles } = useDaemonContext()
	const { resolvePeerSearchResult, ensureProfilesForAddresses, searchRemoteAndIngest } = useBeamioTagDatabase()
	const eoa = profiles?.[0]?.keyID || ''
	const browser = !isCashTreesNativeWebView()
	const [browserCallMuted, setBrowserCallMuted] = useState(false)
	const [, setOfferRevision] = useState(0)
	useEffect(() => {
		if (!browser) return
		const refresh = () => setOfferRevision(revision => revision + 1)
		window.addEventListener(INCOMING_VOICE_OFFER_AVAILABLE, refresh)
		refresh()
		return () => window.removeEventListener(INCOMING_VOICE_OFFER_AVAILABLE, refresh)
	}, [browser])

	const threadOffer = browser && currentPeer ? rememberedRingingV4Offers(eoa, currentPeer)[0] : undefined
	const v4Offer = browser && !threadOffer ? rememberedRingingV4Offers(eoa)[0] : undefined
	const timedOffer = threadOffer || v4Offer
	const ringUntil = timedOffer ? voiceCallOfferRingingUntil(timedOffer) : 0
	useEffect(() => {
		if (!ringUntil) return
		const timer = window.setTimeout(() => setOfferRevision(revision => revision + 1), Math.max(0, ringUntil - Date.now()))
		return () => window.clearTimeout(timer)
	}, [ringUntil])

	const browserIncomingCall = (() => {
		if (!browser || threadOffer) return null
		if (v4Offer) {
			const chats = items ?? profiles?.[0]?.chats
			const item = Array.isArray(chats) ? chats.find(chat => chat?.address && normalizeAddressKey(chat.address) === v4Offer.from) : undefined
			return { item, address: v4Offer.from, signal: v4Offer }
		}
		if (currentPeer || !items) return null
		for (const item of items) {
			const last = item.messages?.[item.messages.length - 1]
			const signal = last?.from === 'them' && last.text ? storedVoiceSignal(last) : null
			const phoneCall = signal
				? (profiles?.[0]?.phoneCalls || []).find((row: PhoneCallRecord) =>
					row.callId === signal.callId || row.sessionId === signal.sessionId)
				: null
			const phoneCallTerminal = ['declined', 'busy', 'cancelled', 'ended', 'missed', 'timed_out', 'failed', 'unreachable']
				.includes(String(phoneCall?.status || ''))
			if (
				signal?.type === 'voice_call_offer_v1' && signal.proto !== 4 &&
				!isVoiceCallTerminal(signal) &&
				!phoneCallTerminal &&
				isVoiceCallOfferActive(signal)
			) {
				return { item, address: item.address, signal }
			}
		}
		return null
	})()

	// Incoming card, same as the global incoming window: the caller's tag comes from
	// the tag database, a stranger's from the API; the avatar is drawn locally from it.
	const incomingCallerAddress = String(browserIncomingCall?.address || '').trim().toLowerCase()
	const [incomingTagLookupDone, setIncomingTagLookupDone] = useState('')
	const incomingCallerTag = incomingCallerAddress
		? formatLookedUpBeamioTag(resolvePeerSearchResult(incomingCallerAddress)?.username)
			|| formatLookedUpBeamioTag(browserIncomingCall?.item?.beamio?.username)
		: ''
	useEffect(() => {
		if (!incomingCallerAddress || incomingCallerTag || incomingTagLookupDone === incomingCallerAddress) return
		let cancelled = false
		void (async () => {
			try {
				await ensureProfilesForAddresses([incomingCallerAddress])
				if (!formatLookedUpBeamioTag(resolvePeerSearchResult(incomingCallerAddress)?.username)) {
					await searchRemoteAndIngest(incomingCallerAddress)
				}
			} catch {
				// No tag: the card shows the address capsule only.
			} finally {
				if (!cancelled) setIncomingTagLookupDone(incomingCallerAddress)
			}
		})()
		return () => {
			cancelled = true
		}
	}, [ensureProfilesForAddresses, incomingCallerAddress, incomingCallerTag, incomingTagLookupDone, resolvePeerSearchResult, searchRemoteAndIngest])
	const incomingIdentityWarning = browserIncomingCall
		&& voiceCallClaimMismatchesKey(
			browserIncomingCall.signal,
			incomingCallerAddress,
			incomingCallerTag,
			incomingTagLookupDone === incomingCallerAddress,
		)

	if (!browserIncomingCall) return null
	const openWithAction = (autoVoiceCallAction: ChatListOpenOptions['autoVoiceCallAction']) => {
		const { signal, address, item } = browserIncomingCall
		if (signal.proto !== 4) {
			if (item) onOpen?.(item, { autoVoiceCallAction })
			return
		}
		if (!rememberedRingingV4Offers(eoa, address).includes(signal)) return
		if (autoVoiceCallAction === 'reject') {
			onDeclineV4?.(signal)
			return
		}
		// The caller might be new. Opening a ring never adds a conversation or unread item.
		const peerChat: chatData = item ?? {
			address,
			beamio: resolvePeerSearchResult(address) || emptySearchResultForAddress(address),
			messages: [],
			chatData: { publicArmored: '', routersArmoreds: '', online: false, routePgpKeyID: '' },
			pin: false, hide: false, muted: false, tag: 'grey', unreadCount: 0,
		}
		onOpen?.(peerChat, {
			autoVoiceCallAction,
			voiceOffer: { callId: signal.callId, sessionId: signal.sessionId },
		})
	}
	return (
		<div className="pointer-events-none fixed inset-x-4 top-[max(5rem,calc(env(safe-area-inset-top)+4.5rem))] z-[130] mx-auto max-w-lg">
		  <div className="pointer-events-auto rounded-3xl border border-[#dce2f7] bg-white/95 p-4 shadow-[0_18px_50px_rgba(15,23,42,0.22)] backdrop-blur-xl">
		    <div className="flex items-center gap-3">
		      {/* Drawn locally from the verified tag; a call never fetches an avatar. */}
		      <img
		        src={localCallerAvatarDataUri(incomingCallerTag) || `${process.env.PUBLIC_URL}/beamio-call-mark.png`}
		        alt=""
		        className="h-12 w-12 shrink-0 rounded-full bg-[#e9edff] object-cover ring-2 ring-white"
		      />
		      <div className="min-w-0 flex-1">
		        <p className="truncate text-sm font-bold text-slate-900">{incomingCallerTag || 'Incoming voice call'}</p>
		        {incomingCallerAddress ? (
		          <div className="mt-1">
		            <BeamioAddressCapsule address={browserIncomingCall.address} />
		          </div>
		        ) : null}
		        {incomingIdentityWarning ? (
		          <div className="mt-2">
		            <p className="truncate text-sm font-semibold text-red-600">{claimedVoiceCallerTag(browserIncomingCall.signal) || 'Unknown tag'}</p>
		            {claimedVoiceCallerAddress(browserIncomingCall.signal) ? (
		              <div className="mt-1">
		                <BeamioAddressCapsule
		                  address={claimedVoiceCallerAddress(browserIncomingCall.signal)}
		                  className="border-red-200 bg-red-50 text-red-700"
		                  iconClassName="text-red-400"
		                />
		              </div>
		            ) : null}
		            <p className="mt-1 text-xs font-semibold text-red-600">{VOICE_CALL_IDENTITY_WARNING}</p>
		          </div>
		        ) : null}
		      </div>
		      <button
		        type="button"
		        onClick={() => setBrowserCallMuted((value) => !value)}
		        className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600"
		        aria-pressed={browserCallMuted}
		      >
		        {browserCallMuted ? 'Unmute' : 'Mute'}
		      </button>
		    </div>
		    <div className="mt-3 grid grid-cols-2 gap-2">
		      <button
		        type="button"
		        onClick={() => openWithAction('reject')}
		        className="rounded-full bg-slate-100 px-4 py-2.5 text-sm font-semibold text-slate-700"
		      >
		        Decline
		      </button>
		      <button
		        type="button"
		        onClick={() => openWithAction('accept')}
		        className="rounded-full bg-[#1562f0] px-4 py-2.5 text-sm font-semibold text-white"
		      >
		        Accept
		      </button>
		    </div>
		  </div>
		</div>
	)
}

export default function ChatList({
	title = "",
	onOpen,
	onDeclineV4,
	readOnlyPreview = false,
}: ChatListProps) {
	const { profiles, setProfiles } = useDaemonContext()
	// a shell's list is "loading" until its full history read has settled; only a settled read with no rows is the empty state
	const historyStatus = useSyncExternalStore(subscribeHistoryListStatus, getHistoryListStatus, getHistoryListStatus)
	const { resolvePeerSearchResult, ensureProfilesForAddresses, profileMap } = useBeamioTagDatabase()
	// QA only: the rows the list shows against the rows of the stored record (a list row that is not in the stored record is lost on a restart).
	// Logged when either count changes (the stored count is read at that moment, so a later change is seen too).
	const listRowCount = Array.isArray(profiles?.[0]?.chats) ? profiles[0].chats.length : 0
	const storedRowCount = Array.isArray(CoNET_Data?.profiles?.[0]?.chats) ? CoNET_Data!.profiles![0].chats!.length : -1
	useEffect(() => {
		if (process.env.REACT_APP_QA_BRIDGE_COUNTER === 'true') qaLine('[persist]', `list rows=${listRowCount} stored=${storedRowCount}`)
	}, [listRowCount, storedRowCount])
	const routeRefreshAtRef = useRef(0)
	const tagEnrichAtRef = useRef(0)
	const touchGestureRef = useRef<{
		address: string
		x: number
		y: number
		cancelled: boolean
	} | null>(null)
	const suppressSyntheticClickUntilRef = useRef(0)

	const applyChatDataPatches = useCallback(
		async (patchByAddr: Map<string, NonNullable<chatData["chatData"]>>) => {
			if (patchByAddr.size === 0) return

			const applyPatch = (chats: chatData[]): { next: chatData[]; changed: boolean } => {
				let changed = false
				const next = chats.map(c => {
					const addr = String(c?.address || "").toLowerCase()
					const newCd = patchByAddr.get(addr)
					if (!newCd) return c
					const oldCd = c.chatData
					if (
						oldCd &&
						oldCd.routersArmoreds === newCd.routersArmoreds &&
						oldCd.routePgpKeyID === newCd.routePgpKeyID &&
						oldCd.online === newCd.online &&
						oldCd.publicArmored === newCd.publicArmored
					) {
						return c
					}
					changed = true
					return { ...c, chatData: { ...(oldCd || {}), ...newCd } }
				})
				return { next, changed }
			}

			let appliedToReact = false
			setProfiles(prev => {
				if (!prev?.length) return prev
				const cur = prev[0]
				const chats = Array.isArray(cur?.chats) ? cur.chats : []
				const { next, changed } = applyPatch(chats)
				if (!changed) return prev
				appliedToReact = true
				const nextProfiles = [...prev]
				nextProfiles[0] = { ...cur, chats: next }
				return nextProfiles
			})

			const temp = CoNET_Data
			if (temp?.profiles?.length) {
				const cur = temp.profiles[0]
				const chats = Array.isArray(cur?.chats) ? cur.chats : []
				const { next, changed } = applyPatch(chats)
				if (changed) {
					const nextProfiles = [...temp.profiles]
					nextProfiles[0] = { ...cur, chats: next }
					temp.profiles = nextProfiles
					setCoNET_Data(temp)
					await storeSystemData()
				}
			} else if (appliedToReact) {
				await storeSystemData()
			}
		},
		[setProfiles],
	)

	// 进入 /chat：只刷新链上路由。在线状态读全局 BeamioTag 记录（本地优先，180 秒补网）。
	// ⚠️ 数据竞态：只合并 chatData patch，不得用整表覆盖 messages/unreadCount。
	useEffect(() => {
		const p0 = profiles?.[0]
		if (!p0?.chats?.length || !p0.privateKeyArmor) return
		let cancelled = false
		;(async () => {
			const now = Date.now()
			if (now - routeRefreshAtRef.current > 20_000) {
				routeRefreshAtRef.current = now
				const updated = await refreshChatRoutes({ ...p0 })
				if (cancelled) return
				if (updated?.chats && updated.chats !== p0.chats) {
					const patchByAddr = new Map<string, NonNullable<chatData["chatData"]>>()
					for (const c of updated.chats) {
						const addr = String(c?.address || "").toLowerCase()
						if (!addr || !c?.chatData) continue
						patchByAddr.set(addr, c.chatData)
					}
					await applyChatDataPatches(patchByAddr)
				}
			}
		})()
		return () => {
			cancelled = true
		}
	}, [profiles, setProfiles, applyChatDataPatches])

	const items = useMemo(() => {
		const profile: profile = profiles?.[0]
		if (!profile) return []

		// ✅ profile.chats 可能不是数组，先规范化成 chatData[]
		const list: chatData[] = Array.isArray(profile.chats)
			? profile.chats
			: profile.chats
				? (Object.values(profile.chats as Record<string, unknown>).filter(Boolean) as chatData[])
				: []

		// 过滤：有效、未隐藏、有 address
		const filtered = list.filter(
			x => x && !x.hide && typeof x.address === "string" && x.address.trim().length > 0
		)

		// 与 chat.ts 一致：按 address 去重（小写、每地址只保留一项）
		const deduped = dedupeChatsByAddress(filtered)

		// 排序：置顶优先，再按最后一条消息时间倒序
		const sorted = deduped
			.slice()
			.sort((a, b) => {
				const pa = a.pin ? 1 : 0
				const pb = b.pin ? 1 : 0
				if (pa !== pb) return pb - pa
				const ta = a.messages?.[a.messages.length - 1]?.createdAt ?? a.beamio?.created_at ?? 0
				const tb = b.messages?.[b.messages.length - 1]?.createdAt ?? b.beamio?.created_at ?? 0
				return tb - ta
			})

		return sorted
	}, [profiles])


	// After recover / history restore, chats often only have EOA stubs — hydrate @beamioTag from Tag DB + remote.
	useEffect(() => {
		if (!items.length) return
		const addrs = items
			.map(c => String(c.address || '').trim())
			.filter(a => /^0x[a-fA-F0-9]{40}$/i.test(a))
		if (!addrs.length) return
		const needFetch = addrs.filter(a => {
			const peer = resolvePeerSearchResult(a)
			const u = (peer?.username || '').trim()
			return !u || u === '未知'
		})
		if (!needFetch.length) return
		const now = Date.now()
		if (now - tagEnrichAtRef.current < 8_000) return
		tagEnrichAtRef.current = now
		void ensureProfilesForAddresses(needFetch, { maxPerTick: 28 }).catch(() => {})
	}, [items, ensureProfilesForAddresses, resolvePeerSearchResult, profileMap])

	// Sync Tag DB → chat.beamio so list titles / Avatars keep @tag after refresh.
	useEffect(() => {
		if (!items.length || !profileMap) return
		setProfiles(prev => {
			if (!prev?.length) return prev
			const cur = prev[0]
			const chats = Array.isArray(cur?.chats) ? cur.chats : []
			if (!chats.length) return prev
			let changed = false
			const nextChats = chats.map(c => {
				const addr = String(c?.address || '').trim()
				if (!/^0x[a-fA-F0-9]{40}$/i.test(addr)) return c
				const peer = resolvePeerSearchResult(addr)
				const u = (peer?.username || '').trim()
				if (!u || u === '未知') return c
				const curU = (c.beamio?.username || '').trim()
				if (curU === u || curU === `@${u}` || `@${curU}` === u) {
					const needName =
						(!(c.beamio?.first_name || '').trim() && (peer?.first_name || '').trim()) ||
						(!(c.beamio?.last_name || '').trim() && (peer?.last_name || '').trim())
					if (!needName && (c.beamio?.image || '') === (peer?.image || c.beamio?.image || '')) {
						return c
					}
				}
				changed = true
				return {
					...c,
					beamio: {
						...(c.beamio || {}),
						...peer,
						address: addr,
						username: u.startsWith('@') ? u.slice(1) : u,
					},
				}
			})
			if (!changed) return prev
			const nextProfiles = [...prev]
			nextProfiles[0] = { ...cur, chats: nextChats }
			const temp = CoNET_Data
			if (temp) {
				temp.profiles = nextProfiles
				setCoNET_Data(temp)
			}
			void storeSystemData().catch(() => {})
			return nextProfiles
		})
	}, [items, profileMap, resolvePeerSearchResult, setProfiles])

	


	const openConversation = useCallback((item: chatData) => {
		if (readOnlyPreview) return
		const ps = Array.isArray(profiles) ? profiles : []
		const p0: profile = ps[0]
		const addr = String(item.address || "").toLowerCase()
		let shouldPersistReadState = false

		if (p0 && Array.isArray(p0.chats)) {
			const idx = p0.chats.findIndex(c => String(c?.address || "").toLowerCase() === addr)
			if (idx >= 0) {
				const nextChats = [...p0.chats]
				nextChats[idx] = { ...nextChats[idx], unreadCount: 0, lastReadTs: Date.now() }

				const nextProfiles = [...ps]
				nextProfiles[0] = { ...p0, chats: nextChats }
				setProfiles(nextProfiles)

				const temp = CoNET_Data
				if (temp) {
					temp.profiles = nextProfiles
					setCoNET_Data(temp)
				}
				shouldPersistReadState = true
			}
		}

		// Navigation is the tap's synchronous result. Persistence stays off the critical path.
		onOpen?.(item)

		if (shouldPersistReadState) {
			void storeSystemData().catch(error => {
				console.warn('[ChatList] Failed to persist read state', error)
			})
		}
	}, [onOpen, profiles, readOnlyPreview, setProfiles])

  return (
    <div className="min-h-full min-w-0 bg-[#F1F8ED]">
      <BrowserIncomingChatCall items={items} onOpen={onOpen} onDeclineV4={onDeclineV4} />
      {/* 顶部栏（贴近 iOS 列表页风格；父级已提供 刘海+3.5rem 留白，此处不再重复 safe-area） */}
      <div
        className="sticky top-0 z-20 bg-[#F1F8ED]/90 backdrop-blur-xl"
      >
        {/* <div className="px-4 pt-3 pb-2 flex items-center justify-between">
          <button
            type="button"
            onClick={onEdit}
            className="h-10 px-4 rounded-full bg-slate-100 text-slate-900 text-[18px] font-medium active:scale-[0.98] transition"
          >{tu('edit')}</button>

          <button
            type="button"
            
            className="h-10 w-10 rounded-full bg-slate-100 grid place-items-center active:scale-[0.98] transition"
            aria-label="Menu"
          >
            <Menu className="h-5 w-5 text-slate-800" strokeWidth={2.4} />
          </button>
        </div> */}

        {title ? (
          <div className="px-5 pb-2">
            <div className="text-[28px] font-extrabold text-slate-900">{title}</div>
          </div>
        ) : null}
      </div>

      {/* Android: the phone blocks Beamio's wake-up pushes (deep sleep / restricted / force stop). */}
      <DeliveryHealthBanner />
      {/* 列表 */}
      <div className="px-4 pt-2 pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto w-full max-w-[820px] min-w-0">
          {items.map((it, idx) => {
            const last = it.messages?.[it.messages.length - 1]
			const dir = last ? (last.from === "me" ? "out" : "in") : null
            const timeText = fmtListTime(
				last?.createdAt || it.beamio?.created_at || 0
			)
            const name = formatChatListTitle(
				(() => {
					const fromDb = resolvePeerSearchResult(it.address)
					if (fromDb) return fromDb
					return it.beamio
				})(),
				it.address,
			)
            const listBeamio =
				resolvePeerSearchResult(it.address) || it.beamio || undefined

            const unread = Math.max(0, Number(it.unreadCount || 0))
            const muted = !!it.muted
            const noRoute = !(it.chatData?.routersArmoreds?.trim())

            const isFailed = last?.from === "me" && last?.status === "failed"
            const rawLast = last?.text?.trim() || ""
            const voiceSignal = rawLast ? storedVoiceSignal(last) : null
            const voicePreview = voiceSignal
              ? voiceSignal.type === 'voice_call_offer_v1'
                ? 'Incoming voice call'
                : voiceSignal.type === 'voice_call_accept_v1'
                  ? 'Voice call answered'
                  : voiceSignal.type === 'voice_call_reject_v1'
                    ? 'Voice call declined'
                    : voiceSignal.type === 'voice_call_timeout_v1'
                      ? 'Call timed out'
                      : voiceSignal.type === 'voice_call_ringing_v1'
                        ? 'Voice call'
                        // An incoming call that never rang here shows as missed (see askShellWhichIncomingCallsRang).
                        : (() => {
                            const row = findPhoneCallByIds(profiles?.[0]?.phoneCalls, voiceSignal)
                            return row?.direction === 'incoming' && row.status === 'missed'
                          })()
                          ? 'Missed call'
                          : 'Voice call ended'
              : null
            const sharePreview = !voicePreview && rawLast ? chatShareLinkListPreview(rawLast) : null
            const genericPreview =
              !voicePreview && !sharePreview && rawLast ? chatGenericLinkListPreview(rawLast) : null
            const subtitle = isFailed
              ? "Message Send Failure"
              : voicePreview || sharePreview || genericPreview || rawLast

            return (
              <button
                key={it.address}
                type="button"
				onTouchStart={event => {
					const touch = event.changedTouches[0]
					if (!touch || event.touches.length !== 1) {
						touchGestureRef.current = null
						return
					}
					// WKWebView can defer or drop the synthetic click inside a momentum scroll view.
					// Handle a stationary touch on touchend and suppress its later synthetic click.
					suppressSyntheticClickUntilRef.current = Date.now() + 1_200
					touchGestureRef.current = {
						address: String(it.address || "").toLowerCase(),
						x: touch.clientX,
						y: touch.clientY,
						cancelled: false,
					}
				}}
				onTouchMove={event => {
					const gesture = touchGestureRef.current
					const touch = event.changedTouches[0]
					if (!gesture || !touch) return
					if (
						Math.abs(touch.clientX - gesture.x) > 10 ||
						Math.abs(touch.clientY - gesture.y) > 10
					) {
						gesture.cancelled = true
					}
				}}
				onTouchCancel={() => {
					touchGestureRef.current = null
				}}
				onTouchEnd={event => {
					const gesture = touchGestureRef.current
					touchGestureRef.current = null
					const address = String(it.address || "").toLowerCase()
					if (!gesture || gesture.cancelled || gesture.address !== address) return
					event.preventDefault()
					openConversation(it)
				}}
                onClick={() => {
					if (Date.now() < suppressSyntheticClickUntilRef.current) return
					openConversation(it)
				}}
                className={[
                  "w-full min-w-0 max-w-full touch-manipulation select-none text-left transition-[transform,background-color] duration-150 overflow-hidden",
                  "mb-3 rounded-2xl bg-white shadow-sm",
                  "active:scale-[0.98] active:bg-slate-50/80",
                  noRoute ? "ring-2 ring-amber-400/50" : ""
                ].filter(Boolean).join(" ")}
              >
                <div className="px-4 min-w-0 overflow-hidden">
                  <div className="flex items-center gap-3 py-3.5">
                    <Avatar
						address={it.address}
						beamio={listBeamio}
						online={typeof profileMap[String(it.address || '').toLowerCase()]?.online === 'boolean'
							? !!profileMap[String(it.address || '').toLowerCase()]?.online
							: !!it.chatData?.online}
					/>

                    <div className="min-w-0 flex-1">
                      {/* 第一行：名字 + 时间 + chevron */}
                      <div className="flex items-center gap-2">
                        {/* tag 点 */}
                        <span
						className={[
							"h-2.5 w-2.5 rounded-full flex-shrink-0",
							unread > 0 ? tagColor(it.tag) : "bg-slate-300",
							muted ? "opacity-70" : ""
						].join(" ")}
						/>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <div
							className={[
								"truncate text-[16px] text-slate-900",
								unread > 0
								? "font-black"        // ✅ 未读：更重（iOS 行为）
								: "font-extrabold"    // 已读：正常
							].join(" ")}
							>
							{name}
							</div>

                            {/* ✅ muted 图标（iOS 类似小铃铛斜杠） */}
                            {muted && (
                              <span
                                className="inline-flex items-center text-slate-400 flex-shrink-0"
                                aria-label="Muted"
                                title="Muted"
                              >
                                <BellOff className="h-4 w-4" strokeWidth={2.4} />
                              </span>
                            )}

                            {/* ✅ pin */}
                            {it.pin && (
                              <span className="inline-flex items-center text-slate-400 flex-shrink-0" title="Pinned">
                                <PinIcon className="h-4 w-4" strokeWidth={2.6} />
                              </span>
                            )}

                            {/* ✅ 无路由信息：黄色警告 */}
                            {noRoute && (
                              <span
                                className="inline-flex items-center text-amber-500 flex-shrink-0"
                                aria-label="No route"
                                title="No route info – message may not be delivered"
                              >
                                <AlertTriangle className="h-4 w-4" strokeWidth={2.4} />
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 flex-shrink-0">
                          <span className="text-[12px] text-slate-400">{timeText}</span>
                          <ChevronRight className="h-5 w-5 text-slate-300" strokeWidth={2.6} />
                        </div>
                      </div>

                      {/* 第二行：预览 + 未读 badge */}
                      <div
					className={[
						"min-w-0 flex-1 text-[12px]",
						unread > 0 ? "text-slate-600" : "text-slate-500"
					].join(" ")}
					>
					<div className="flex items-center min-w-0">
						<span className="min-w-0 flex-1 truncate">
						{subtitle || " "}
						</span>

						{/* ✅ 方向箭头：对方(in)=↙，自己(out)=↗ */}
						{dir && (
							<span className="flex-shrink-0 ml-2">
								{dir === "in" ? (
								<ArrowDownLeft className="h-4 w-4 text-[#1652f0]" strokeWidth={2.6} />
								) : (
								<ArrowUpRight className="h-4 w-4 text-slate-300" strokeWidth={2.6} />
								)}
							</span>
						)}
					</div>
					</div>
                    </div>
                  </div>
                </div>
              </button>
            )
          })}

          {historyStatus === 'loading' && (
            <div data-testid="chat-list-loading" role="status" className="px-5 py-3 text-center text-slate-400 text-[14px]">
              {tu('chat.list_loading')}
            </div>
          )}
          {historyStatus === 'error' && (
            <div data-testid="chat-list-history-error" role="alert" className="flex flex-col items-center gap-3 px-5 py-6 text-center text-slate-500 text-[14px]">
              <span>{tu(isShellContext() ? 'chat.list_shell_history_error' : 'chat.list_history_error')}</span>
              <button type="button" onClick={requestHistoryRetry} className="rounded-full bg-[#1652f0] px-4 py-2 text-[13px] font-semibold text-white">
                {tu(isShellContext() ? 'chat.list_shell_history_retry' : 'chat.list_history_retry')}
              </button>
            </div>
          )}
          {!items.length && historyStatus === 'settled' && (
            <div className="px-5 py-10 text-center text-slate-400 text-[14px]">
              No conversations yet
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
