import { conetNodeUrl, pickVoiceV4Nodes } from '../../vendor/conet-chat-sdk/dist/nodes.js'
import { createOfferV4, createAcceptV4, encryptForPeerTemporary } from './voiceV4Flow'
import { browserVoiceEphemeralV4, shellVoiceEphemeralV4 } from './voiceEphemeralV4'
import { retainOutgoingV4, retainIncomingV4, forgetOutgoingV4 } from './voiceV4Inbox'
import { offerV4SchemaOk, type V4Control } from './voiceV4Schema'
import { verifyOfferV4, verifyAcceptV4 } from './voiceV4Verification'
import { V4_RELAY_INTEROP_READY } from './voiceV4Media'
import { cachedWallet } from '@/utils/dialKeyCache'
import { callAllowed } from './callCapability'
import { getCallCapabilityState } from './callCapabilityRuntime'
import { createVoiceSessionKey, type VoiceCallSignal } from '@/utils/voiceCallSession'
import { sendMessage, sendVoiceV4Offer, getOwnMailboxRouteArmor } from '@/services/chat'
import { isCashTreesNativeWebView } from '@/utils/cashTreesNativeNfc'
import { buildVoiceV4Listen } from './voiceV4Relay'
import { relayLabelOfArmor } from './voiceV4RelayKey'
import { classifyAcceptRelays } from './voiceV4RelayCheck'
import { createNativeVoiceV4Offer, nativeV4HostRuntimeReady } from './nativeVoiceV4Handoff'
import { nativeVoiceV4Bridge } from './nativeVoiceV4Bridge'
import { shellPublicEoaOrEmpty } from './nativeIdentityPublic'
import { startWorkerVoiceListen, stopWorkerVoiceListen, forgetWorkerVoiceCall } from './chatWorkerBridge'
import { sendPreconnectCancelOnce } from './preconnectCancelSend'
import type { V4Offer, V4Accept } from './voiceV4Schema'
import type { VoiceCallV4Config, VoiceV4RuntimeChannel, VoiceV4CallIdentity } from '../../vendor/conet-chat-sdk/dist/voice-v4-runtime.js'
import type { V4Channel, V4Pay } from '../../vendor/conet-chat-sdk/dist/voice-v4.js'
import { voicePayText } from '../../vendor/conet-chat-sdk/dist/voice-v3.js'

export type VoiceCallControllerOptions = {
	privateKey: string
	localCallId: string
	peerEoa: string
	peerPgp: string
	peerRoute: string
	allNodes: nodeInfo[]
	/** Shell dial: called once the offer is handed to the native side (the page may re-render then). */
	onOfferHanded?: () => void
	/** The offer was handed to the relay and the call then ended before any accept (once per call). */
	onEndedAfterOffer?: (offer: { callId: string; sessionId: string; expiresAt: number }) => void
	bindBrowserCall?: (identity: VoiceV4CallIdentity) => boolean
	/** F7: the accept's relay keys are not infrastructure node keys. The page ends the bound call as connection_lost. */
	onRelayCheckFailed?: (identity: VoiceV4CallIdentity) => void
	/** Callee setup deadline origin captured when the user's answer intent was authorized. */
	calleeAuthorizedAtMs?: number
}

export type VoiceCallChannel = {
	callId: string
	/** Top-level call session ID; channel sid is distinct. */
	sessionId: string
	/** Peer voice channel locator, once authenticated. */
	peerSessionId?: string
	signal: VoiceCallSignal
	/** The page's own AES key for its frames (the worker re-keys per channel). */
	sessionKey: Uint8Array
}

/**
 * Chat-only voice controller. It owns temporary in-memory channel identity,
 * route-compatible mailbox use, random entry selection, signaling, and teardown.
 * The temporary wallet is never registered on-chain and never persisted.
 */
/** Reconnect listens sign a fresh local pay with an extended notAfter of at most 48 hours. */
export const VOICE_V4_MAX_PAY_LIFETIME_SEC = 48 * 3600
/** 48-hour service limit minus a 300-second clock-skew margin. */
export const VOICE_V4_RECONNECT_PAY_LIFETIME_SEC = 172500
export function reconnectPayNotAfterSec(
	nowMs = Date.now(),
	extendSec = VOICE_V4_RECONNECT_PAY_LIFETIME_SEC,
): number {
	const nowSec = Math.floor(nowMs / 1000)
	const bounded = Math.max(1, Math.min(VOICE_V4_MAX_PAY_LIFETIME_SEC, Math.floor(extendSec)))
	return nowSec + bounded
}

const declinedVoiceOfferKeys = new Set<string>()
const declinedVoiceOfferCallIds = new Set<string>()

export type PeerVoiceMaterial = {
	peerPgp: string
	peerRoute: string
}

export function peerVoiceMaterial(
	chats: Array<{ address?: string; chatData?: { publicArmored?: string; routersArmoreds?: string } }> | undefined,
	peerAddress: string,
): PeerVoiceMaterial {
	const want = peerAddress.trim().toLowerCase()
	const row = (chats || []).find((chat) => (chat.address || '').trim().toLowerCase() === want)
	return {
		peerPgp: String(row?.chatData?.publicArmored || '').trim(),
		peerRoute: String(row?.chatData?.routersArmoreds || '').trim(),
	}
}

/**
 * Decline / timeout / ring / answer must target the *offer caller* (offer.from), never the currently open Chat thread. The key and route
 * are the verified ones of that contact: a local copy that the user has not verified, or a key read that differs from the verified
 * key, gives no material, and then the signal is not sent. The offer's own key and route are never used as a send target.
 */
export async function resolvePeerVoiceMaterialAsync(
	chats: Array<{ address?: string; chatData?: { publicArmored?: string; routersArmoreds?: string; verifiedFingerprint?: string } }> | undefined,
	peerAddress: string,
	privateKey: string,
	// A shell with no page key sends a pre-connect cancel; the host signs it.
	// Replies to busy/declined calls must not change the caller's first-pin state.
	opts?: { hostSigned?: boolean; recordFirstPin?: boolean },
): Promise<PeerVoiceMaterial> {
	const addr = String(peerAddress ?? '').trim()
	const empty: PeerVoiceMaterial = { peerPgp: '', peerRoute: '' }
	if (!addr || (!privateKey && !opts?.hostSigned)) return empty
	const want = addr.toLowerCase()
	const row = (chats || []).find((chat) => (chat.address || '').trim().toLowerCase() === want)
	try {
		const { lookupRecipientRecord } = await import('@/services/chat')
		const { resolveTrustedRoute, recordFirstPinFor } = await import('@/utils/recipientPublicKey')
		const trust = await resolveTrustedRoute({ address: addr, chatData: row?.chatData }, lookupRecipientRecord)
		if (trust.ok) {
			if (opts?.recordFirstPin !== false) recordFirstPinFor(addr, trust)
			return { peerPgp: trust.publicArmored, peerRoute: trust.routersArmoreds }
		}
		return empty
	} catch {
		return empty
	}
}

/**
 * Native Decline and the in-app Decline button share this send.
 * The temporary relay reaches a live ringing page immediately. The chat
 * message is always sent as well, so the caller still ends if that relay
 * session is already gone.
 */
export async function declineIncomingVoiceOffer(
	options: VoiceCallControllerOptions,
	offer: VoiceCallSignal,
	/** `busy`: this device is in another call (the caller plays a busy tone). */
	reason: 'declined' | 'busy' = 'declined',
): Promise<boolean> {
	if (!offer.callId || !offer.sessionId) return false
	const key = `${offer.callId}:${offer.sessionId}`
	if (declinedVoiceOfferKeys.has(key) || (reason === 'declined' && declinedVoiceOfferCallIds.has(offer.callId))) return true
	declinedVoiceOfferKeys.add(key)
	if (reason === 'declined') declinedVoiceOfferCallIds.add(offer.callId)
	const controller = createVoiceCallController(options)
	const sent = await controller.rejectIncoming(offer, reason)
	if (!sent) {
		declinedVoiceOfferKeys.delete(key)
		if (reason === 'declined') declinedVoiceOfferCallIds.delete(offer.callId)
	}
	return sent
}

/**
 * Android unanswered-ring timeout and any later native timeout share this send.
 * Same dual path as Decline: temporary relay when the caller SSE is still up,
 * plus a user-PGP chat message because Telecom can outlive that relay.
 */
export async function timeoutIncomingVoiceOffer(
	options: VoiceCallControllerOptions,
	offer: VoiceCallSignal,
): Promise<boolean> {
	if (!offer.callId || !offer.sessionId) return false
	const key = `${offer.callId}:${offer.sessionId}`
	if (declinedVoiceOfferKeys.has(key)) return true
	declinedVoiceOfferKeys.add(key)
	const controller = createVoiceCallController(options)
	const sent = await controller.timeoutIncoming(offer)
	if (!sent) declinedVoiceOfferKeys.delete(key)
	return sent
}

const ringingSentVoiceOfferKeys = new Set<string>()

/**
 * Wake receipt (`voice_call_ringing_v1`): tell the caller this device is ringing.
 * Browser callee only — inside a native shell the shell sends it, because the
 * shell can ring while this page is not running. Same path as Decline: caller
 * user-PGP, caller mailbox route layer, random entry; NoPush (the caller is
 * dialing in the foreground).
 */
export async function notifyIncomingVoiceRinging(
	options: VoiceCallControllerOptions,
	offer: VoiceCallSignal,
): Promise<boolean> {
	if (!offer.callId || !offer.sessionId || isCashTreesNativeWebView()) return false
	const key = `${offer.callId}:${offer.sessionId}`
	if (ringingSentVoiceOfferKeys.has(key)) return true
	ringingSentVoiceOfferKeys.add(key)
	const controller = createVoiceCallController(options)
	const sent = await controller.ringingIncoming(offer)
	if (!sent) ringingSentVoiceOfferKeys.delete(key)
	return sent
}

export function createVoiceCallController(options: VoiceCallControllerOptions) {
	let activeSessionId: string | null = null
	let activeSessionKey: Uint8Array | null = null
	let activeSignal: VoiceCallSignal | null = null
	let activeAccept: V4Accept | null = null
	/** The caller pre-listen config (own cv/cV listens); the accept attaches the remote to it. */
	let preListen: VoiceCallV4Config | null = null
	let ended = false
	/** F7: the accept's relay keys failed the infrastructure check (the call was ended as connection_lost by onRelayCheckFailed). */
	let relayCheckFailed = false
	// Whether the end that set `ended` notifies the peer. Only a local end (end(true)) echoes the cancel; a peer-first end (end(false)) does not.
	let endWithNotify = false
	const store = browserVoiceEphemeralV4
	const allowedNodes = options.allNodes.filter(node => conetNodeUrl(node.domain))
	const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
	const unknownRemote = (): V4Channel => ({ sid: '', key: '', wk: '', temp: '', tempPgpFpr: '', auth: { from: '', validUntil: 0, sig: '' } })
	/** P1′: this side's own listen pay for one of its channels, signed by its own identity; no offer or accept carries a pay. */
	const selfPayV4 = async (role: 'cv' | 'cV' | 'ev' | 'eV', ch: V4Channel, expiresAt: number): Promise<V4Pay> => {
		const f = { role, temp: ch.temp, notAfter: Math.floor(expiresAt / 1000), maxBytes: 0, maxSeconds: 0 }
		return { ...f, sig: await cachedWallet(options.privateKey).signMessage(voicePayText(f.temp, f.notAfter, f.maxBytes, f.maxSeconds)) }
	}
	const voiceConfig = async (offer: V4Offer, accept: V4Accept | null, role: 'caller' | 'callee', uiKey: Uint8Array, prelisten = false, reconnecting = false, originAtMs?: number): Promise<VoiceCallV4Config> => {
		const ownRoute = getOwnMailboxRouteArmor()
		if (!ownRoute || !options.peerRoute) throw new Error('voice_route_missing')
		const relays = pickVoiceV4Nodes(allowedNodes, ownRoute, options.peerRoute)
		if (!reconnecting && relays.length < 2) throw new Error('voice_relay_missing')
		if (role === 'callee' && !accept) throw new Error('voice_accept_missing')
		if (role === 'caller' && !prelisten && !accept) throw new Error('voice_accept_missing')
		const nowMs = Date.now()
		const setupOriginMs = role === 'caller'
			? offer.createdAt
			: (typeof originAtMs === 'number' && Number.isFinite(originAtMs) ? originAtMs : nowMs)
		const setupDeadline = reconnecting ? nowMs + 60_000 : Math.min(offer.expiresAt, setupOriginMs + 60_000)
		if (!reconnecting && setupDeadline <= nowMs) throw new Error('voice_setup_deadline_expired')
		const payExpiresAt = reconnecting ? reconnectPayNotAfterSec(nowMs) * 1000 : offer.expiresAt
		// P1′: each side authorizes its own listens: the caller cv and cV, the callee ev and eV.
		const self = (role === 'caller' ? offer.from : accept!.from).toLowerCase()
		const peer = (role === 'caller' ? offer.to : offer.from).toLowerCase()
		const own = role === 'caller' ? {voice:offer.cv,video:offer.cV} : {voice:accept!.ev,video:accept!.eV}
		const pay = role === 'caller'
			? {voice:await selfPayV4('cv',offer.cv,payExpiresAt),video:await selfPayV4('cV',offer.cV,payExpiresAt)}
			: {voice:await selfPayV4('ev',accept!.ev,payExpiresAt),video:await selfPayV4('eV',accept!.eV,payExpiresAt)}
		const remote = prelisten ? {voice:unknownRemote(),video:unknownRemote()}
			: role === 'caller' ? {voice:accept!.ev,video:accept!.eV} : {voice:offer.cv,video:offer.cV}
		// R3-P1: each channel's relay is the one its owner announced as a public key; the page turns it into the keyID label the Worker uses.
		const labelOf = async (ch: V4Channel): Promise<string> => {
			const label = await relayLabelOfArmor(ch.relayArmor)
			if (!label) throw new Error('voice_relay_armor_invalid')
			return label
		}
		const withListens = async (ch:V4Channel, authorization:V4Pay):Promise<VoiceV4RuntimeChannel> => {
			const label = await labelOf(ch)
			const announced = [...relays, ...allowedNodes].find(node => node.domain.toLowerCase() === label.toLowerCase())
			if (!announced) throw new Error('voice_relay_missing')
			const listens: VoiceV4RuntimeChannel['listens']={}
			try { listens[announced.domain] = await buildVoiceV4Listen(ch,authorization,self,announced.domain,store,nowMs) }
			catch { /* A missing signature cannot authorize this relay. */ }
			if (!Object.keys(listens).length) throw new Error('voice_listen_sign_failed')
			return {...ch,relay:label,listens}
		}
		const labeled = async (ch: V4Channel): Promise<V4Channel> => prelisten ? ch : {...ch,relay:await labelOf(ch)}
		const cfg: VoiceCallV4Config = {v:4,callId:offer.callId,sessionId:offer.sessionId,
			setupDeadline,role,
			self,peer,uiKey:toB64(uiKey),own:{voice:await withListens(own.voice,pay.voice),video:await withListens(own.video,pay.video)},
			remote:{voice:await labeled(remote.voice),video:await labeled(remote.video)},avoidRoutes:[ownRoute,options.peerRoute],...(prelisten ? {prelisten:true as const} : {})}
		if (!reconnecting && setupDeadline <= Date.now()) throw new Error('voice_setup_deadline_expired')
		return cfg
	}

	/** Caller pre-listen: the own cv and cV listens open before the offer is sent (the caller's own relays and pay). */
	const prelistenCaller = async (offer: V4Offer, uiKey: Uint8Array): Promise<boolean> => {
		let cfg: VoiceCallV4Config
		try { cfg = await voiceConfig(offer, null, 'caller', uiKey, true) } catch { return false }
		preListen = cfg
		// end() releases the session through activeSessionId: a failed send, bind or cancel releases both listens.
		activeSessionId = cfg.own.voice.sid
		try { return await startWorkerVoiceListen(cfg.own.voice.sid, cfg) } catch { return false }
	}

	/** V4 caller prepares its own cv/cV before sending a signed chat offer. */
	const startOutgoing = async (): Promise<VoiceCallChannel | null> => {
		if (ended || !V4_RELAY_INTEROP_READY || !callAllowed(getCallCapabilityState())) return null
		const native=isCashTreesNativeWebView()
		const nativeEoa=native ? shellPublicEoaOrEmpty().toLowerCase() : ''
		if (native && !nativeV4HostRuntimeReady(nativeEoa)) return null
		const ownRoute = getOwnMailboxRouteArmor()
		if (!ownRoute || !options.peerRoute || !options.peerPgp) return null
		if (pickVoiceV4Nodes(allowedNodes, ownRoute, options.peerRoute).length < 2) return null
		let offer: V4Offer | null=null
		if(native) offer=await createNativeVoiceV4Offer(options.peerEoa.toLowerCase(),nativeEoa)
		else {
			// R3-P1: the caller's receiving relays are chosen first; the offer announces their public keys and the pre-listen opens exactly there.
			const picked = pickVoiceV4Nodes(allowedNodes, ownRoute, options.peerRoute)
			try { offer=await createOfferV4(cachedWallet(options.privateKey),options.peerEoa,browserVoiceEphemeralV4,
				{cv:picked[0].armoredPublicKey,cV:picked[1].armoredPublicKey}) }
			catch { return null }
		}
		if (!offer) return null
		if (ended) {
			const ownStore = native ? shellVoiceEphemeralV4 : store
			if (native) nativeVoiceV4Bridge.cancelCaller(offer.callId)
			await Promise.allSettled([offer.cv.sid, offer.cV.sid].map(sid => ownStore.forget({ sid })))
			return null
		}
		activeSignal = offer
		// The browser uiKey is made now (the pre-listen config carries it) and becomes the active key once the offer is sent.
		const uiKey = createVoiceSessionKey()
		if (!native) {
			// Both own listens are ready before the bind, the retain and the send; each later failure releases them through end().
			if (!await prelistenCaller(offer, uiKey) || ended) { await end(false); return null }
			const bound = options.bindBrowserCall?.({
				eoa: offer.from, callId: offer.callId, sessionId: offer.sessionId, generation: offer.cv.sid,
			})
			if (bound === false) { await end(false); return null }
			if (!await retainOutgoingV4(offer, store) || ended) { await end(false); return null }
		}
		const sent = await sendVoiceV4Offer(offer, options.peerPgp, options.peerRoute, ownRoute, allowedNodes,
			native ? '' : options.privateKey)
		if (ended) {
			// The offer reached the relay and the call ended before any accept: report it once, so the caller's page can send
			// the pre-connect cancel (Chat call protocol §5A). A send that did not go out reports nothing.
			if (sent) options.onEndedAfterOffer?.({ callId: offer.callId, sessionId: offer.sessionId, expiresAt: offer.expiresAt })
			return null
		}
		if (!sent) {
			await end(false)
			return null
		}
		options.onOfferHanded?.()
		activeSessionKey = uiKey
		return { callId: offer.callId, sessionId: offer.sessionId, signal: offer, sessionKey: uiKey }
	}

	/**
	 * F7 for a failed relay key check: the nine-key plaintext voice_end_v1 (expiresAt = createdAt + 15 minutes) goes to the peer's main
	 * mailbox once per call, the page ends the bound call as connection_lost, and every own listen and key is released.
	 */
	const failOnRelayCheck = async (offer: V4Offer): Promise<void> => {
		relayCheckFailed = true
		await sendPreconnectCancelOnce({
			offer: { callId: offer.callId, sessionId: offer.sessionId, to: offer.to, expiresAt: offer.expiresAt },
			privateKey: options.privateKey, chats: undefined, nodes: allowedNodes, callRows: null, shell: false,
			send: sendMessage, f7: true,
			resolvePeer: async () => ({ peerPgp: options.peerPgp ?? '', peerRoute: options.peerRoute ?? '' }),
		}).catch(() => false)
		options.onRelayCheckFailed?.({ eoa: offer.from, callId: offer.callId, sessionId: offer.sessionId, generation: offer.cv.sid })
		await end(false)
	}

	/** V4 accept verifies against the retained offer before any media can start. */
	const applyAccept = async (accept: V4Accept | VoiceCallSignal): Promise<{ sessionId: string; peerSessionId: string } | null> => {
		const offer = activeSignal
		if (!V4_RELAY_INTEROP_READY || !offer || !offerV4SchemaOk(offer)) return null
		if (!await verifyAcceptV4(accept, offer) || activeSignal !== offer) return null
		// A1-1 / F7: infrastructure miss → F7. Closed-set (missing relayArmor) is silent — verifyAcceptV4 already drops it; defense in depth.
		const relayOutcome = await classifyAcceptRelays(accept as unknown as V4Accept, undefined, {
			ownMailboxArmor: getOwnMailboxRouteArmor() ?? '',
			peerMailboxArmor: options.peerRoute ?? '',
		})
		if (relayOutcome === 'closed_set') return null
		if (relayOutcome === 'infra_fail') {
			if (activeSignal === offer) await failOnRelayCheck(offer)
			return null
		}
		if (activeSignal !== offer) return null
		try {
			const verified = accept as unknown as V4Accept
			const pre = preListen
			if (ended || !pre || !activeSessionKey) return null
			const [voiceRelay, videoRelay] = await Promise.all([
				relayLabelOfArmor(verified.ev.relayArmor),
				relayLabelOfArmor(verified.eV.relayArmor),
			])
			if (ended || activeSignal !== offer || preListen !== pre || !activeSessionKey || !voiceRelay || !videoRelay) return null
			// The accept supplies only the callee's remote channels and receiving relays; the caller's own listens stay as pre-listened.
			const cfg: VoiceCallV4Config = {v:4,callId:pre.callId,sessionId:pre.sessionId,setupDeadline:pre.setupDeadline,role:pre.role,
				self:pre.self,peer:pre.peer,uiKey:pre.uiKey,own:pre.own,avoidRoutes:pre.avoidRoutes,
				remote:{voice:{...verified.ev,relay:voiceRelay},
					video:{...verified.eV,relay:videoRelay}}}
			if (ended || activeSignal !== offer) return null
			activeAccept=verified
			if (!await startWorkerVoiceListen(cfg.own.voice.sid,cfg) || activeSignal !== offer) return null
			return {sessionId:cfg.own.voice.sid,peerSessionId:verified.ev.sid}
		} catch {return null}
	}

	/** V4 answer remains closed until the Worker and relay speak the same CVC2 bytes. */
	const acceptIncoming = async (offer: VoiceCallSignal, authorizedAtMs?: number): Promise<VoiceCallChannel | null> => {
		const originAtMs = typeof authorizedAtMs === 'number' && Number.isFinite(authorizedAtMs)
			? authorizedAtMs
			: typeof options.calleeAuthorizedAtMs === 'number' && Number.isFinite(options.calleeAuthorizedAtMs)
				? options.calleeAuthorizedAtMs
				: Date.now()
		if (ended || !V4_RELAY_INTEROP_READY || !callAllowed(getCallCapabilityState()) || !offerV4SchemaOk(offer)) return null
		if (!await verifyOfferV4(offer, cachedWallet(options.privateKey).address) || ended) return null
		if (Math.min(offer.expiresAt, originAtMs + 60_000) <= Date.now()) return null
		// S1: native shell owns Accept; do not early-return solely because peerPgp/peerRoute is empty
		// after a verified V4 offer (held first_fetch_pending may fill material before send).
		if (isCashTreesNativeWebView()) return null
		let created: V4Accept | null = null
		try {
			const verified=offer as V4Offer
			// R3-P1: accept carries this callee's receiving relay public keys for ev and eV (node table, uppercase keyID = domain).
			// S1: an empty peerRoute must still reach createAcceptV4; missing relays give empty armors, which
			// createAcceptV4 rejects (voice_relay_armor_missing) and the catch below turns into a null answer.
			const relays=pickVoiceV4Nodes(allowedNodes,getOwnMailboxRouteArmor() ?? "",options.peerRoute ?? "")
			const accept=await createAcceptV4(cachedWallet(options.privateKey),verified,store,
			{ev:relays[0]?.armoredPublicKey ?? "",eV:relays[1]?.armoredPublicKey ?? ""})
			created=accept
			if (ended) throw new Error('voice_answer_cancelled')
			const key=createVoiceSessionKey()
			const cfg=await voiceConfig(verified,accept,'callee',key,false,false,originAtMs)
			if (ended) throw new Error('voice_answer_cancelled')
			activeSignal=verified as VoiceCallSignal
			activeAccept=accept
			activeSessionKey=key
			const bound = options.bindBrowserCall?.({
				eoa: accept.from, callId: verified.callId, sessionId: verified.sessionId, generation: accept.ev.sid,
			})
			if (bound === false) { await end(false); return null }
			activeSessionId=cfg.own.voice.sid
			if (!await retainIncomingV4(verified,accept,store) || ended) throw new Error('voice_answer_cancelled')
			// B6 §5 step 2 / §14.1: the callee's own listens are ready before the accept is sent.
			const opened = !ended && await startWorkerVoiceListen(cfg.own.voice.sid,cfg)
			if (!opened || ended) throw new Error('voice_accept_or_relay_failed')
			const armor=await encryptForPeerTemporary(verified.cv,JSON.stringify(accept))
			if (ended) return null
			const sent=await sendMessage(options.peerPgp,armor,options.privateKey,allowedNodes,
				{recipientRouteArmored:options.peerRoute})
			// The accept is already on the wire; a call ended during that send sends the plaintext pre-connect cancel (§5A), once, through the page's claim.
				if (sent && ended && endWithNotify) await sendPreconnectCancelOnce({
					offer: { callId: verified.callId, sessionId: verified.sessionId, to: verified.from, expiresAt: verified.expiresAt },
					privateKey: options.privateKey, chats: undefined, nodes: allowedNodes, callRows: null, shell: false,
					send: sendMessage,
					resolvePeer: async () => ({ peerPgp: options.peerPgp ?? '', peerRoute: options.peerRoute ?? '' }),
				}).catch(() => false)
				if (!sent || ended) throw new Error('voice_accept_or_relay_failed')
			return {callId:verified.callId,sessionId:cfg.own.voice.sid,peerSessionId:cfg.remote.voice.sid,
				signal:verified as VoiceCallSignal,sessionKey:key}
		} catch {
			forgetOutgoingV4(offer.callId)
			if (activeSessionId) {
				const sid = activeSessionId
				forgetWorkerVoiceCall(sid)
				void stopWorkerVoiceListen(sid,false).catch(() => {})
			}
			if (created) await Promise.all([created.ev.sid,created.eV.sid].map(sid=>store.forget({sid}).catch(()=>{})))
			activeSignal=null;activeAccept=null;activeSessionId=null;activeSessionKey=null
			return null
		}
	}

	const sendProtectedControl = async (offer: VoiceCallSignal, type: V4Control['type'], reason?: V4Control['reason']): Promise<boolean> => {
		if (!V4_RELAY_INTEROP_READY || isCashTreesNativeWebView() || !offerV4SchemaOk(offer) || !options.peerPgp || !options.peerRoute) return false
		const self = cachedWallet(options.privateKey).address.toLowerCase()
		if (!await verifyOfferV4(offer, self)) return false
		const now = Date.now()
		const signal: V4Control = {
			type, proto: 4, callId: offer.callId, sessionId: offer.sessionId,
			from: self, to: offer.from, createdAt: now, expiresAt: offer.expiresAt, timestamp: now,
			...(reason ? { reason } : {}),
		}
		try {
			const armor = await encryptForPeerTemporary(offer.cv, JSON.stringify(signal))
			return await sendMessage(options.peerPgp, armor, options.privateKey, allowedNodes,
				{ beamioNoPush: type === 'voice_call_ringing_v1' || type === 'voice_call_reject_v1', recipientRouteArmored: options.peerRoute })
		} catch {
			return false
		}
	}
	const rejectIncoming = (offer: VoiceCallSignal, reason: 'declined' | 'busy' = 'declined') =>
		sendProtectedControl(offer, 'voice_call_reject_v1', reason)
	const ringingIncoming = (offer: VoiceCallSignal) => sendProtectedControl(offer, 'voice_call_ringing_v1')
	const timeoutIncoming = (offer: VoiceCallSignal) => sendProtectedControl(offer, 'voice_call_timeout_v1', 'timeout')
	// Before verified accept the caller has no authenticated callee temporary PGP key.
	const notifyRingTimeout = async (): Promise<boolean> => false
	const reconnect = async (): Promise<boolean> => {
		if (!activeSignal || !offerV4SchemaOk(activeSignal) || !activeAccept || !activeSessionKey || !activeSessionId) return false
		try {
			const self=isCashTreesNativeWebView()?shellPublicEoaOrEmpty().toLowerCase():cachedWallet(options.privateKey).address.toLowerCase()
			const role=activeSignal.from===self?'caller':'callee'
			const cfg=await voiceConfig(activeSignal as V4Offer,activeAccept,role,activeSessionKey,false,true)
			return !ended && activeSessionId === cfg.own.voice.sid && await startWorkerVoiceListen(activeSessionId,cfg)
		} catch {return false}
	}
	const end = async (notifyPeer = true): Promise<void> => {
		if (ended) return
		ended = true
		endWithNotify = notifyPeer
		const signal = activeSignal
		const accept = activeAccept
		const ownSid=activeSessionId
		activeSignal = null
		activeAccept = null
		activeSessionId = null
		activeSessionKey = null
		preListen = null
		const delivery = ownSid ? stopWorkerVoiceListen(ownSid, notifyPeer) : undefined
		if (ownSid) forgetWorkerVoiceCall(ownSid)
		if (signal && offerV4SchemaOk(signal)) {
			forgetOutgoingV4(signal.callId)
			const native = isCashTreesNativeWebView()
			if (native) nativeVoiceV4Bridge.cancelCaller(signal.callId)
			const ownStore = native ? shellVoiceEphemeralV4 : browserVoiceEphemeralV4
			const self = native ? shellPublicEoaOrEmpty().toLowerCase() : cachedWallet(options.privateKey).address.toLowerCase()
			const own = accept && signal.from !== self ? [accept.ev.sid, accept.eV.sid] : [signal.cv.sid, signal.cV.sid]
			await Promise.allSettled(own.map(sid => ownStore.forget({ sid })))
		}
		await delivery
	}

	return {
		startOutgoing,
		acceptIncoming,
		applyAccept,
		rejectIncoming,
		ringingIncoming,
		timeoutIncoming,
		notifyRingTimeout,
		reconnect,
		end,
		get activeSessionId() { return activeSessionId },
		get activeSessionKey() { return activeSessionKey },
		get relayCheckFailed() { return relayCheckFailed },
	}
}

export type VoiceCallController = ReturnType<typeof createVoiceCallController>
