import { finishVoiceCallLocally } from '@/services/voiceCallTeardown'
import { pendingBrowserV4Accept, VOICE_V4_SIGNAL_AVAILABLE } from '@/services/voiceV4Inbox'
import { V4_RELAY_INTEROP_READY } from '@/services/voiceV4Media'
import { VoiceRxReorderBuffer, VoiceRxSerialQueue } from '@/services/voiceRxReorder'
import { nativeV4DialPayload, nativeV4HostRuntimeReady } from '@/services/nativeVoiceV4Handoff'
import { nativeVoiceV4Bridge } from '@/services/nativeVoiceV4Bridge'
import { onShellPublicEoaChange, shellPublicEoaOrEmpty } from '@/services/nativeIdentityPublic'
import type { V4Offer } from '@/services/voiceV4Schema'
import { buildVoiceMediaCapsV1, parseVoiceMediaCapsV1, parseVoiceVideoCodecsV1 } from '@/services/voiceMediaCapsV1'
import { resolveRecipientForSend, recordFirstPinFor, isHeldRouteCode, resolveTrustedRoute, decideTrustedRoute, refreshRecipient, sendWithFreshRoute, sendViaCachedRoute, sendWithPinnedRoute, type HeldKey, RECIPIENT_REFRESH_PERIOD_MS, RECIPIENT_ROUTE_RETRY_DELAYS_MS } from "@/utils/recipientPublicKey"
import { chatHeldBannerText, chatHeldLabelText, callHeldText, sendFailedDetailText } from "@/services/recipientCopy"
import { formatFingerprintForCompare, readStoredKeyFingerprint, storedKeyFingerprint } from "@/utils/pgpFingerprint"
import { oneTimeVerifyPromptDue } from "@/services/verifyPrompt"
import React, { useEffect, useMemo, useRef, useState, useLayoutEffect, useCallback, startTransition, useSyncExternalStore } from "react"
import { getChatAccessState, subscribeChatAccess } from '@/services/passcode/chatAccessGuard'
import { SHELL_SESSION_KEY_CLEARED_EVENT, shellSessionEoa, shellSessionPrivateKeyFor } from '@/services/shellSessionSigner'
import { isShellContext } from '@/services/shellContext'
import { getSigningPrivateKeyArmor } from '@/services/derivedSigningArmor'
import { pickVoiceSigningArmor } from '@/services/voiceSendSigningKey'
import { beginRecordingSession, type RecordingOwner, type RecordingSession, type RecorderLike, type StreamLike } from '@/services/voiceRecorderSession'
import { clickMatchesPress, createPressRecord, createVoiceSendGate, voiceComposerMode, voiceSendFailureText, VOICE_SEND_FAILED_TEXT, type VoiceComposerMode } from './voiceComposerAction'
import { getCashTreesAppLifecyclePhase } from '@/utils/cashTreesAppLifecycle'
import { incomingCancelApplies, nativeV4ActiveKeyIsCall, preconnectCancelDue, preconnectCancelTerminalDecision, sendBrowserPreAnswerCancel, sendPreconnectCancelOnce } from '@/services/preconnectCancelSend'
import { probeHasSigner } from '@/services/mailboxProbeSigning'
import { CHAT_WINDOW_INITIAL, anchoredScrollTop, hiddenCount, nextWindowCount, shouldExpandWindow, viewportForScroller, windowTail } from "@/utils/chatWindow"
import { shortAddressLabel } from "@/utils/accountNameGuard"
import { flushSync } from "react-dom"
import { BeamioAddressCapsule } from '@/components/BeamioAddressCapsule'
import { localCallerAvatarDataUri } from '@/utils/callerAvatar'
import { chatComposerAutofillProps } from '@/utils/chatComposerAutofill'
import { useLocation, useNavigate } from "react-router-dom"
import { CoNET_Data, setCoNET_Data } from '@/utils/globals'
import { motion, AnimatePresence } from "framer-motion"
import { ethers } from "ethers"
import { GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf"
import { checkSign, emitReactionAsNewMessage, createMembershipActivatedCard, sendVoiceCallOffer } from '@/services/chat'
import { chatsKeptForAccount } from '@/services/entrySeed'
import { backfillChatMessagesToHistory, mergeHistoryEntriesIntoMessages, mirrorChatMessageToHistory, mirrorChatMessageToHistoryAck, mirrorVerifiedHeldSend } from '@/services/chatHistoryMirror'
import { libraryHoldsForClient, readLibraryStateBounded, senderCopyDurable } from '@/services/senderCopy'
import { remoteUnsentInboundSendIds, subscribeUnsavedInbound, unsavedInboundSendIds } from '@/services/inboundDurable'
import { LIBRARY_BACKUP_NOTICE_CHECK_MS, LIBRARY_BACKUP_NOTICE_COPY_KEY, backupPendingSendIds } from '@/services/libraryBackupNotice'
import { libraryPersistModeFor, noteLibraryEvidence } from '@/services/chatLocalPurge'
import { ensureLibraryEvidenceRetry } from '@/services/chatLocalMigration'
import { createNodeWaiter, type NodeWaiter } from '@/services/nodeWait'
import { mayCleanChatDocs } from '@/services/sendQueueCodec'
import { createChatDocStores } from '@/services/chatDocStores'
import { type ReceiptStore } from '@/services/receiptEvidence'
import { applyDeliveredMarks, type DeliveredStore } from '@/services/deliveredMarks'
import { MAX_UNKNOWN_STATE_RETRIES, UNKNOWN_STATE_RETRY_MS, awaitBounded, awaitChatPreheat, chatPreheatState, isMigratedState, preheatWaitPlan, resolveLibraryState, unknownStateRetryOf } from '@/services/chatPreheat'
import { nextPeerChatData, routeFieldsDiffer, applyPeerRouteToRows, pinnedChatDataForOpenChat, FIRST_PIN_APPLIED_EVENT, type FirstPinAppliedDetail } from '@/services/peerRouteRecord'
import { IpfsImg } from '@/components/IpfsImg'
import {
	acceptBrowserVoiceTerminal, beginBrowserVoiceCall, bindBrowserVoiceCall, attachBrowserVoiceController, finishBrowserVoiceCall,
	hasBrowserVoiceCall, isBrowserVoiceCallActive, isBrowserVoiceCallLeaseActive, setBrowserVoiceWindow, subscribeBrowserVoiceCall, type BrowserCallEnd, type BrowserVoiceCall,
} from '@/services/browserVoiceCallLifecycle'
import { browserVoiceAccessGeneration } from '@/services/browserVoiceAccess'
import {
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Info,
  Phone,
  PhoneOff,
  Video,
  CheckCheck,
  Plus,
  Mic,
  MicOff,
  VideoOff,
  AlertTriangle,
  Camera,
  ImageIcon,
  Clock,
  BarChart3,
  Sticker,
  DollarSign,
  Gift,
  MoreHorizontal,
  Copy,
  Loader2,
  CheckCircle2,
  Play,
  Pause,
  Volume2,
  VolumeX,
  Download,
  ZoomIn,
  ZoomOut,
  Gauge,
  Check,
  FileText,
  ExternalLink,
  X,
  CornerUpLeft,
  Trash2,
  Paperclip,
  UserRound,
  Wallet,
} from "lucide-react"
import { ChatHeaderIOS } from "./components/ChatHeaderIOS"
import BeamioContactProfilePreview from "@/components/Home/BeamioContactProfilePreview"
import { useScrollCapsuleOpacity } from "@/hooks/useScrollCapsuleOpacity"
import { useVisualViewportFrame } from "@/hooks/useVisualViewportFrame"
import { isRecipientReadError } from "@/services/recipientRecord"
import {
	initBeamioPGPKeys,
	getKeysFromCoNETPGPSC,
	lookupRecipientRecord,
	sendMessage,
	makeMessage,
	loadPresenceNodeTable,
	refreshChatMailboxPresence,
	refreshPeerNativeWakeable,
	alignLiveGossipRouteToChain,
	mailboxAlignErrorMessage,
	askShellChatStartForSend,
	offerContactRoute,
	type PresenceProbeOptions,
	type PresenceRoundNodes,
	type SendArmorContext,
	type SendReceipt,
} from '@/services/chat'
import { isBrowserInfraNodeSessionRevoked } from '@/services/infraNodeTable'
import { accountEoaFor } from '@/services/gossipAckSign'
import { VAULT_LOCKED_EVENT } from '@/services/walletVaultEvents'
import { SHELL_ENTRY_RESET_EVENT } from '@/services/shellEntryReset'
import { BEAMIO_WALLET_READY_EVENT } from '@/utils/beamioWalletReadyEvent'
import { nativeDialerCancelOutcome } from '@/utils/dialerCancelHandoff'
import {
	claimChatOnlineQuery,
	releaseChatOnlineQuery,
	rememberPeerOnline,
	rememberPeerNativeWakeable,
} from '@/services/beamioTagMailboxRefresh'
import { startNetworkAwareLoop } from '@/services/chatNetworkGate'
import { capsSenderFor, type CapsOwner } from '@/services/voiceCapsSender'
import { Bv01VideoDownlink, Bv01VideoUplink, currentLocalVideoCaps, isBv01Plain, negotiateVideoSend, setBv01Fallback, startBv01Probe } from '@/services/voiceBv01Video'
import {
	startWorkerVoiceListen,
	stopWorkerVoiceListen,
	sendWorkerVoiceFrame,
	enableWorkerVoiceAudioPath,
	sendWorkerVoiceCaps,
	sendWorkerVoicePcm,
	pullWorkerVoicePcm,
	onVoiceAudioMode,
	onVoiceFrame,
	localChatLibraryCapable,
	localChatMigrationState,
	onWorkerReady,
	openLocalChatPage,
	readLocalChatHistory,
	localHistorySyncOnce,
} from '@/services/chatWorkerBridge'
import { followUpOlderPending } from '@/services/chatLocalSyncOnce'
import { ChatAccessBoundary } from '@/services/passcode/chatAccessBoundary'
import { PlusActionMenu } from "./components/PlusActionMenu"
import { useDaemonContext } from "@/providers/DaemonProvider"
import { storeSystemData, storeSystemDataAndWait, commitForChat, chatDraftDocAdapter, readStoredProfilesForVerify, AuthorizationSign } from '@/services/beamio'
import { heldWireFromMessage } from '@/services/heldWire'
import { bubbleRetryPlan, retryTapFor, tapFailedBubble, markSendingById, settleStaleSending } from '@/services/failedRetry'
import { isChatWriting, chatWriteVersion, readIsStale, deferWhileWriting, noteMessageDropped, noteDraftDirty, noteDraftSaved, setQueueHold } from '@/services/chatWriteLock'
import { createOutgoingPersister, sendWithRecord, retryWithRecord, isStageTimeout, receiptStageAlarm } from '@/services/outgoingSend'
import { installWallClockWake, wakeWallClockLimitsNow } from '@/services/wallClockLimit'
import { publishNativePwaLog } from '@/utils/cashTreesNativePwaLog'
import { sendStatusLabel } from '@/services/sendStatusLabel'
import { createDraftAutosaver, type DraftAutosaver, type DraftWriteQueue } from '@/services/chatDraftStore'
import { createMicPrewarm, releaseMicPreopen } from './micPrewarm'
import { sendMediaJobs, conversationMediaContext, type MediaSendContext } from '@/services/chatMediaSend'
import { createFileDraftSendGate, nativeCaptureErrorText, type FileDraftSendGate } from './chatFileDraftSend'
import { dropItemsAreDirectory, FILE_EMPTY_TEXT, FILE_READ_FAILED_TEXT, FOLDER_READ_FAILED_TEXT, hasFolderPath, isNotFoundReadError, readFailureText, thumbnailErrorText } from './chatFileReadError'
import { addShellPickInOrder, sameShellPickScope, shellMediaFailureText, sniffShellFiles, splitsIntoSingleJobs, waitShellHello, type ShellPickScope } from './chatShellMediaUpload'
import { abortUpload, discardVoice, forgetUploadController, heldFiles, heldVoice, holdRecording, holdUploadController, sendHeldVoice, subscribeDrafts, updateHeldFiles } from '@/services/mediaDraftHolder'
import { acceptOutgoingText, inputAfterAccept, readConversationQueue, messagesForUnlisted, queueItemFromDraft, restoreOnMount } from '@/services/sendFlow'
import { armorContextFor, noteArmorContextUnreadable } from '@/services/sendArmorContext'
import { createSendQueue, webLocksClaim, type AttemptResult, type QueueItem, type SendQueue } from '@/services/sendQueue'
import { decideReceipt } from '@/services/sendReceiptPolicy'
import { failureCodeOf, withBubbleNote, withoutBubbleNote, type BubbleNotes } from '@/services/bubbleNotes'
import { heldSettleOf, resumeClassOf, resumeEntryOf, resumeResultOf, mapDeliverFailure, statusAfterPostAnswered } from '@/services/sendResultMapping'
import { mergeOwnRowIntoCurrent, pickCurrentProfiles, tombstonesOf } from '@/services/chatRowMerge'
import { hasDeliveryReceipt, onDeliveryReceipt } from '@/services/deliveryReceiptBus'
import { releaseDecisionOf } from '@/services/releaseDecision'
import { durableCommitError } from '@/services/durableCommit'
import { gateChatFromStore, heldBubble, verifyModeDecision, type HeldBubble } from '@/utils/verifiedTrustGate'
import { useBeamioTagDatabase } from '@/providers/BeamioTagDatabaseProvider'
import { fiatPrefix } from '@/services/currency'
import { beginCallTiming, markCallTiming, timeCallStep } from '@/utils/callTiming'
import { useBrowserVoiceCallProbe } from './browserVoiceCallProbeOwner'
import { cachedWallet, prewarmDialKeys } from '@/utils/dialKeyCache'
import { createDialStateGate } from '@/utils/dialPathHelpers'
import { VOICE_LINK, newVoiceLinkState, noteVoiceLinkRx, tickVoiceLink, type VoiceLinkState } from '@/utils/voiceLinkPolicy'
import { androidShellOwnsCallAudio, dispatchNativeSystemCallAction, nativeSaveFileAvailable, getCashTreesNativeNfcHost, isCashTreesNativeWebView, nativeShellAcksDialer, notifyNativeVoiceMicReady, openExternalUrl, requestNativeCameraCapture, requestNativePhotoPicker, saveFileToNative } from '@/utils/cashTreesNativeNfc'
import { awaitPrepareReply, awaitsPrepareReply, dialReserveDeclared, isPrepareDialerReply, prepareOutcomeProceeds } from '@/utils/nativeDialReserve'
import type { PrepareWaiter } from '@/utils/nativeDialReserve'
import { nativeCallLiveFromEvent, queryNativeCallLive } from '@/utils/nativeCallLive'
import { androidMicPrewarmMaxMs, shouldPrewarmAndroidMic, shouldReleaseAndroidMicPrewarm } from '@/utils/androidMicPrewarm'
import { NATIVE_DIALER_ACK_MS, nativeDialerAckOverdue } from '@/utils/nativeDialerAck'
import { MessageSendReceiveCard } from "./components/messageSendReceiveCard"
import { ChatPdfFullscreenPreview } from '@/components/chat/ChatPdfFullscreenPreview'
import { AaMultisigChatRequestCard } from '@/components/chat/AaMultisigChatRequestCard'
import { ChatShareLinkPreviewCard } from '@/components/chat/ChatShareLinkPreviewCard'
import { ChatGenericLinkPreviewCard } from '@/components/chat/ChatGenericLinkPreviewCard'
import { parseAaMultisigChatPreview } from '@/utils/aaMultisigChatPreview'
import {
	findBeamioShareUrlInText,
	isPrimarilyBeamioShareLinkMessage,
	resolveBeamioShareInAppNavigation,
} from '@/utils/chatShareLinkPreview'
import {
	findHttpUrlInText,
	isPrimarilyHttpUrlMessage,
} from '@/utils/chatGenericLinkPreview'
import { ingestAaMultisigFromChat } from '@/utils/aaMultisigIngest'
import { noteNativeCallAnswered as noteCallAnsweredHere } from '@/utils/voiceCallSession'
import { clearConnectedCallIfMatches, sendNativeV4HangupIntent, setConnectedCall } from '@/utils/nativeCallHangup'
import { getAaMultisigTaskAny } from '@/utils/aaMultisigLocalStore'
import {
	formatMultisigSignatureProgress,
	multisigHistorySummary,
	multisigPendingSecondaryMessage,
	multisigTaskDeepLinkTab,
	viewerNeedsToSignMultisigTask,
} from '@/utils/aaMultisigTaskUi'
import type { AaMultisigChatPreview } from '@/utils/aaMultisigChatPreview'
import { tu } from '@/locale/beamioLocale'
import { getCallCapabilityState, probeCallCapabilityNow, subscribeCallCapabilityState } from '@/services/callCapabilityRuntime'
import { dialTapAction, initialPresenceValue } from '@/services/callUpgradePrompt'
import CallUpgradeDialog from '@/components/CallUpgradeDialog'
import { callAllowed } from '@/services/callCapability'
import { chatCryptoDecryptGate, cryptoActionsEnabled, cryptoInputOf, cryptoNoticeOf, historyReadOf, historySignalOf, type LocalHistoryRead } from '@/services/chatCryptoPage'
import { chatCryptoAvailabilityOf } from '@/services/chatCryptoRetry'
import {
	decryptVoiceFragment,
	encryptVoiceBlob,
	uploadEncryptedVoiceDataUrl,
	VOICE_MAX_AUDIO_BYTES,
	type VoiceMessageManifest,
} from '@/utils/voiceMessage'
import {
	decryptVoiceFrame,
	encryptVoiceFrame,
	reportNativeIncomingSystemCall,
	isVoiceCallProtocolMessage,
	claimedVoiceCallerAddress,
	claimedVoiceCallerTag,
	formatLookedUpBeamioTag,
	parseVoiceCallSignal,
	storedVoiceSignal,
	offerReplacesLiveCall,
	randomVoiceId,
	recoverVoiceCallOfferSigner,
	lookupIncomingVoiceOffer,
	rememberedRingingV4Offers,
	voiceCallOfferRingingUntil,
	INCOMING_VOICE_OFFER_AVAILABLE,
	INCOMING_CALL_RING_TIMEOUT_MS,
	VOICE_PEER_WAKE_TIMEOUT_MS,
	VOICE_PEER_UNREACHABLE_MS,
	VOICE_PEER_UNREACHABLE_NOTICE_MS,
	type VoicePeerWake,
	voicePeerWakeAfterReceipt,
	voicePeerWakeAfterTimer,
	mergePhoneCallRecord,
	isPhoneCallTerminalStatus,
	phoneCallStampMs,
	phoneCallIdsOverlap,
	findPhoneCallByIds,
	phoneCallWasAnswered,
	voiceRingTimeoutApplies,
	VOICE_CALL_MAX_DURATION_MS,
	replacePhoneCallInRows,
	normalizeVoiceTimestampMs,
	markVoiceCallTerminal,
	forgetIncomingVoiceOffer,
	VOICE_CALL_IDENTITY_WARNING,
	voiceCallClaimMismatchesKey,
	makeVoiceCallSignal,
	type VoiceCallSignal,
	withSettledIncomingOutcome,
	askShellWhichIncomingCallsRang,
	voicePeerRingingMatches,
	wasVoicePeerRinging,
	pageEndsSystemCall,
	endHintTargetsOtherCall,
	callWindowHoldMs,
	sameCallId,
	notePageHeldCall,
} from '@/utils/voiceCallSession'
import {
	acceptPeerFrame,
	applyPeerVideoControl,
	buildPeerVideoControlV1,
	isStalePeerFrame,
	newPeerVideoGate,
	peerControlTime,
	VIDEO_OFF_REPEAT_MS,
} from '@/services/voicePeerVideoGate'
import {
	decodeBjpgFrame,
	encodeBjp2Frame,
	encodeBjpgFrame,
	hasBjpgMagic,
	VOICE_VIDEO_SEQ_BASE,
	type BjpgDecodedFrame,
	isLikelyVoiceMediaPlain,
	scheduleCapsBurstOnActive,
	startAndroidNativeMicCapture,
	startVoiceCapture,
	startVoiceMuteHeartbeat,
	int16ToFloat32,
	VOICE_OPUS_SAMPLE_RATE,
	VoicePlaybackBuffer,
	voiceCaptureConstraints,
	voiceLevelFromPcmBytes,
} from '@/services/voiceCallMedia'
import { CallTonePlayer } from '@/utils/callTones'
import {
	createVoiceCallController,
	declineIncomingVoiceOffer,
	resolvePeerVoiceMaterialAsync,
	timeoutIncomingVoiceOffer,
	type VoiceCallController,
} from '@/services/voiceCallController'
import {
	PEER_MATERIAL_ACCEPT_TIMEOUT_MS,
	acceptFailMessageForEndedOrTimeout,
	beginCallBlockedMessage,
	missingCallerAcceptOutcome,
	racePeerMaterialAccept,
} from '@/pages/chat/incomingVoiceAcceptGuards'
import { useReliableTapHandler, RELIABLE_TAP_BUTTON_CLASS } from '@/utils/reliableTap'
import { isCallToolsPanelBackgroundTap } from '@/utils/callToolsPanelTap'
import {
	createChatFileArchive,
	decryptChatFileManifest,
	chatFileManifestForDisplay,
	encryptChatFiles,
	shellFileKindOf,
	uploadShellFile,
	uploadShellImage,
	uploadEncryptedChatFileDataUrl,
	type ChatFileMessageManifest,
} from '@/utils/chatFileMessage'
import {
	cancelMediaStart,
	createStallDetector,
	END_WATCHDOG,
	playbackDurationSeconds,
	toggleMediaPlayback,
	useStableMediaManifest,
	playbackErrorMessage,
	startVideoFromTap,
} from '@/utils/mediaPlaybackControl'
/** when this page load began; a stored `sending` text message made before it has no send in flight any more (settleStaleSending). */
const CHAT_PAGE_START_MS = Date.now()

const VOICE_RELAY_UNAVAILABLE = 'Voice audio relay is unavailable. Please try the call again.'

const aptEndpoint = 'https://api.settleonbase.xyz'
const baseExplorerTxUrl = (hash: string) => `https://basescan.org/tx/${hash}`
GlobalWorkerOptions.workerSrc = `${process.env.PUBLIC_URL || '/app'}/pdf.worker.min.js`

const REACTIONS = [
  { key: "love", label: "❤️" },
  { key: "like", label: "👍" },
  { key: "bad", label: "👎" },
  { key: "laugh", label: "😂" },
  { key: "exclamation", label: "❗️" },
  { key: "question", label: "❓" },
  { key: "sweat", label: "😅" },
  { key: "ok", label: "👌" },
] as const

type ReactionKey = typeof REACTIONS[number]["key"]

/** A shell send that found no entry nodes waits this long for the chat start (180 s), and asks again every 5 s. */
const SEND_NODE_WAIT_WINDOW_MS = 180_000
const SEND_NODE_WAIT_REASK_MS = 5_000
/** reactions, cancel and file sends wait this long (the read-page limit) for the chat start, then show a try-again state */
const SEND_ACTION_WAIT_MS = 45_000

/** The message status of a send that was not made: the three held states, otherwise failed. */
const statusOfUnsentCode = (code?: string): ChatMessage["status"] =>
  code === "route_unconfirmed" || code === "fingerprint_changed" || code === "first_fetch_pending" ? code : "failed"
function recipientKeyErrorText(code: string): string {
	return chatHeldBannerText(code)
}

function formatVoiceDuration(durationMs: number): string {
	const totalSeconds = Math.max(0, Math.round(durationMs / 1000))
	return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`
}

function formatVoiceBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

// Bind before reading the file. A cleared session or a new access object ends
// this upload even when the same account has already been unlocked again.
function beginImageUpload(
	boundOwner: string,
	liveOwner: () => string,
	controller: AbortController,
): { valid: () => boolean; dispose: () => void } {
	const normalizeOwner = (value: string): string | null => {
		const owner = value.trim().toLowerCase()
		return /^0x[0-9a-f]{40}$/.test(owner) ? owner : null
	}
	const currentOwner = (): string | null => {
		try {
			return normalizeOwner(liveOwner())
		} catch {
			return null
		}
	}
	const bound = normalizeOwner(boundOwner)
	const startAccess = getChatAccessState()
	const heldAtStart = shellSessionEoa()
	const abortJob = (): void => {
		if (!controller.signal.aborted) controller.abort()
	}
	// A native-validated entry may have no held signer. Pin the source for
	// this job and only read from the live account, never the render snapshot.
	const ownsSession = (): boolean => {
		const nativeOwner = shellPublicEoaOrEmpty()
		return !!bound && isShellContext() && currentOwner() === bound
			&& (!nativeOwner || normalizeOwner(nativeOwner) === bound)
			&& shellSessionEoa() === heldAtStart
			&& (!heldAtStart || normalizeOwner(heldAtStart) === bound)
	}
	const liveArmor = (): string => getSigningPrivateKeyArmor(CoNET_Data?.profiles?.[0])
	// In a shell the page key is never read (the shell signs inside its SDK), so the guard does not look at it there.
	const usesPageKey = !isShellContext()
	const hadLiveArmor = usesPageKey && !heldAtStart && !startAccess.locked && ownsSession() && !!liveArmor()
	let disposed = false
	let cleared = false
	const valid = (): boolean => {
		if (disposed) return false
		const access = getChatAccessState()
		const ok =
			!cleared &&
			!controller.signal.aborted &&
			access === startAccess &&
			!access.locked &&
			ownsSession() &&
			(!usesPageKey || !hadLiveArmor || !!liveArmor())
		if (!ok) abortJob()
		return ok
	}
	const onCleared = (): void => {
		cleared = true
		abortJob()
	}
	const onAccessChange = (): void => {
		valid()
	}
	window.addEventListener(SHELL_SESSION_KEY_CLEARED_EVENT, onCleared)
	const unsubscribe = subscribeChatAccess(onAccessChange)
	const unsubscribeOwner = onShellPublicEoaChange(onAccessChange)
	const dispose = (): void => {
		if (disposed) return
		disposed = true
		window.removeEventListener(SHELL_SESSION_KEY_CLEARED_EVENT, onCleared)
		unsubscribe()
		unsubscribeOwner()
	}
	return {
		valid,
		dispose,
	}
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = ''
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
	}
	return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
	const binary = atob(value)
	const bytes = new Uint8Array(binary.length)
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
	return bytes
}

async function localFileManifestKey(privateKey: string, usage: KeyUsage[]): Promise<CryptoKey> {
	const keyMaterial = ethers.getBytes(ethers.keccak256(ethers.toUtf8Bytes(privateKey)))
	return crypto.subtle.importKey('raw', keyMaterial, 'AES-GCM', false, usage)
}

async function encryptLocalFileManifest(manifest: ChatFileMessageManifest, privateKey: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12))
	const key = await localFileManifestKey(privateKey, ['encrypt'])
	const cipher = new Uint8Array(await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv },
		key,
		new TextEncoder().encode(JSON.stringify(manifest)),
	))
	return `${bytesToBase64(iv)}.${bytesToBase64(cipher)}`
}

async function decryptLocalFileManifest(
	cipherText: string,
	privateKey: string,
): Promise<ChatFileMessageManifest | null> {
	try {
		const [ivB64, cipherB64] = cipherText.split('.')
		if (!ivB64 || !cipherB64) return null
		const key = await localFileManifestKey(privateKey, ['decrypt'])
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: base64ToBytes(ivB64) },
			key,
			base64ToBytes(cipherB64),
		)
		return JSON.parse(new TextDecoder().decode(plain)) as ChatFileMessageManifest
	} catch {
		return null
	}
}

type ChatFileJob = {
	id: string
	files: File[]
	name: string
	progress: number
	status: 'uploading' | 'ready' | 'failed' | 'cancelled'
	error?: string
	manifest?: ChatFileMessageManifest
	thumbnailUrl?: string
	/** the draft is waiting for the shell's entry nodes before it is sent (sendFileDrafts) */
	sendWaiting?: boolean
}

const SKIP_DROP_FILE_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini'])

function isJunkDropFileName(name: string): boolean {
	const base = (name.split('/').pop() || name).trim()
	if (!base) return true
	const lower = base.toLowerCase()
	return SKIP_DROP_FILE_NAMES.has(lower) || base.startsWith('._')
}

function fileNameStem(name: string): string {
	const lastDot = name.lastIndexOf('.')
	return lastDot > 0 ? name.slice(0, lastDot) : name
}

const IMAGE_LIKE_FOLDER_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif|tiff?)$/i

function folderDisplayName(name: string): string {
	const trimmed = name.trim()
	if (!trimmed) return trimmed
	// Chrome/macOS type-sniffs a dropped folder as `folder.png`.
	return IMAGE_LIKE_FOLDER_EXT.test(trimmed) ? fileNameStem(trimmed) : trimmed
}

function isTopLevelDroppedFile(file: File): boolean {
	const name = file.name
	const stem = fileNameStem(name)
	const rel = (file.webkitRelativePath || '').replace(/\/+$/, '')
	return !rel || rel === name || rel === stem
}


function markDroppedDirectoryName(directoryNames: Set<string>, name: string): void {
	const trimmed = name.trim()
	if (!trimmed) return
	directoryNames.add(trimmed)
	directoryNames.add(fileNameStem(trimmed))
}

function extraDirectoryNamesFromHint(hint?: string | null): Set<string> | undefined {
	if (!hint?.trim()) return undefined
	const names = new Set<string>()
	markDroppedDirectoryName(names, hint.trim())
	return names
}

function looksLikeDirectoryStub(file: File, directoryNames: Set<string>): boolean {
	if (!isTopLevelDroppedFile(file)) return false
	const name = file.name
	const stem = fileNameStem(name)
	if (directoryNames.has(name) || directoryNames.has(stem)) return true
	// Chrome/macOS type-sniffs a dropped folder as a 0-byte File, often
	// `folder.png` / image/png. The stub is not a real child.
	if (file.size === 0) return true
	return false
}

function cloneFileWithBytes(file: File, bytes: ArrayBuffer): File {
	const next = new File([bytes], file.name, { type: file.type, lastModified: file.lastModified })
	const rel = file.webkitRelativePath
	if (rel) Object.defineProperty(next, 'webkitRelativePath', { value: rel, configurable: true })
	return next
}

function folderNameFromDroppedFiles(files: File[]): string | null {
	const prefixes = new Set<string>()
	for (const file of files) {
		const rel = file.webkitRelativePath || ''
		if (!rel.includes('/')) continue
		const top = rel.split('/').find(Boolean)
		if (top) prefixes.add(top)
	}
	if (prefixes.size === 1) return folderDisplayName([...prefixes][0] || '') || null
	return null
}

function folderNameFromStubNames(stubNames: string[]): string | null {
	const stems = [...new Set(stubNames.map(name => folderDisplayName(name).trim()).filter(Boolean))]
	return stems.length === 1 ? stems[0] : null
}

function inferDroppedDirectoryNames(files: File[], extraNames?: Set<string>): Set<string> {
	const names = extraNames ? new Set(extraNames) : new Set<string>()
	for (const file of files) {
		const rel = file.webkitRelativePath || ''
		const top = rel.includes('/') ? rel.split('/').find(Boolean) : undefined
		if (top) names.add(top)
		if (isTopLevelDroppedFile(file) && file.size === 0) {
			names.add(file.name)
			names.add(fileNameStem(file.name))
		}
	}
	return names
}

function sanitizeDroppedChatFiles(files: File[], directoryNames?: Set<string>): File[] {
	const names = inferDroppedDirectoryNames(files, directoryNames)
	return files.filter(file => (
		!isJunkDropFileName(file.name)
		&& !(file.webkitRelativePath && isJunkDropFileName(file.webkitRelativePath))
		&& !looksLikeDirectoryStub(file, names)
	))
}

async function materializeDroppedChatFiles(
	files: File[],
	directoryNames?: Set<string>,
): Promise<{ files: File[]; stubNames: string[] }> {
	const names = inferDroppedDirectoryNames(files, directoryNames)
	const kept: File[] = []
	const stubNames: string[] = []
	for (const file of files) {
		if (looksLikeDirectoryStub(file, names)) {
			stubNames.push(file.name)
			continue
		}
		try {
			const bytes = await file.arrayBuffer()
			// Chrome folder stubs can report size > 0, then yield 0 readable bytes
			// without throwing. Keep those out of the composer file list.
			if (bytes.byteLength === 0 && isTopLevelDroppedFile(file) && files.length > 1) {
				stubNames.push(file.name)
				continue
			}
			kept.push(cloneFileWithBytes(file, bytes))
		} catch (error) {
			if (isNotFoundReadError(error)) {
				stubNames.push(file.name)
				continue
			}
			throw error
		}
	}
	return { files: kept, stubNames }
}

async function materializePickedChatFiles(files: File[]): Promise<File[]> {
	const output: File[] = []
	for (const file of files) {
		const bytes = await file.arrayBuffer()
		if (bytes.byteLength === 0) {
			throw new Error(FILE_EMPTY_TEXT)
		}
		output.push(cloneFileWithBytes(file, bytes))
	}
	return output
}

function resolveDropFolderHint(opts: {
	files: File[]
	stubNames: string[]
	directoryNames?: Set<string>
	singleItemManyFiles?: boolean
	firstDirectName?: string
}): string | null {
	const fromPaths = folderNameFromDroppedFiles(opts.files)
	if (fromPaths) return fromPaths
	const fromStubs = folderNameFromStubNames(opts.stubNames)
	if (fromStubs) return fromStubs
	if (opts.directoryNames && opts.directoryNames.size > 0) {
		const stems = [...new Set(
			[...opts.directoryNames].map(name => folderDisplayName(name).trim()).filter(Boolean),
		)]
		if (stems.length === 1) return stems[0]
	}
	if (opts.singleItemManyFiles && opts.firstDirectName) {
		return folderDisplayName(opts.firstDirectName) || null
	}
	return null
}

function chatFileBundleDisplayName(files: File[], folderHint?: string | null): string {
	const folder = folderDisplayName(folderHint || folderNameFromDroppedFiles(files) || '')
	if (folder) return folder
	if (files.length <= 1) return files[0]?.name || 'File'
	return `${files.length} files`
}


async function createVideoThumbnail(videoFile: File): Promise<Blob> {
	const url = URL.createObjectURL(videoFile)
	try {
		const video = document.createElement('video')
		video.preload = 'metadata'
		video.muted = true
		video.src = url
		await new Promise<void>((resolve, reject) => {
			const timeout = window.setTimeout(() => reject(new Error('Video thumbnail timed out; continuing upload.')), 8_000)
			video.onloadeddata = () => {
				window.clearTimeout(timeout)
				resolve()
			}
			video.onerror = () => {
				window.clearTimeout(timeout)
				reject(new Error('Video thumbnail could not be created.'))
			}
		})
		video.currentTime = Math.min(0.1, Number.isFinite(video.duration) ? Math.max(0, video.duration / 10) : 0)
		await new Promise<void>(resolve => { video.onseeked = () => resolve(); window.setTimeout(resolve, 250) })
		const canvas = document.createElement('canvas')
		canvas.width = 512
		canvas.height = 288
		const context = canvas.getContext('2d')
		if (!context) throw new Error('Video thumbnail could not be created.')
		context.drawImage(video, 0, 0, canvas.width, canvas.height)
		return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Video thumbnail could not be created.')), 'image/jpeg', 0.82))
	} finally {
		URL.revokeObjectURL(url)
	}
}

async function readMediaDimensions(file: File): Promise<{ width: number; height: number } | undefined> {
	if (file.type.startsWith('image/')) {
		const url = URL.createObjectURL(file)
		try {
			const image = new Image()
			const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
				image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
				image.onerror = () => reject(new Error('Image dimensions could not be read.'))
				image.src = url
			})
			return dimensions.width > 0 && dimensions.height > 0 ? dimensions : undefined
		} finally {
			URL.revokeObjectURL(url)
		}
	}
	if (file.type.startsWith('video/')) {
		const url = URL.createObjectURL(file)
		try {
			const video = document.createElement('video')
			video.preload = 'metadata'
			video.src = url
			const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
				video.onloadedmetadata = () => resolve({ width: video.videoWidth, height: video.videoHeight })
				video.onerror = () => reject(new Error('Video dimensions could not be read.'))
			})
			return dimensions.width > 0 && dimensions.height > 0 ? dimensions : undefined
		} finally {
			URL.revokeObjectURL(url)
		}
	}
	return undefined
}

type DataTransferItemWithHandle = DataTransferItem & {
	getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>
}

type WalkableDirectoryHandle = FileSystemDirectoryHandle & {
	values(): AsyncIterableIterator<FileSystemHandle>
}

function snapshotFileSystemHandle(item: DataTransferItem): Promise<FileSystemHandle | null> {
	const withHandle = item as DataTransferItemWithHandle
	if (typeof withHandle.getAsFileSystemHandle !== 'function') return Promise.resolve(null)
	try {
		return Promise.resolve(withHandle.getAsFileSystemHandle()).catch(() => null)
	} catch {
		return Promise.resolve(null)
	}
}

/**
 * Collect files from a drop. Critical: call getAsFileSystemHandle() /
 * webkitGetAsEntry() / getAsFile() for EVERY item synchronously before any
 * await — browsers invalidate later items once the first async entry.file() runs.
 *
 * Chrome/macOS may report a folder named `rrrr.png` as a FILE (image/png).
 * FileSystemDirectoryHandle is the only reliable way to walk that folder.
 *
 * For plain multi-file drops (no folders), prefer the sync `dataTransfer.files`
 * list — it is the most reliable multi-file source across Chrome / Safari / Firefox.
 */
async function filesFromDropItems(items: DataTransferItemList): Promise<{
	files: File[]
	hasDirectory: boolean
	directoryNames: Set<string>
}> {
	const output: File[] = []
	type Snapshot =
		| { kind: 'entry'; entry: FileSystemEntry; handlePromise: Promise<FileSystemHandle | null> }
		| { kind: 'file'; file: File; handlePromise: Promise<FileSystemHandle | null> }
	const snapshots: Snapshot[] = []
	const directoryNames = new Set<string>()
	let hasDirectory = false
	for (let i = 0; i < items.length; i += 1) {
		const item = items[i]
		if (!item) continue
		const handlePromise = snapshotFileSystemHandle(item)
		const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null
		if (entry) {
			if (entry.isDirectory) {
				hasDirectory = true
				markDroppedDirectoryName(directoryNames, entry.name)
			}
			snapshots.push({ kind: 'entry', entry, handlePromise })
			continue
		}
		const file = item.getAsFile()
		if (file) snapshots.push({ kind: 'file', file, handlePromise })
	}

	const markImageNamedFolder = (name: string): void => {
		hasDirectory = true
		markDroppedDirectoryName(directoryNames, name)
	}

	const readDirectoryHandle = async (handle: FileSystemDirectoryHandle, prefix = ''): Promise<void> => {
		hasDirectory = true
		markDroppedDirectoryName(directoryNames, handle.name)
		try {
			const walker = handle as FileSystemDirectoryHandle & {
				values: () => AsyncIterableIterator<FileSystemHandle>
			}
			for await (const child of walker.values()) {
				if (child.kind === 'directory') {
					await readDirectoryHandle(child as FileSystemDirectoryHandle, `${prefix}${handle.name}/`)
					continue
				}
				if (child.kind !== 'file') continue
				try {
					const file = await (child as FileSystemFileHandle).getFile()
					if (isJunkDropFileName(file.name)) continue
					Object.defineProperty(file, 'webkitRelativePath', {
						value: `${prefix}${handle.name}/${file.name}`,
						configurable: true,
					})
					output.push(file)
				} catch {
					// Child vanished — skip that file only.
				}
			}
		} catch {
			// Directory listing failed — skip this folder, keep siblings.
		}
	}

	const treatUnreadableImageNamedAsFolder = async (name: string, file?: File): Promise<boolean> => {
		if (!IMAGE_LIKE_FOLDER_EXT.test(name)) return false
		if (file) {
			try {
				const bytes = await file.arrayBuffer()
				if (bytes.byteLength > 0) return false
			} catch (error) {
				if (!isNotFoundReadError(error)) return false
			}
		}
		markImageNamedFolder(name)
		return true
	}

	const readEntry = async (entry: FileSystemEntry, prefix = ''): Promise<void> => {
		if (entry.isFile) {
			try {
				const file = await new Promise<File>((resolve, reject) => {
					;(entry as FileSystemFileEntry).file(resolve, reject)
				})
				if (isJunkDropFileName(file.name)) return
				if (!prefix && await treatUnreadableImageNamedAsFolder(file.name, file)) return
				Object.defineProperty(file, 'webkitRelativePath', {
					value: `${prefix}${file.name}`,
					configurable: true,
				})
				output.push(file)
			} catch {
				if (!prefix && IMAGE_LIKE_FOLDER_EXT.test(entry.name)) markImageNamedFolder(entry.name)
			}
			return
		}
		if (entry.isDirectory) {
			markDroppedDirectoryName(directoryNames, entry.name)
			try {
				const reader = (entry as FileSystemDirectoryEntry).createReader()
				while (true) {
					const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
						reader.readEntries(resolve, reject)
					})
					if (!batch.length) break
					for (const child of batch) {
						await readEntry(child, `${prefix}${entry.name}/`)
					}
				}
			} catch {
				// Directory listing failed — skip this folder, keep siblings.
			}
		}
	}

	for (const snapshot of snapshots) {
		const handle = await snapshot.handlePromise
		if (handle?.kind === 'directory') {
			await readDirectoryHandle(handle as FileSystemDirectoryHandle)
			continue
		}
		if (handle?.kind === 'file') {
			try {
				const file = await (handle as FileSystemFileHandle).getFile()
				if (await treatUnreadableImageNamedAsFolder(file.name, file)) {
					if (snapshot.kind === 'entry') await readEntry(snapshot.entry)
					continue
				}
				if (isJunkDropFileName(file.name) || looksLikeDirectoryStub(file, directoryNames)) continue
				if (snapshot.kind === 'entry' && snapshot.entry.isDirectory) {
					await readEntry(snapshot.entry)
					continue
				}
				output.push(file)
			} catch {
				if (IMAGE_LIKE_FOLDER_EXT.test(handle.name)) {
					markImageNamedFolder(handle.name)
				} else if (snapshot.kind === 'entry') {
					await readEntry(snapshot.entry)
				}
			}
			continue
		}
		if (snapshot.kind === 'file') {
			if (!isJunkDropFileName(snapshot.file.name) && !looksLikeDirectoryStub(snapshot.file, directoryNames)) {
				if (await treatUnreadableImageNamedAsFolder(snapshot.file.name, snapshot.file)) continue
				output.push(snapshot.file)
			}
			continue
		}
		await readEntry(snapshot.entry)
	}
	return { files: output, hasDirectory, directoryNames }
}

async function filesFromDropTransfer(
	dataTransfer: DataTransfer,
	directFiles: File[] = Array.from(dataTransfer.files),
): Promise<{ files: File[]; folderHint: string | null; directory: boolean }> {
	// Chrome invalidates FileList File objects after the first await in the
	// drop handler. Start arrayBuffer() in this same turn so a FileList
	// fallback stays readable if FileSystemDirectoryHandle walk fails.
	const eagerDirectReads = directFiles.map(file =>
		file.arrayBuffer()
			.then((bytes): { file: File; bytes: ArrayBuffer } => ({ file, bytes }))
			.catch((error: unknown): { file: File; error: unknown } => ({ file, error })),
	)
	const fromItems = await filesFromDropItems(dataTransfer.items)
	const directoryNames = inferDroppedDirectoryNames(directFiles, fromItems.directoryNames)
	const itemsHaveChildren = fromItems.files.some(file => (file.webkitRelativePath || '').includes('/'))
	const directLooksLikeFolder = fromItems.hasDirectory
		|| itemsHaveChildren
		|| directFiles.some(file => looksLikeDirectoryStub(file, directoryNames))
	let source: File[]
	if (directLooksLikeFolder) {
		if (fromItems.files.length > 0) {
			source = fromItems.files
		} else {
			const eagerly = await Promise.all(eagerDirectReads)
			const fromEager: File[] = []
			for (const result of eagerly) {
				if ('error' in result) {
					if (isNotFoundReadError(result.error) || looksLikeDirectoryStub(result.file, directoryNames)) {
						markDroppedDirectoryName(directoryNames, result.file.name)
						continue
					}
					throw result.error
				}
				if (result.bytes.byteLength === 0 && isTopLevelDroppedFile(result.file)) {
					markDroppedDirectoryName(directoryNames, result.file.name)
					continue
				}
				if (isJunkDropFileName(result.file.name) || looksLikeDirectoryStub(result.file, directoryNames)) continue
				fromEager.push(cloneFileWithBytes(result.file, result.bytes))
			}
			source = fromEager
		}
	} else {
		source = directFiles.length > 0 ? directFiles : fromItems.files
	}
	const seen = new Set<string>()
	const unique = sanitizeDroppedChatFiles(source, directoryNames).filter(file => {
		const key = `${file.name}:${file.size}:${file.lastModified}:${file.webkitRelativePath || ''}`
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
	const materialized = await materializeDroppedChatFiles(unique, directoryNames)
	const folderHint = resolveDropFolderHint({
		files: materialized.files,
		stubNames: materialized.stubNames,
		directoryNames,
		singleItemManyFiles: fromItems.hasDirectory || directLooksLikeFolder,
		firstDirectName: fromItems.hasDirectory
			? ([...fromItems.directoryNames][0] || [...directoryNames][0])
			: (directFiles[0]?.name),
	})
	return { files: materialized.files, folderHint, directory: fromItems.hasDirectory || itemsHaveChildren }
}

function voiceWaveformPath(samples: number[]): string {
	if (samples.length === 0) return 'M 0 16 L 240 16'
	const upper = samples.map((sample, index) => {
		const x = (index / Math.max(1, samples.length - 1)) * 240
		const amplitude = Math.max(1.5, Math.min(14, sample * 14))
		return `${x.toFixed(2)} ${(16 - amplitude).toFixed(2)}`
	})
	const lower = [...samples].reverse().map((sample, reverseIndex) => {
		const index = samples.length - 1 - reverseIndex
		const x = (index / Math.max(1, samples.length - 1)) * 240
		const amplitude = Math.max(1.5, Math.min(14, sample * 14))
		return `${x.toFixed(2)} ${(16 + amplitude).toFixed(2)}`
	})
	return `M ${upper.join(' L ')} L ${lower.join(' L ')} Z`
}

/**
 * Dual call waveform: UPPER = local capture meter, LOWER = peer inbound PCM level.
 * Empty / silent sides pad with 0 (near-flat). Do NOT pad with 0.04 — that drew a
 * fake “alive” peer lobe while only the dialer mic (or air bleed from Android
 * loudspeaker music) was moving.
 */
function voiceCallDualWaveformPath(localSamples: number[], remoteSamples: number[]): string {
	const count = 64
	const take = (samples: number[]) => {
		const slice = (samples.length ? samples : [0]).slice(-count)
		while (slice.length < count) slice.unshift(0)
		return slice
	}
	const lobe = (sample: number) => {
		if (sample <= 0.02) return 0.35
		return Math.max(1.5, Math.min(14, sample * 14))
	}
	const local = take(localSamples)
	const remote = take(remoteSamples)
	const upper = local.map((sample, index) => {
		const x = (index / (count - 1)) * 240
		const amplitude = lobe(sample)
		return `${x.toFixed(2)} ${(16 - amplitude).toFixed(2)}`
	})
	const lower = [...remote].reverse().map((sample, reverseIndex) => {
		const index = count - 1 - reverseIndex
		const x = (index / (count - 1)) * 240
		const amplitude = lobe(sample)
		return `${x.toFixed(2)} ${(16 + amplitude).toFixed(2)}`
	})
	return `M ${upper.join(' L ')} L ${lower.join(' L ')} Z`
}

function VoiceMessagePlayer({ manifest: manifestProp, isMe }: { manifest: VoiceMessageManifest; isMe: boolean }) {
	// Same object until the fragment changes: a profile refresh must not re-download or stop playback.
	const manifest = useStableMediaManifest(manifestProp)
	const [url, setUrl] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [loading, setLoading] = useState(false)
	const [playing, setPlaying] = useState(false)
	const [volume, setVolume] = useState(1)
	const [volumeOpen, setVolumeOpen] = useState(false)
	const [menuOpen, setMenuOpen] = useState(false)
	const [playbackRate, setPlaybackRate] = useState(1)
	const audioRef = useRef<HTMLAudioElement | null>(null)
	// The element the last tap started; kept so the cleanup can stop it after React has detached the ref.
	const playbackElementRef = useRef<HTMLAudioElement | null>(null)
	const voiceControlsRef = useRef<HTMLDivElement | null>(null)
	useEffect(() => {
		let cancelled = false
		const controller = new AbortController()
		setUrl(null)
		setError(null)
		setLoading(true)
		if (!chatCryptoDecryptGate.enabled) { setLoading(false); return } // no decrypt while the chat crypto is not available
		void decryptVoiceFragment(manifest, controller.signal)
			.then(blob => {
				if (cancelled) return
				setUrl(URL.createObjectURL(blob))
			})
			.catch(error => {
				if (!cancelled) setError(error?.name === 'TimeoutError' ? error.message : 'Voice message is unavailable')
			})
			.finally(() => {
				if (!cancelled) setLoading(false)
			})
		return () => {
			cancelled = true
			controller.abort()
			// A message change or an unmount stops any start in flight (no retry, no late sound).
			const stopping = playbackElementRef.current
			playbackElementRef.current = null
			cancelMediaStart(stopping)
			stopping?.pause()
			setPlaying(false)
			setUrl(previous => {
				if (previous) URL.revokeObjectURL(previous)
				return null
			})
		}
	}, [manifest])
	useEffect(() => {
		const audio = audioRef.current
		if (!audio) return
		audio.volume = volume
		audio.playbackRate = playbackRate
	}, [volume, playbackRate, url])
	useEffect(() => {
		if (!volumeOpen) return
		const timer = window.setTimeout(() => setVolumeOpen(false), 3000)
		return () => window.clearTimeout(timer)
	}, [volumeOpen, volume])
	useEffect(() => {
		if (!volumeOpen && !menuOpen) return
		const closeOnOutsideAction = (event: PointerEvent) => {
			const target = event.target
			if (target instanceof Node && voiceControlsRef.current?.contains(target)) return
			setVolumeOpen(false)
			setMenuOpen(false)
		}
		document.addEventListener('pointerdown', closeOnOutsideAction, true)
		return () => document.removeEventListener('pointerdown', closeOnOutsideAction, true)
	}, [menuOpen, volumeOpen])

	// The icon follows the element, never the outcome of a call: Pause only while it is really running.
	const syncPlaying = (audio: HTMLAudioElement) => setPlaying(!audio.paused && !audio.ended)
	// End watchdog, armed only while playing. Some WebViews never fire ended for a voice message, so a clip whose
	// position sits at its end and does not move for about 1 s is finished here (pause, rewind, Play).
	useEffect(() => {
		if (!playing) return
		const audio = audioRef.current
		if (!audio) return
		const durationSec = playbackDurationSeconds(audio.duration, manifest.durationMs)
		if (durationSec === null) return // no usable length: no time-based judgement
		const isStalledAtEnd = createStallDetector(durationSec)
		const timer = window.setInterval(() => {
			const el = audioRef.current
			if (!el || el.paused || el.ended) return
			if (!isStalledAtEnd(el.currentTime)) return
			el.pause()
			el.currentTime = 0
			setPlaying(false)
		}, END_WATCHDOG.intervalMs)
		return () => window.clearInterval(timer)
	}, [playing, url, manifest.durationMs])

	const togglePlayback = () => {
		const audio = audioRef.current
		if (!audio || !url) return
		playbackElementRef.current = audio
		setError(null)
		void toggleMediaPlayback(audio, 'voice').then(result => {
			if (result.state === 'error') setError(result.message)
			syncPlaying(audio)
		})
	}

	const downloadVoice = () => {
		if (!url) return
		const anchor = document.createElement('a')
		anchor.href = url
		anchor.download = `voice-message-${manifest.durationMs}.webm`
		anchor.click()
		setMenuOpen(false)
	}

	return (
		<div ref={voiceControlsRef} className="relative min-w-[230px] text-slate-900">
			{loading ? <div className="text-[13px] text-slate-500">Preparing voice message…</div> : null}
			{error ? <div role="alert" className="text-[13px] text-rose-600">{error}</div> : null}
			{url ? (
				<div
					className={[
						'flex items-center gap-1.5 rounded-full p-1.5 backdrop-blur-2xl shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_8px_20px_rgba(15,23,42,0.08)] ring-1 ring-white/70',
						isMe ? 'bg-[#dceaff]/45' : 'bg-white/45',
					].join(' ')}
				>
					<audio
						ref={audioRef}
						preload="auto"
						playsInline
						src={url}
						className="sr-only pointer-events-none"
						aria-hidden="true"
						onPlaying={event => syncPlaying(event.currentTarget)}
						onPause={event => syncPlaying(event.currentTarget)}
						onEnded={event => { event.currentTarget.currentTime = 0; setPlaying(false) }}
						onError={() => setError(playbackErrorMessage('voice', audioRef.current?.error?.code === 4 ? { name: 'NotSupportedError' } : null))}
					/>
					<button
						type="button"
						onClick={togglePlayback}
						aria-label={playing ? 'Pause voice message' : 'Play voice message'}
						className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/55 text-[#424655]/85 shadow-[0_2px_8px_rgba(15,23,42,0.12)] ring-1 ring-white/80 backdrop-blur-md transition active:scale-95"
					>
						{playing ? <Pause className="h-4 w-4 fill-current" /> : <Play className="ml-0.5 h-4 w-4 fill-current" />}
					</button>
					<span className="min-w-0 flex-1 text-center text-[13px] font-semibold text-[#424655]/80">
						{formatVoiceDuration(manifest.durationMs)}
					</span>
					<div className="relative">
						<button
							type="button"
							onClick={() => {
								setVolumeOpen(previous => !previous)
								setMenuOpen(false)
							}}
							aria-label="Adjust volume"
							className="grid h-9 w-9 place-items-center rounded-full text-[#424655]/80 transition hover:bg-white/35 active:scale-95"
						>
							{volume === 0 ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
						</button>
						{volumeOpen ? (
							<div className="absolute bottom-full right-0 z-20 mb-2 flex h-28 w-10 items-center justify-center rounded-2xl bg-white p-1 shadow-xl ring-1 ring-black/10">
								<input
									type="range"
									min={0}
									max={1}
									step={0.01}
									value={volume}
									onChange={event => setVolume(Number(event.target.value))}
									className="h-20 w-4 accent-[#1652f0] [writing-mode:vertical-lr] [direction:rtl]"
									aria-label={`Volume ${Math.round(volume * 100)} percent`}
								/>
							</div>
						) : null}
					</div>
					<div className="relative">
						<button
							type="button"
							onClick={() => {
								setMenuOpen(previous => !previous)
								setVolumeOpen(false)
							}}
							aria-label="Voice message options"
							className="grid h-9 w-9 place-items-center rounded-full text-[#424655]/80 transition hover:bg-white/35 active:scale-95"
						>
							<Gauge className="h-4 w-4" />
						</button>
						{menuOpen ? (
							<div className="absolute bottom-full right-0 z-20 mb-2 w-36 rounded-2xl bg-white p-1.5 shadow-xl ring-1 ring-black/10">
								<button type="button" onClick={downloadVoice} className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-100">
									<Download className="h-3.5 w-3.5" /> Download
								</button>
								<p className="px-2.5 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wide text-slate-400">Playback speed</p>
								{[1, 1.5, 2].map(rate => (
									<button
										key={rate}
										type="button"
										onClick={() => {
											setPlaybackRate(rate)
											setMenuOpen(false)
										}}
										className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs font-semibold hover:bg-slate-100 ${playbackRate === rate ? 'text-[#1652f0]' : 'text-slate-700'}`}
									>
										<span>{rate}x</span>
										{playbackRate === rate ? <Check className="h-3.5 w-3.5" /> : null}
									</button>
								))}
							</div>
						) : null}
					</div>
				</div>
			) : null}
		</div>
	)
}

const CHAT_IMAGE_PREVIEW_MIN_SCALE = 1
const CHAT_IMAGE_PREVIEW_MAX_SCALE = 5

function touchPairDistance(touches: TouchList | React.TouchList): number {
	if (touches.length < 2) return 0
	const dx = touches[0].clientX - touches[1].clientX
	const dy = touches[0].clientY - touches[1].clientY
	return Math.hypot(dx, dy)
}

function ChatImageFullscreenPreview({
	src,
	onClose,
	onDownload,
	canDownload,
}: {
	src: string
	onClose: () => void
	onDownload: () => void
	canDownload: boolean
}) {
	const [scale, setScale] = useState(1)
	const [pan, setPan] = useState({ x: 0, y: 0 })
	const viewportRef = useRef<HTMLDivElement>(null)
	const pinchRef = useRef<{ dist: number; scale: number } | null>(null)
	const panDragRef = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(null)

	const clampScale = useCallback((value: number) => clamp(value, CHAT_IMAGE_PREVIEW_MIN_SCALE, CHAT_IMAGE_PREVIEW_MAX_SCALE), [])

	const setScaleClamped = useCallback(
		(next: number | ((prev: number) => number)) => {
			setScale(prev => {
				const raw = typeof next === 'function' ? next(prev) : next
				const s = clampScale(raw)
				if (s <= 1) setPan({ x: 0, y: 0 })
				return s
			})
		},
		[clampScale]
	)

	useEffect(() => {
		const el = viewportRef.current
		if (!el) return
		const onWheel = (event: WheelEvent) => {
			event.preventDefault()
			const delta = event.deltaY > 0 ? -0.12 : 0.12
			setScaleClamped(prev => prev + delta)
		}
		el.addEventListener('wheel', onWheel, { passive: false })
		return () => el.removeEventListener('wheel', onWheel)
	}, [setScaleClamped])

	const zoomIn = () => setScaleClamped(prev => prev + 0.35)
	const zoomOut = () => setScaleClamped(prev => prev - 0.35)

	const onTouchStart = (event: React.TouchEvent) => {
		if (event.touches.length === 2) {
			pinchRef.current = { dist: touchPairDistance(event.touches), scale }
			panDragRef.current = null
			return
		}
		if (event.touches.length === 1 && scale > 1) {
			panDragRef.current = {
				startX: event.touches[0].clientX,
				startY: event.touches[0].clientY,
				panX: pan.x,
				panY: pan.y,
			}
		}
	}

	const onTouchMove = (event: React.TouchEvent) => {
		if (event.touches.length === 2 && pinchRef.current) {
			event.preventDefault()
			const dist = touchPairDistance(event.touches)
			if (pinchRef.current.dist <= 0) return
			const ratio = dist / pinchRef.current.dist
			const base = pinchRef.current.scale
			setScaleClamped(base * ratio)
			return
		}
		if (event.touches.length === 1 && panDragRef.current && scale > 1) {
			event.preventDefault()
			const dx = event.touches[0].clientX - panDragRef.current.startX
			const dy = event.touches[0].clientY - panDragRef.current.startY
			setPan({ x: panDragRef.current.panX + dx, y: panDragRef.current.panY + dy })
		}
	}

	const endPanOrPinch = () => {
		pinchRef.current = null
		panDragRef.current = null
	}

	const onMouseDown = (event: React.MouseEvent) => {
		if (scale <= 1 || event.button !== 0) return
		panDragRef.current = {
			startX: event.clientX,
			startY: event.clientY,
			panX: pan.x,
			panY: pan.y,
		}
	}

	const onMouseMove = (event: React.MouseEvent) => {
		if (!panDragRef.current || scale <= 1) return
		const dx = event.clientX - panDragRef.current.startX
		const dy = event.clientY - panDragRef.current.startY
		setPan({ x: panDragRef.current.panX + dx, y: panDragRef.current.panY + dy })
	}

	const chromeBtn =
		'pointer-events-auto grid h-11 w-11 place-items-center rounded-full border border-white/35 bg-white/20 text-white/90 shadow-[0_2px_10px_rgba(0,0,0,0.35)] backdrop-blur-md transition hover:bg-white/30 disabled:opacity-40'

	return (
		<div
			className="fixed inset-0 z-[120] flex flex-col bg-black/95"
			role="dialog"
			aria-modal="true"
			aria-label="Image preview"
		>
			<div
				className="pointer-events-none fixed inset-x-0 top-0 z-10 flex items-center justify-between gap-2 px-4 pt-[max(1rem,env(safe-area-inset-top,0px))]"
			>
				<button type="button" tabIndex={-1} onClick={onClose} aria-label="Back" className={chromeBtn}>
					<ChevronLeft className="h-5 w-5" strokeWidth={2.5} aria-hidden />
				</button>
				<div className="pointer-events-auto flex items-center gap-2">
					<button
						type="button"
						tabIndex={-1}
						onClick={zoomOut}
						disabled={scale <= CHAT_IMAGE_PREVIEW_MIN_SCALE}
						aria-label="Zoom out"
						className={chromeBtn}
					>
						<ZoomOut className="h-5 w-5" aria-hidden />
					</button>
					<button
						type="button"
						tabIndex={-1}
						onClick={zoomIn}
						disabled={scale >= CHAT_IMAGE_PREVIEW_MAX_SCALE}
						aria-label="Zoom in"
						className={chromeBtn}
					>
						<ZoomIn className="h-5 w-5" aria-hidden />
					</button>
				</div>
				{canDownload ? (
					<button type="button" tabIndex={-1} onClick={onDownload} aria-label="Download image" className={chromeBtn}>
						<Download className="h-5 w-5" aria-hidden />
					</button>
				) : (
					<span className="h-11 w-11 shrink-0" aria-hidden />
				)}
			</div>
			<div
				ref={viewportRef}
				className="min-h-0 flex-1 touch-none overflow-hidden pt-[calc(max(1rem,env(safe-area-inset-top,0px))+3.25rem)] pb-[env(safe-area-inset-bottom,0px)]"
				onTouchStart={onTouchStart}
				onTouchMove={onTouchMove}
				onTouchEnd={endPanOrPinch}
				onTouchCancel={endPanOrPinch}
				onMouseDown={onMouseDown}
				onMouseMove={onMouseMove}
				onMouseUp={endPanOrPinch}
				onMouseLeave={endPanOrPinch}
			>
				<div className="flex h-full w-full items-center justify-center px-2">
					<img
						src={src}
						alt=""
						draggable={false}
						onDoubleClick={() => setScaleClamped(prev => (prev > 1 ? 1 : 2.5))}
						className="max-h-full max-w-full select-none object-contain"
						style={{
							transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
							transformOrigin: 'center center',
							cursor: scale > 1 ? 'grab' : 'zoom-in',
						}}
					/>
				</div>
			</div>
		</div>
	)
}

function ChatFileMessagePlayer({ manifest: manifestProp, isMe }: { manifest: ChatFileMessageManifest; isMe: boolean }) {
	// Chat decrypts file manifests again on every profile refresh (new object, same fragment).
	const stableManifest = useStableMediaManifest(manifestProp)
	const manifest = useMemo(() => chatFileManifestForDisplay(stableManifest), [stableManifest])
	const [files, setFiles] = useState<Map<string, Blob> | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [loading, setLoading] = useState(false)
	const [playing, setPlaying] = useState(false)
	const [videoUrl, setVideoUrl] = useState<string | null>(null)
	const [previewUrl, setPreviewUrl] = useState<string | null>(null)
	const [previewLoadFailed, setPreviewLoadFailed] = useState(false)
	const [fullImageUrl, setFullImageUrl] = useState<string | null>(null)
	const [pdfUrl, setPdfUrl] = useState<string | null>(null)
	const [imageFullscreen, setImageFullscreen] = useState(false)
	const [pdfFullscreen, setPdfFullscreen] = useState(false)
	const videoRef = useRef<HTMLVideoElement | null>(null)
	const [videoBlob, setVideoBlob] = useState<Blob | null>(null)
	/** Hide poster after first play so short clips don't look like they never played. */
	const [showVideoPoster, setShowVideoPoster] = useState(true)
	const [imageBlob, setImageBlob] = useState<Blob | null>(null)
	const [pdfBlob, setPdfBlob] = useState<Blob | null>(null)
	const [archiveBlob, setArchiveBlob] = useState<Blob | null>(null)
	const previewBlob = files && manifest.previewName ? files.get(manifest.previewName) ?? null : null
	const downloadImageBlob = imageBlob ?? previewBlob
	useEffect(() => {
		const controller = new AbortController()
		setLoading(true)
		setError(null)
		setFiles(null)
		setVideoUrl(null)
		setShowVideoPoster(true)
		setPlaying(false)
		setPreviewUrl(null)
		setPreviewLoadFailed(false)
		setFullImageUrl(null)
		setPdfUrl(null)
		setVideoBlob(null)
		setImageBlob(null)
		setPdfBlob(null)
		setArchiveBlob(null)
		setImageFullscreen(false)
		setPdfFullscreen(false)
		if (!chatCryptoDecryptGate.enabled) return // no decrypt while the chat crypto is not available
		void decryptChatFileManifest(manifest, controller.signal)
			.then(result => {
				setFiles(result)
				if (manifest.isArchive) {
					void createChatFileArchive(result, manifest)
						.then(setArchiveBlob)
						.catch(() => setError('ZIP bundle could not be prepared.'))
				}
				if (manifest.mediaKind === 'video' || manifest.mediaKind === 'image' || manifest.mediaKind === 'pdf') {
					const mainEntryName = manifest.files[0]?.name
					const mainBlob = mainEntryName ? result.get(mainEntryName) : undefined
					const videoEntry = Array.from(result.entries()).find(([name]) => name !== manifest.previewName)?.[1]
					const preview = manifest.previewName ? result.get(manifest.previewName) : undefined
					if (manifest.mediaKind === 'video' && videoEntry) {
						setVideoBlob(videoEntry)
						setVideoUrl(URL.createObjectURL(videoEntry))
					}
					if (manifest.mediaKind === 'image') {
						const fullImage = mainBlob ?? videoEntry
						if (fullImage) {
							setImageBlob(fullImage)
							setFullImageUrl(URL.createObjectURL(fullImage))
						}
						const thumbSource = preview ?? fullImage
						if (thumbSource) setPreviewUrl(URL.createObjectURL(thumbSource))
					} else if (preview) {
						setPreviewUrl(URL.createObjectURL(preview))
					}
					if (manifest.mediaKind === 'pdf' && mainBlob) {
						setPdfBlob(mainBlob)
						setPdfUrl(URL.createObjectURL(mainBlob))
					}
				}
			})
			.catch(error => {
				if (error?.name !== 'AbortError') setError(error instanceof Error ? error.message : 'File attachment is unavailable.')
			})
			.finally(() => setLoading(false))
		return () => {
			controller.abort()
			setVideoUrl(previous => { if (previous) URL.revokeObjectURL(previous); return null })
			setPreviewUrl(previous => { if (previous) URL.revokeObjectURL(previous); return null })
			setFullImageUrl(previous => { if (previous) URL.revokeObjectURL(previous); return null })
			setPdfUrl(previous => { if (previous) URL.revokeObjectURL(previous); return null })
		}
	}, [manifest])
	const download = async (name: string, blob: Blob) => {
		const url = URL.createObjectURL(blob)
		if (nativeSaveFileAvailable()) {
			const dataUrl = await new Promise<string>((resolve, reject) => {
				const reader = new FileReader()
				reader.onload = () => resolve(String(reader.result || ''))
				reader.onerror = () => reject(reader.error || new Error('File could not be prepared.'))
				reader.readAsDataURL(blob)
			})
			try {
				const saved = saveFileToNative({
					dataUrl,
					filename: name.split('/').pop() || 'download',
					mimeType: blob.type || 'application/octet-stream',
					requestId: crypto.randomUUID(),
				})
				if (saved) {
					URL.revokeObjectURL(url)
					return
				}
			} catch {
				// Fall back to the browser download path.
			}
		}
		const anchor = document.createElement('a')
		anchor.href = url
		anchor.download = name.split('/').pop() || 'download'
		anchor.click()
		window.setTimeout(() => URL.revokeObjectURL(url), 0)
	}
	const isImageMessage = manifest.mediaKind === 'image'
	const isPdfMessage = manifest.mediaKind === 'pdf'
	const mediaAspectRatio =
		manifest.width && manifest.height && manifest.width > 0 && manifest.height > 0
			? `${manifest.width} / ${manifest.height}`
			: '4 / 3'
	const imageBubbleWidth =
		isImageMessage && manifest.width && manifest.width > 0
			? `min(78vw, 280px, ${Math.round(manifest.width)}px)`
			: undefined
	return (
		<div
			className={[
				isPdfMessage
					? 'min-w-0 bg-transparent p-0 ring-0'
					: isImageMessage
					? 'max-w-[min(78vw,280px)] overflow-hidden rounded-2xl p-0 ring-1 ring-black/5'
					: 'min-w-[220px] rounded-2xl px-3 py-2 ring-1 ring-black/5',
				isPdfMessage ? '' : isMe ? 'bg-[#dceaff]/70' : 'bg-white/70',
			].join(' ')}
			// Fix the image bubble width from the manifest so the placeholder and
			// the decoded image have identical height. Previously the pulse
			// placeholder was min 200px wide and grew to up to 280px once the image
			// decoded, pushing the newest bubble under the composer.
			style={imageBubbleWidth ? { width: imageBubbleWidth } : undefined}
		>
			{manifest.mediaKind === 'video' ? (
				<div className="relative mb-2 w-full overflow-hidden rounded-xl bg-slate-900" style={{ aspectRatio: mediaAspectRatio }}>
					{videoUrl ? (
						<video
							ref={videoRef}
							src={videoUrl}
							className="absolute inset-0 block h-full w-full object-contain"
							playsInline
							preload="auto"
							onPlay={() => {
								setPlaying(true)
								setShowVideoPoster(false)
							}}
							onPause={() => setPlaying(false)}
							onEnded={() => {
								// Keep the last frame. Seeking to 0 + re-showing the poster makes
								// sub-second Android/WebView clips look like play never started.
								setPlaying(false)
							}}
							onError={() => setError(playbackErrorMessage('video', videoRef.current?.error?.code === 4 ? { name: 'NotSupportedError' } : null))}
							controls={false}
						/>
					) : (
						<div className="absolute inset-0 animate-pulse bg-slate-800/70" aria-hidden />
					)}
					{videoUrl && playing ? (
						// Tap the playing video to pause; the play button below resumes.
						<button
							type="button"
							onClick={() => videoRef.current?.pause()}
							aria-label="Pause video"
							className="absolute inset-0"
						/>
					) : null}
					{previewUrl && !previewLoadFailed ? (
						<img
							src={previewUrl}
							alt="Video thumbnail"
							className="absolute inset-0 h-full w-full object-cover transition-opacity"
							style={{ opacity: showVideoPoster && !playing ? 1 : 0 }}
							onError={() => {
								setPreviewLoadFailed(true)
								setPreviewUrl(previous => {
									if (previous) URL.revokeObjectURL(previous)
									return null
								})
							}}
						/>
					) : null}
					{videoUrl && !playing ? (
						<button type="button" onClick={() => {
							const video = videoRef.current
							if (!video) return
							setShowVideoPoster(false)
							setError(null)
							startVideoFromTap(video, message => setError(message))
						}} aria-label="Play video" className="absolute inset-0 grid place-items-center">
							<span className="grid h-12 w-12 place-items-center rounded-full bg-black/60 text-white shadow-lg"><Play className="ml-1 h-6 w-6 fill-current" /></span>
						</button>
					) : null}
				</div>
			) : null}
			{isPdfMessage ? (
				<button
					type="button"
					disabled={!pdfUrl}
					onClick={() => setPdfFullscreen(true)}
					className={[
						'flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition disabled:cursor-wait',
						isMe ? 'bg-[#dceaff]/70 hover:bg-[#dceaff]' : 'bg-white/70 hover:bg-white',
					].join(' ')}
					aria-label="Open PDF fullscreen"
				>
					<span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-rose-100 text-rose-600" aria-hidden>
						<FileText className="h-5 w-5" />
					</span>
					<span className="min-w-0 flex-1">
						<span className="block truncate text-[13px] font-semibold text-slate-700">{manifest.name}</span>
						<span className="mt-0.5 block text-[11px] font-medium text-slate-500">PDF · Tap to preview</span>
					</span>
					<span className="text-[11px] font-semibold text-[#1652f0]">Open</span>
				</button>
			) : manifest.mediaKind === 'image' ? (
				<button
					type="button"
					disabled={!previewUrl}
					onClick={() => setImageFullscreen(true)}
					className="block w-full text-left disabled:cursor-wait"
					aria-label="Open image fullscreen"
				>
					{previewUrl ? (
						<img src={previewUrl} alt="" className="block h-full w-full object-cover" style={{ aspectRatio: mediaAspectRatio }} />
					) : (
						<div className={imageBubbleWidth ? 'w-full animate-pulse bg-slate-200/80' : 'min-w-[200px] animate-pulse bg-slate-200/80'} style={{ aspectRatio: mediaAspectRatio }} aria-hidden />
					)}
				</button>
			) : manifest.mediaKind === 'video' ? (
				<div className="flex items-center justify-end gap-2 px-3 py-2 text-[12px] font-semibold text-slate-700">
					<span>{manifest.count} file{manifest.count === 1 ? '' : 's'} · {formatVoiceBytes(manifest.sizeBytes)}</span>
					{videoBlob ? (
						<button
							type="button"
							onClick={() => download(manifest.name, videoBlob)}
							aria-label="Download video"
							className="grid h-7 w-7 place-items-center rounded-full text-[#1652f0] transition hover:bg-[#1652f0]/10"
						>
							<Download className="h-4 w-4" aria-hidden />
						</button>
					) : null}
				</div>
			) : (
				<div className="text-[12px] font-semibold text-slate-700">{manifest.count} file{manifest.count === 1 ? '' : 's'} · {formatVoiceBytes(manifest.sizeBytes)}</div>
			)}
			{loading && !isImageMessage ? <div className="mt-1 text-[12px] text-slate-500">Preparing files…</div> : null}
			{error ? (
				<div role="alert" className={isImageMessage ? 'px-3 py-2 text-[12px] text-rose-600' : 'mt-1 text-[12px] text-rose-600'}>
					{error}
				</div>
			) : null}
			{manifest.isArchive ? (
				<div className="mt-1 flex items-center justify-between gap-2 text-[12px] font-semibold text-slate-700">
					<span>{manifest.count} files · ZIP bundle · {formatVoiceBytes(manifest.sizeBytes)}</span>
					{archiveBlob ? (
						<button
							type="button"
							onClick={() => void download(manifest.archiveName || 'Files.zip', archiveBlob)}
							aria-label="Download ZIP bundle"
							className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-[#1652f0] transition hover:bg-[#1652f0]/10"
						>
							<Download className="h-4 w-4" aria-hidden />
						</button>
					) : <Loader2 className="h-4 w-4 animate-spin text-slate-400" aria-label="Preparing ZIP bundle" />}
				</div>
			) : files && !manifest.mediaKind ? <div className="mt-1 space-y-1">{Array.from(files.entries()).map(([name, blob]) => (
				name === manifest.previewName ? null :
				<div key={name} className="flex items-center gap-2 text-[12px]">
					<span className="min-w-0 flex-1 truncate text-slate-600">{name}</span>
					<button
						type="button"
						onClick={() => download(name, blob)}
						aria-label={`Download ${name}`}
						title="Download file"
						className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-[#1652f0] transition hover:bg-[#1652f0]/10"
					>
						<Download className="h-4 w-4" aria-hidden />
					</button>
				</div>
			))}</div> : null}
			{manifest.mediaKind === 'image' && imageFullscreen && (fullImageUrl || previewUrl) ? (
				<ChatImageFullscreenPreview
					src={fullImageUrl ?? previewUrl ?? ''}
					onClose={() => setImageFullscreen(false)}
					canDownload={Boolean(downloadImageBlob)}
					onDownload={() => void download(manifest.files[0]?.name ?? manifest.name, downloadImageBlob!)}
				/>
			) : null}
			{isPdfMessage && pdfFullscreen && pdfBlob ? (
				<ChatPdfFullscreenPreview
					src={pdfBlob}
					onClose={() => setPdfFullscreen(false)}
					onDownload={() => { if (pdfBlob) void download(manifest.name, pdfBlob) }}
				/>
			) : null}
		</div>
	)
}

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n))
}

const getImg = (avatarSeed: string) =>
	`https://api.dicebear.com/8.x/fun-emoji/svg?seed=${encodeURIComponent(avatarSeed).toString()}`

function enrichMultisigChatPreview(
	preview: AaMultisigChatPreview,
	stored: NonNullable<ReturnType<typeof getAaMultisigTaskAny>>,
	viewerEoa: string
): AaMultisigChatPreview {
	const historySummary = multisigHistorySummary(stored)
	const needsSign = viewerNeedsToSignMultisigTask(stored, viewerEoa)
	const waitingLine = multisigPendingSecondaryMessage(stored, viewerEoa)
	const progressLabel =
		stored.status === 'expired'
			? 'Expired — create a new request'
			: stored.status === 'completed'
				? 'Completed'
				: formatMultisigSignatureProgress(stored)

	let ctaLabel = preview.ctaLabel
	if (stored.status === 'completed' || stored.status === 'expired') ctaLabel = 'View in history'
	else if (stored.status === 'ready') ctaLabel = 'Submit transfer'
	else if (needsSign) ctaLabel = 'Review & sign'
	else ctaLabel = 'View progress'

	return {
		...preview,
		threshold: stored.threshold,
		signatureCount: stored.signatures.length,
		progressLabel,
		statusLine:
			historySummary ??
			(stored.status === 'ready'
				? 'All signatures collected — ready to submit'
				: needsSign
					? progressLabel
					: waitingLine ?? progressLabel),
		ctaLabel,
	}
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


type ChatSection = {
	key: string
	title: string
	kind: "day" | "month" | "year"
	items: ChatMessage[]
  }
  
  function startOfDay(d: Date) {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate())
  }
  
  function dayDiff(today0: Date, d0: Date) {
	return Math.floor((today0.getTime() - d0.getTime()) / 86_400_000)
  }
  
  function fmtMonthYear(d: Date) {
	return d.toLocaleDateString("en-US", { month: "long", year: "numeric" }).toUpperCase()
  }
  
  function fmtWeekday(d: Date) {
	return d.toLocaleDateString("en-US", { weekday: "long" }).toUpperCase()
  }
  
  function getMsgTs(m: ChatMessage) {
	const ts = Number(m?.paymentCard?.timeStamp || m?.createdAt || 0)
	return isFinite(ts) ? ts : 0
  }

  function formatTimeLabel(ts: number): string {
	const t = typeof ts === "number" && ts > 0 && ts < 1e12 ? ts * 1000 : ts
	const d = new Date(t)
	if (!isFinite(d.getTime())) return tu('just_now')
	const now = Date.now()
	if (now - t < 60 * 1000) return tu('just_now')
	const h = d.getHours()
	const m = d.getMinutes()
	const ampm = h >= 12 ? "p.m." : "a.m."
	const h12 = h % 12 || 12
	return `${h12}:${String(m).padStart(2, "0")} ${ampm}`
  }
  
  function groupChatMessages(items: ChatMessage[], now = new Date()): ChatSection[] {
	const today0 = startOfDay(now)
	const currentYear = now.getFullYear()
  
	// ✅ Chat 建议升序显示（旧 -> 新），但分组标题从旧到新/新到旧都可以
	// 这里用升序，配合你 UI 最底部显示更自然
	const sorted = [...items].sort((a, b) => getMsgTs(a) - getMsgTs(b))
  
	const map = new Map<string, ChatSection>()
  
	for (const m of sorted) {
	  const ts = getMsgTs(m)
	  const d = new Date(ts)
	  const d0 = startOfDay(d)
	  const diff = dayDiff(today0, d0)
  
	  // 1) 一周内：按天
	  if (diff >= 0 && diff <= 6) {
		let title = fmtWeekday(d0)
		if (diff === 0) title = "TODAY"
		if (diff === 1) title = "YESTERDAY"
  
		const key = `day:${d0.getFullYear()}-${d0.getMonth()}-${d0.getDate()}`
		let sec = map.get(key)
		if (!sec) {
		  sec = { key, title, kind: "day", items: [] }
		  map.set(key, sec)
		}
		sec.items.push(m)
		continue
	  }
  
	  // 2) 超过一周：今年内按月
	  if (d.getFullYear() === currentYear) {
		const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
		const key = `month:${ym}`
		const title = fmtMonthYear(new Date(d.getFullYear(), d.getMonth(), 1))
  
		let sec = map.get(key)
		if (!sec) {
		  sec = { key, title, kind: "month", items: [] }
		  map.set(key, sec)
		}
		sec.items.push(m)
		continue
	  }
  
	  // 3) 跨年：按年
	  {
		const y = String(d.getFullYear())
		const key = `year:${y}`
		const title = y
  
		let sec = map.get(key)
		if (!sec) {
		  sec = { key, title, kind: "year", items: [] }
		  map.set(key, sec)
		}
		sec.items.push(m)
	  }
	}
  
	// ✅ sections 顺序：跟你显示方向一致
	// 这里用 “按最早消息时间升序” 排（老分组在上，新分组在下）
	const sections = Array.from(map.values())
	sections.sort((a, b) => (getMsgTs(a.items[0]) || 0) - (getMsgTs(b.items[0]) || 0))
	return sections
  }
  
  function ChatSectionHeader({ title }: { title: string }) {
	return (
	  <div className="px-1 pt-3 pb-2">
		<div className="text-[11px] tracking-[0.22em] font-extrabold text-slate-300 text-center">
		  {title}
		</div>
	  </div>
	)
  }


type ChatProps = {
	onBack?: () => void
	allNodes: nodeInfo[]
	chatData: chatData
	privateKey: string
	autoVoiceCallAction?: 'accept' | 'reject' | null
	autoVoiceCallOffer?: Pick<VoiceCallSignal, 'callId' | 'sessionId'>
	onAutoVoiceCallActionHandled?: () => void
	/** An auto "reject" has been sent (or there was nothing to reject). */
	onAutoVoiceRejectDone?: () => void
	/** One-shot failure from chat index handoff (silent accept drop). Uses existing voice alert. */
	handoffVoiceError?: string | null
	onHandoffVoiceErrorConsumed?: () => void
	onVoiceCallActive?: (active: boolean) => void
	onShowThread?: () => void
	threadHidden?: boolean
	/** Another mounted thread hosts the live call; this instance must not drive it. */
	voiceCallOwnedElsewhere?: boolean
	/** Not the thread on screen: this instance must not clear unread or start a call. */
	hiddenInstance?: boolean
	/** The page's write queue of the draft book (index.tsx makes one per account; the chat instances of that page share it). */
	draftWriteQueue?: DraftWriteQueue
}

function fmtTime(ts: number) {
  const d = new Date(ts)
  if (!isFinite(d.getTime())) return ""
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
}

function BubbleCornerStatus({
  status,
  onRetry
}: {
  status?: "sending" | "sent" | "delivered" | "failed" | "route_unconfirmed" | "fingerprint_changed" | "first_fetch_pending"
  onRetry?: () => void
}) {
  if (!status) return null

  // 容器：右下角小胶囊点
  const shell = [
    "absolute -bottom-1 -right-1",
    "h-4 w-4 rounded-full",
    "bg-white/75 backdrop-blur",
    "ring-1 ring-black/5",
    "grid place-items-center",
    "shadow-[0_6px_16px_rgba(15,23,42,0.12)]"
  ].join(" ")

  if (status === "sending") {
    return (
      <span className={shell} aria-label="Sending">
        <motion.span
          className="block h-3 w-3 rounded-full border-2 border-slate-300 border-t-[#1652f0]"
          animate={{ rotate: 360 }}
          transition={{ duration: 0.9, repeat: Infinity, ease: "linear" }}
        />
      </span>
    )
  }

  if (status === "delivered") {
    return (
      <span className={shell} aria-label="Delivered">
        <CheckCheck className="h-3 w-3 text-[#1652f0]" strokeWidth={2.8} />
      </span>
    )
  }

  if (status === "sent") {
    return null
  }

  // failed：可点
  return (
    <button
      type="button"
      onClick={onRetry}
      className={[
        shell,
        "cursor-pointer",
        "bg-white/80",
        "ring-1 ring-rose-200",
        "active:scale-[0.96] transition"
      ].join(" ")}
      aria-label="Failed, tap to retry"
      title="Failed · Tap to retry"
    >
      <AlertTriangle className="h-3 w-3 text-rose-600" strokeWidth={2.8} />
    </button>
  )
}



// ---------- Your existing Chat messages render (patched) ----------
type ChatListProps = {
	messages: ChatMessage[]
	pressTimerRef: React.MutableRefObject<number | null>
	openReactionBarForElement: (id: string, el: HTMLElement) => void
	setText: (t: string) => void
	setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>
	BubbleCornerStatus: React.FC<{ status?: "sending" | "sent" | "delivered" | "failed" | "route_unconfirmed" | "fingerprint_changed" | "first_fetch_pending"; onRetry: () => void }>
}




const VOICE_RELAY_OPEN_ERROR = 'Voice call could not open a temporary relay.'

/** Soft video: same limits as the native shells (SI rejects payloads over 12 000 base64 chars). */
const SOFT_VIDEO_LONG_EDGE = 320
const SOFT_VIDEO_MAX_JPEG_BYTES = 8_800
const SOFT_VIDEO_QUALITY_STEPS = [0.5, 0.4, 0.32, 0.25, 0.18]
/** Remote video is shown this long after its fastest observed transit (≈ audio delay). */
const REMOTE_VIDEO_PLAYOUT_DELAY_MS = 300
/** Video posts allowed on the way at once; a new frame is skipped beyond this. */
const SOFT_VIDEO_MAX_IN_FLIGHT = 3
/** Soft video capture interval (ms): 67 while the BV01 uplink is active; 200 on the BJP2 path. */
const SOFT_VIDEO_BJP2_CAPTURE_MS = 200
const SOFT_VIDEO_BV01_CAPTURE_MS = 67
/**
 * When to send `voice_media_caps_v1` after the call connects or video starts.
 * Control frames share the audio seq, and a late one is dropped by the reorder
 * buffer, so a single announcement was often lost.
 */
// CONTRACT-V4 r16 §3A.4 (D2): 0 / 500 / 1500 / 4000 / 8000 ms after active.
const MEDIA_CAPS_BURST_MS = [0, 500, 1500, 4000, 8000]

/** Browser counterpart of the shells' `[VideoStats]` 2 s window. */
function newSoftVideoStats() {
	return {
		windowStart: Date.now(),
		txCap: 0,
		txSent: 0,
		txFail: 0,
		txJpegBytes: 0,
		txEncodeMs: 0,
		txSendMs: 0,
		txOversize: 0,
		txBusy: 0,
		rxIn: 0,
		rxShown: 0,
		rxSuperseded: 0,
		rxBytes: 0,
		rxLatSum: 0,
		rxLatN: 0,
	}
}

function flushSoftVideoStats(stats: ReturnType<typeof newSoftVideoStats>, peerCaps: number): ReturnType<typeof newSoftVideoStats> {
	const now = Date.now()
	const seconds = (now - stats.windowStart) / 1000
	if (seconds < 2) return stats
	if (stats.txCap > 0 || stats.rxIn > 0) {
		const avg = (sum: number, n: number) => (n > 0 ? Math.round(sum / n) : 0)
		const fps = (n: number) => (n / Math.max(seconds, 0.1)).toFixed(1)
		const windowSummary = {
			seconds,
			peerCaps,
			mode: peerCaps >= 2 ? 'v2' : 'v1',
			txCap: stats.txCap,
			txSent: stats.txSent,
			txFail: stats.txFail,
			txOversize: stats.txOversize,
			txBusy: stats.txBusy,
			txFps: Number(fps(stats.txSent)),
			jpegAvgB: avg(stats.txJpegBytes, stats.txSent),
			encAvgMs: avg(stats.txEncodeMs, stats.txCap),
			sendAvgMs: avg(stats.txSendMs, stats.txSent + stats.txFail),
			rxIn: stats.rxIn,
			rxShown: stats.rxShown,
			rxSuperseded: stats.rxSuperseded,
			rxFps: Number(fps(stats.rxShown)),
			bytesAvgB: avg(stats.rxBytes, stats.rxIn),
			latAvgMs: avg(stats.rxLatSum, stats.rxLatN),
		}
		console.info([
			`[VideoStats] mode=${windowSummary.mode} peerCaps=${peerCaps}`,
			`tx cap=${stats.txCap} sent=${stats.txSent} fail=${stats.txFail} oversize=${stats.txOversize} busy=${stats.txBusy} fps=${fps(stats.txSent)}`,
			`jpegAvg=${windowSummary.jpegAvgB}B encAvg=${windowSummary.encAvgMs}ms sendAvg=${windowSummary.sendAvgMs}ms`,
			`| rx in=${stats.rxIn} shown=${stats.rxShown} superseded=${stats.rxSuperseded} fps=${fps(stats.rxShown)} bytesAvg=${windowSummary.bytesAvgB}B`,
			`latAvg=${windowSummary.latAvgMs}ms`,
		].join(' '))
		// M-1: keep the 2s window on window.__voicePeerVideo.stats (drop_console blinds console.info).
		try {
			const host = window as Window & { __voicePeerVideo?: Record<string, unknown> }
			const prev = host.__voicePeerVideo || {}
			const prevStats = (prev.stats && typeof prev.stats === 'object')
				? prev.stats as Record<string, unknown>
				: {}
			const totals = (prevStats.totals && typeof prevStats.totals === 'object')
				? prevStats.totals as Record<string, number>
				: {}
			host.__voicePeerVideo = {
				...prev,
				stats: {
					...prevStats,
					window: windowSummary,
					totals: {
						txCap: Number(totals.txCap || 0) + stats.txCap,
						txSent: Number(totals.txSent || 0) + stats.txSent,
						txFail: Number(totals.txFail || 0) + stats.txFail,
						txOversize: Number(totals.txOversize || 0) + stats.txOversize,
						txBusy: Number(totals.txBusy || 0) + stats.txBusy,
						rxIn: Number(totals.rxIn || 0) + stats.rxIn,
						rxShown: Number(totals.rxShown || 0) + stats.rxShown,
						rxSuperseded: Number(totals.rxSuperseded || 0) + stats.rxSuperseded,
					},
					at: now,
				},
				at: now,
			}
		} catch {
			/* diagnostics must not break video */
		}
	}
	return newSoftVideoStats()
}

/**
 * Draw the camera frame with its long edge at most SOFT_VIDEO_LONG_EDGE and
 * step JPEG quality (then size) down until it fits the relay limit.
 */
async function encodeSoftVideoJpeg(
	source: HTMLVideoElement,
	canvas: HTMLCanvasElement,
	ctx: CanvasRenderingContext2D,
): Promise<{ jpeg: Uint8Array; w: number; h: number } | null> {
	const srcW = source.videoWidth
	const srcH = source.videoHeight
	if (srcW < 2 || srcH < 2) return null
	let scale = Math.min(1, SOFT_VIDEO_LONG_EDGE / Math.max(srcW, srcH))
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const w = Math.max(16, Math.round(srcW * scale))
		const h = Math.max(16, Math.round(srcH * scale))
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w
			canvas.height = h
		}
		ctx.drawImage(source, 0, 0, w, h)
		for (const quality of SOFT_VIDEO_QUALITY_STEPS) {
			const blob = await new Promise<Blob | null>((resolve) => {
				canvas.toBlob((b) => resolve(b), 'image/jpeg', quality)
			})
			if (blob && blob.size > 64 && blob.size < SOFT_VIDEO_MAX_JPEG_BYTES) {
				return { jpeg: new Uint8Array(await blob.arrayBuffer()), w, h }
			}
		}
		scale *= 0.8
	}
	return null
}

const discardCallSetup = (call: BrowserVoiceCall | null) => {
	if (call) finishBrowserVoiceCall(call, {cause: 'setup_failed', notifyPeer: false})
}

/** Resolve active account owner EOA for presence rounds; empty if missing/mismatched. */
function resolvePresenceOwnerAccount(
	profilesList: profile[] | undefined,
	privateKeyArmor: string,
	shell: boolean,
): string {
	const profileKeyId = (profilesList?.[0]?.keyID || '').trim().toLowerCase()
	if (!profileKeyId || !ethers.isAddress(profileKeyId)) return ''
	const storedKeyId = (CoNET_Data?.profiles?.[0]?.keyID || '').trim().toLowerCase()
	if (storedKeyId && storedKeyId !== profileKeyId) return ''
	if (!shell) {
		const keyEoa = (accountEoaFor(privateKeyArmor) || '').trim().toLowerCase()
		if (!keyEoa || keyEoa !== profileKeyId) return ''
	} else {
		const shellEoa = (shellPublicEoaOrEmpty() || '').trim().toLowerCase()
		if (shellEoa && shellEoa !== profileKeyId) return ''
	}
	return profileKeyId
}

function stopTracksSafely(stream: MediaStream | null): void {
	let tracks: MediaStreamTrack[] = []
	try { tracks = stream?.getTracks() || [] } catch { return }
	for (const track of tracks) {
		try { track.stop() } catch { /* keep releasing the remaining tracks */ }
	}
}

function ChatInterface({ onBack, chatData, privateKey, autoVoiceCallAction, autoVoiceCallOffer, onAutoVoiceCallActionHandled, onAutoVoiceRejectDone, handoffVoiceError, onHandoffVoiceErrorConsumed, onVoiceCallActive, onShowThread, threadHidden = false, voiceCallOwnedElsewhere = false, hiddenInstance = false, draftWriteQueue }: ChatProps) {
	const navigate = useNavigate()
	const chatRouteVisible = useLocation().pathname.toLowerCase() === '/chat'
	const [text, setText] = useState("")
	 
  	const {
		profiles,
		setProfiles,
		setShowFooter,
		allNodes,
		setGossip,
		gossip,
		charts,
		currencyData = {} as Record<string, number>,
		usdcbalance = 0,
		setScanData,
	} = useDaemonContext()
	const { resolvePeerSearchResult, ensureProfilesForAddresses, lookupByAddress, avatarImgUrl } = useBeamioTagDatabase()
	


	const [messages, setMessages] = useState<ChatMessage[]>(() => settleStaleSending(chatData.messages, CHAT_PAGE_START_MS))
	//logout clears the rendered conversation (lockChatLocalOnLogout dispatches this event).
	useEffect(() => {
		const onLocked = () => setMessages([])
		window.addEventListener("beamio:chat-locked", onLocked)
		return () => window.removeEventListener("beamio:chat-locked", onLocked)
	}, [])
	// Local library first screen : once the library serves reads (migration switched or purged), the
	// newest text rows are merged into the list. Media rows are not in the library response; they stay with the list.
	const [libraryOlderPending, setLibraryOlderPending] = useState(false)
	const [historyRereadTick, setHistoryRereadTick] = useState(0)
	const [localHistoryRead, setLocalHistoryRead] = useState<LocalHistoryRead>({ kind: 'not_read' })
	//a history client not ready yet (not_read) is read again once it is ready: 1 s steps, up to 10 times; the read result replaces not_read.
	useEffect(() => {
		if (localHistoryRead.kind !== 'not_read' || historyRereadTick >= 10) return
		const timer = window.setTimeout(() => setHistoryRereadTick((t) => t + 1), 1000)
		return () => window.clearTimeout(timer)
	}, [localHistoryRead.kind, historyRereadTick])
	// the worker becoming ready also asks for a re-read. The 1 s steps above stop after 10 tries (~10 s); a worker that is ready later
	// still gets the conversation read. The re-read runs the same effect as a tick; it changes nothing else.
	useEffect(() => onWorkerReady(() => setHistoryRereadTick((t) => t + 1)), [])
	const unknownStateRetryRef = useRef(0)
	useEffect(() => {
		let cancelled = false
		const address = chatData.address
		if (!address) return
		void (async () => {
			// G1-b: the library read does not wait for the whole preheat (its tail signal may never come: ~90 s). The library state is read FIRST; a library that already answers
			// (switched / purged) is read at once, anything else joins the prepared history for at most PREHEAT_JOIN_MAX_MS (chatPreheat.ts preheatWaitPlan)
			const stateBefore = await readLibraryStateBounded(localChatMigrationState) // bounded: no answer within the bound is "unknown" (null), which then takes the 3 s join below
			const waitPlan = preheatWaitPlan(stateBefore)
			let waited = false
			if (waitPlan.wait && chatPreheatState() === 'requested') {
				await awaitBounded(awaitChatPreheat(), waitPlan.boundMs)
				waited = true
			}
			if (cancelled) return
			// the state is read AGAIN after a wait, and `migrated` is computed from THAT: a state that was unknown before and `switched` now must merge the library page (freeze blocker 1)
			const state = resolveLibraryState(stateBefore, waited ? await readLibraryStateBounded(localChatMigrationState) : stateBefore)
			const migrated = isMigratedState(state)
			if (cancelled) return
			const el = scrollRef.current
			const viewport = viewportForScroller({
				clientWidth: el?.clientWidth ?? 0,
				clientHeight: el?.clientHeight ?? 0,
				rootFontSizePx: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16,
				innerWidth: window.innerWidth,
				innerHeight: window.innerHeight,
			})
			// a failed read is unreadable, never a silent empty history
			const page = await openLocalChatPage(address, viewport).catch(() => null)
			// the page's own read result, for every chat: a read without items is empty, a failed or non-local read is unreadable
			const readResult = historyReadOf(await readLocalChatHistory(address, viewport))
			if (!cancelled) setLocalHistoryRead(readResult)
			// still unknown although the library page came back local: ask once more shortly (the read above may have run before the state was known); at most MAX_UNKNOWN_STATE_RETRIES per mount
			if (!cancelled && unknownStateRetryOf({ state, pageLocal: !!page && page.source === 'local', retries: unknownStateRetryRef.current })) {
				unknownStateRetryRef.current += 1
				window.setTimeout(() => setHistoryRereadTick((t) => t + 1), UNKNOWN_STATE_RETRY_MS)
			}
			if (!migrated || cancelled || !page || page.source !== 'local') return
			setLibraryOlderPending(page.olderState === 'pending')
			// the pending state ends only when the library's full sync has run; run it once (not awaited), then read once more.
			// (no `cancelled` gate on the callback: a later read of this effect must still see the finished sync; a state set after unmount is a no-op)
			void followUpOlderPending(page.olderState, localHistorySyncOnce, () => setHistoryRereadTick((t) => t + 1))
			const entries = page.items
				.filter((it) => it.kind === 'text' && typeof it.body === 'string')
				.map((it) => ({ seq: 0, ts: it.sortTs, peer: address, dir: it.dir, body: it.body as string }))
			if (entries.length) setMessages((prev) => {
				return mergeHistoryEntriesIntoMessages(prev, entries).messages
			})
		})()
		return () => {
			cancelled = true
		}
	}, [chatData.address, historyRereadTick])

	const scrollRef = useRef<HTMLDivElement | null>(null)
	const {
		setRef: setHeaderScrollRef,
		setLayerRef: setHeaderLayerRef,
		showCapsuleNow,
	} = useScrollCapsuleOpacity(true)
	const setChatScrollRef = useCallback((node: HTMLDivElement | null) => {
		scrollRef.current = node
		setHeaderScrollRef(node)
	}, [setHeaderScrollRef])
	const inputRef = useRef<HTMLTextAreaElement | null>(null)
	/** CJK / non-Latin IME: Enter confirms candidates — must not send while composing. */
	const imeComposingRef = useRef(false)
	/** After send, ignore compositionend / onChange / beforeinput echoes that re-fill the cleared textarea. */
	const suppressImeEchoRef = useRef(false)
	const suppressImeEchoTimerRef = useRef<number | null>(null)
	/** Remount textarea after send so WebKit/IME cannot keep composing into a cleared controlled value. */
	const [inputSession, setInputSession] = useState(0)
	/** Guard rapid double-tap / IME echo re-send of the same body. */
	const lastSentGuardRef = useRef<{ text: string; at: number }>({ text: '', at: 0 })
	const recordingStartedAtRef = useRef(0)
	const recordingTimerRef = useRef<number | null>(null)
	const voiceLevelRafRef = useRef<number | null>(null)
	const voiceAnalyserRef = useRef<AnalyserNode | null>(null)
	const voiceAudioContextRef = useRef<AudioContext | null>(null)
	const remoteVoiceAnalyserRef = useRef<AnalyserNode | null>(null)
	const remoteVoiceAudioContextRef = useRef<AudioContext | null>(null)
	const [isRecordingVoice, setIsRecordingVoice] = useState(false)
	const [voiceStopping, setVoiceStopping] = useState(false)
	// One gate per page: a voice draft that appears from a stop is silent for a short time (voiceComposerAction.ts).
	const [voiceGate] = useState(() => createVoiceSendGate(() => performance.now()))
	// The recording session of the page (services/voiceRecorderSession.ts), set from the start click until it ends.
	const voiceSessionRef = useRef<RecordingSession | null>(null)
	const voiceStartLockRef = useRef(false)
	const voiceStoppingRef = useRef(false)
	// the voice send's account and conversation, read when its failure is shown
	const voiceSessionKeyRef = useRef('')
	// native call live (contract C3): read in the same event turn, never through a render, by the recording gate
	const nativeLiveRef = useRef(false)
	// The mode a press was made in; a click in another mode is ignored (voiceComposerAction.ts).
	const voicePressRef = useRef(createPressRecord())
	// The upload of a voice draft: aborted when the page unmounts; the draft stays and can be sent again.
	const voiceUploadAbortRef = useRef<AbortController | null>(null)
	// The latest call state for the recording guard, read by the session without a render.
	const voiceLatestRef = useRef<{ call: string; incoming: boolean }>({ call: 'idle', incoming: false })
	const [voiceDurationMs, setVoiceDurationMs] = useState(0)
	const [voiceRecordedBytes, setVoiceRecordedBytes] = useState(0)
	const [voiceLevelSamples, setVoiceLevelSamples] = useState<number[]>([])
	const [remoteVoiceLevelSamples, setRemoteVoiceLevelSamples] = useState<number[]>([])
	const [voiceCallMinimized, setVoiceCallMinimized] = useState(false)
	const [voiceSpeakerOn, setVoiceSpeakerOn] = useState(true)
	const [voiceInCallToolsExpanded, setVoiceInCallToolsExpanded] = useState(true)
	const [voiceInCallElapsedMs, setVoiceInCallElapsedMs] = useState(0)
	const [voiceVideoNote, setVoiceVideoNote] = useState<string | null>(null)
	/** Soft remote FaceTime surface — object URL of last BJPG JPEG (not soft-seed). */
	const [remoteVoiceVideoUrl, setRemoteVoiceVideoUrl] = useState<string | null>(null)
	const [peerVoiceVideoEnabled, setPeerVoiceVideoEnabled] = useState(false)
	const [softLocalVideoOn, setSoftLocalVideoOn] = useState(false)
	// the unsent recording and file drafts of this conversation live outside the component (mediaDraftHolder.ts)
	const draftWallet = String(profiles?.[0]?.keyID || '')
	const draftPeer = String(chatData?.address || '')
	// The draft a multi-file shell pick belongs to, read live before each of its files (see addChatFiles).
	const shellPickScopeRef = useRef({ wallet: draftWallet, peer: draftPeer })
	shellPickScopeRef.current = { wallet: draftWallet, peer: draftPeer }
	const imageJobs = useRef(new Set<AbortController>())
	useLayoutEffect(() => {
		const jobs = imageJobs.current
		const cancel = () => { jobs.forEach(job => job.abort()); jobs.clear() }
		window.addEventListener('pagehide', cancel)
		return () => { window.removeEventListener('pagehide', cancel); cancel() }
	}, [draftWallet, draftPeer])
	const voiceHeld = useSyncExternalStore(subscribeDrafts, () => heldVoice(draftWallet, draftPeer))
	const voiceDraftBlob = voiceHeld?.recording ?? null
	const voiceSending = voiceHeld?.sending ?? false
	const [voiceError, setVoiceError] = useState<string | null>(null)
	const [voiceCallState, setVoiceCallState] = useState<'idle' | 'outgoing' | 'ended'>('idle')
	const [voiceCallMuted, setVoiceCallMuted] = useState(false)
	const voiceCallMutedRef = useRef(false)
	voiceCallMutedRef.current = voiceCallMuted
	const [incomingVoiceAction, setIncomingVoiceAction] = useState<'idle' | 'accepting' | 'declining'>('idle')
	// The two ids of the call being accepted; a pre-connect cancel of another call must not end this one.
	const incomingAcceptIdsRef = useRef<{ callId: string; sessionId: string } | null>(null)

	// Safety net: permanent "No microphone" must never stick inside CashTrees shell
	// (Telecom NotFound / empty enumerate). Rewrite to the temporary banner.
	useEffect(() => {
		if (
			voiceError === 'No microphone was found on this device.' &&
			isCashTreesNativeWebView()
		) {
			setVoiceError('Microphone is temporarily unavailable. End the call and try again.')
		}
	}, [voiceError])
	const voiceCallSessionRef = useRef<string | null>(null)
	const voiceCallOfferRef = useRef<{
		callId: string
		/** Ring ID of the call: offer index, push handle, call record key. */
		sessionId: string
		proto?: 4
		/** Caller EOA on inbound offers; used as the hangup peer. */
		from?: string
		timestamp?: number
		expiresAt?: number
	} | null>(null)
	const locallyEndedVoiceSessionsRef = useRef<Set<string>>(new Set())
	// iOS shell: our dial waits for the shell's `callDialerStarted` (utils/nativeDialerAck.ts).
	const nativeDialerAckRef = useRef<{
		callId: string
		sessionId: string
		peerAddress: string
		dispatchedAt: number
	} | null>(null)
	const nativeDialerAckTimerRef = useRef<number | null>(null)
	// Dial reserve (contract C1, C2): the waiter for the shell's prepare answer, set at the dispatch of prepareSystemCall.
	const prepareWaiterRef = useRef<PrepareWaiter | null>(null)
	// Native call live (contract C3, C4): the shell says whether a call is live on this device. It disables the call button and nothing else.
	const [nativeCallLive, setNativeCallLive] = useState(false)
	// Cold start and every return to the foreground ask the shell (C4). An old shell's refusal or silence reads as no native call.
	useEffect(() => {
		if (!isCashTreesNativeWebView()) return
		let active = true
		const ask = () => {
			void queryNativeCallLive().then((live) => {
				if (active) {
					nativeLiveRef.current = live
					setNativeCallLive(live)
				}
			})
		}
		ask()
		const onVisible = () => {
			if (document.visibilityState === 'visible') ask()
		}
		document.addEventListener('visibilitychange', onVisible)
		return () => {
			active = false
			document.removeEventListener('visibilitychange', onVisible)
		}
	}, [])
	// Browser dialer: the call window stays up while the busy tone plays, then closes.
	const busyHoldTimerRef = useRef<number | null>(null)
	const pageVisibleSinceRef = useRef(0)
	useEffect(() => {
		const onVisibility = () => {
			if (document.visibilityState === 'visible') pageVisibleSinceRef.current = Date.now()
		}
		document.addEventListener('visibilitychange', onVisibility)
		return () => {
			document.removeEventListener('visibilitychange', onVisibility)
			if (nativeDialerAckTimerRef.current !== null) window.clearTimeout(nativeDialerAckTimerRef.current)
			if (busyHoldTimerRef.current !== null) window.clearTimeout(busyHoldTimerRef.current)
		}
	}, [])
	const clearNativeDialerAck = useCallback(() => {
		nativeDialerAckRef.current = null
		if (nativeDialerAckTimerRef.current !== null) {
			window.clearTimeout(nativeDialerAckTimerRef.current)
			nativeDialerAckTimerRef.current = null
		}
	}, [])
	// The native dialer did not start, so nothing native will cancel or time out
	// the offer: cancel it from the page (the callee would ring a full minute).
	// endVoiceCall skips its own cancel when the shell already posted one.
	const cancelDialWithoutNativeDialer = useCallback((
		reason: string,
		ids: { callId: string; sessionId: string; peerAddress: string },
	) => {
		clearNativeDialerAck()
		console.info(`[voiceCall] native dialer ${reason}; page cancels callId=${ids.callId.slice(0, 8)}`)
		void endVoiceCallRef.current?.('cancelled', true, {
			callId: ids.callId,
			sessionId: ids.sessionId,
			peerAddress: ids.peerAddress,
		})
	}, [clearNativeDialerAck])
	const checkNativeDialerAck = useCallback(function check() {
		nativeDialerAckTimerRef.current = null
		const pending = nativeDialerAckRef.current
		if (!pending) return
		// The call already ended or another one started.
		if (!sameCallId(voiceCallOfferRef.current?.callId, pending.callId)) {
			nativeDialerAckRef.current = null
			return
		}
		const { overdue, waitMs } = nativeDialerAckOverdue({
			dispatchedAt: pending.dispatchedAt,
			visibleSince: pageVisibleSinceRef.current,
			now: Date.now(),
			hidden: document.visibilityState === 'hidden',
		})
		if (overdue) {
			cancelDialWithoutNativeDialer('did not answer', pending)
			return
		}
		nativeDialerAckTimerRef.current = window.setTimeout(check, waitMs)
	}, [cancelDialWithoutNativeDialer])
	const voiceAcceptHandledRef = useRef<Set<string>>(new Set())
	const [liveVoiceSessionId, setLiveVoiceSessionId] = useState('')
	/**
	 * The peer accepted (or we accepted) and media may flow. The call screen label
	 * must follow this, not only the persisted phone-call record: the record is
	 * written by a separate state update, and the label used to read nothing else,
	 * so any delay or failure in that write left "Ringing" up for a live call.
	 */
	const [voiceCallAnswered, setVoiceCallAnswered] = useState(false)
	/** Same as `voiceCallAnswered`, for timers that fire after the render they were set in. */
	const voiceCallAnsweredRef = useRef(false)
	voiceCallAnsweredRef.current = voiceCallAnswered
	/** Browser call: the media SSE went quiet and is being reopened. */
	const [voiceReconnecting, setVoiceReconnecting] = useState(false)
	/** Browser call link health (see the watchdog effect below). */
	const voiceLinkRef = useRef<VoiceLinkState>(newVoiceLinkState(0))
	const voiceCallKeyRef = useRef<Uint8Array | null>(null)
	const voiceCallPeerSessionRef = useRef<string | null>(null)
	const voicePeerRouteRef = useRef<string>('')
	/** Verified peer EOA for frame metadata (`to`); dialer = page address, callee = recovered caller. */
	const voicePeerWalletRef = useRef<string>('')
	const voiceCaptureStopRef = useRef<(() => void) | null>(null)
	const capsBurstCancelRef = useRef<(() => void) | null>(null)
	const softVideoCaptureStopRef = useRef<(() => void) | null>(null)
	const softLocalVideoStreamRef = useRef<MediaStream | null>(null)
	const softLocalVideoElRef = useRef<HTMLVideoElement | null>(null)
	const softVideoFrameIdRef = useRef(0)
	/** Peer camera on/off + late-frame filter (see voicePeerVideoGate). */
	const peerVideoGateRef = useRef(newPeerVideoGate())
	/** Bumped on every local camera on/off, so a pending "off" repeat stops once the camera is back on. */
	const softVideoToggleGenRef = useRef(0)
	const remoteVideoBlobUrlRef = useRef<string | null>(null)
	/** Peer's announced video capability (`voice_media_caps_v1`); 0 = older peer. */
	const peerVideoCapsRef = useRef(0)
	/** Peer's declared video codecs (`voice_media_caps_v1`), preference order; empty = not announced. */
	const peerVideoCodecsRef = useRef<string[]>([])
	/** BV01 uplink and downlink for this call; null until negotiated or until the first BV01 packet arrives. */
	const bv01UplinkRef = useRef<Bv01VideoUplink | null>(null)
	const bv01DownlinkRef = useRef<Bv01VideoDownlink | null>(null)
	const bv01StartingRef = useRef(false)
	/** Next split-seq video number (offset from VOICE_VIDEO_SEQ_BASE). */
	const softVideoSeqRef = useRef(0)
	/** Remote frame pacing: capture time of the newest frame shown, fastest transit seen. */
	const remoteVideoShownCaptureRef = useRef(0)
	const remoteVideoMinDeltaRef = useRef<number | null>(null)
	/** Remote frames go straight to this element; only the first frame touches React state. */
	const remoteVideoImgRef = useRef<HTMLImageElement | null>(null)
	const remoteVideoHasFrameRef = useRef(false)
	const sendMediaCapsRef = useRef<(reason: string) => void>(() => {})
	/** Sends the caps several times (MEDIA_CAPS_BURST_MS) while this call stays live. */
	const announceMediaCapsRef = useRef<(reason: string) => void>(() => {})
	/** callId whose connect announcement already went out. */
	const mediaCapsAnnouncedCallRef = useRef('')
	/** r5: who sends caps for one call (pending until the Worker answers the Opus opt-in). */
	const capsOwnerRef = useRef<{ callId: string; owner: CapsOwner }>({ callId: '', owner: 'pending' })
	const capsSenderNow = (): ReturnType<typeof capsSenderFor> => {
		const offer = voiceCallOfferRef.current
		const callId = offer?.callId || ''
		const owner: CapsOwner = capsOwnerRef.current.callId && sameCallId(capsOwnerRef.current.callId, callId)
			? capsOwnerRef.current.owner
			: 'pending'
		return capsSenderFor({ proto: offer?.proto, nativeWebView: isCashTreesNativeWebView(), owner })
	}
	const softVideoStatsRef = useRef(newSoftVideoStats())
	const voiceCallStreamRef = useRef<MediaStream | null>(null)
	/** Android: open mic while Telecom is still RINGING (MODE_RINGTONE). */
	const androidIncomingMicPrewarmRef = useRef<MediaStream | null>(null)
	const androidIncomingMicPrewarmSessionRef = useRef<string | null>(null)
	const voicePlaybackRef = useRef<VoicePlaybackBuffer | null>(null)
	/** r4: call audio mode reported by the Worker. 'bopu' switches the capture to PCM frames and the playout to a Worker pull. */
	const voiceAudioModeRef = useRef<'bopu' | 'bpcm'>('bpcm')
	const opusPlayoutRef = useRef<{ timer: number; busy: boolean } | null>(null)
	/** r8: starts the Opus playout pull for a call that has opted in (the Worker answers empty while its source is BPCM). */
	const opusPlayoutStartRef = useRef<((callId: string) => void) | null>(null)
	useEffect(() => {
		const stopPlayout = () => {
			const current = opusPlayoutRef.current
			if (current) window.clearInterval(current.timer)
			opusPlayoutRef.current = null
		}
		const startPlayout = (eventCallId: string) => {
			stopPlayout()
			// Playout clock: pull due frames from the Worker (at most a few per tick) into the playback buffer.
			const state: { timer: number; busy: boolean } = { timer: 0, busy: false }
			state.timer = window.setInterval(() => {
				if (state.busy || opusPlayoutRef.current !== state) return
				state.busy = true
				void (async () => {
					try {
						for (let i = 0; i < 4; i++) {
							const pcm = await pullWorkerVoicePcm(eventCallId, Date.now())
							if (!pcm || opusPlayoutRef.current !== state) break
							voicePlaybackRef.current?.pushPcmSamples(int16ToFloat32(pcm), VOICE_OPUS_SAMPLE_RATE)
						}
					} finally {
						state.busy = false
					}
				})()
			}, 20)
			opusPlayoutRef.current = state
		}
		opusPlayoutStartRef.current = startPlayout
		const unsubscribe = onVoiceAudioMode(({ callId: eventCallId, mode }) => {
			if (!sameCallId(eventCallId, voiceCallOfferRef.current?.callId)) return
			voiceAudioModeRef.current = mode
		})
		return () => {
			unsubscribe()
			stopPlayout()
			opusPlayoutStartRef.current = null
			voiceAudioModeRef.current = 'bpcm'
		}
	}, [])
	const voiceFrameSeqRef = useRef(0)
	const voiceFrameSendFailuresRef = useRef(0)
	const voiceReceiveSessionRef = useRef<string | null>(null)
	const voiceRxReorderRef = useRef<VoiceRxReorderBuffer<() => Promise<void>> | null>(null)
	const voiceRxQueueRef = useRef<VoiceRxSerialQueue | null>(null)
	const resetVoiceRx = () => {
		const initialNext = voiceCallOfferRef.current?.proto === 4 && voiceReceiveSessionRef.current ? 1 : undefined
		voiceRxReorderRef.current?.reset(initialNext)
		voiceRxQueueRef.current?.clear()
	}
	const nativeV4ActiveAppliedRef = useRef('')
	const voiceControllerRef = useRef<VoiceCallController | null>(null)
	const browserCallRef = useRef<BrowserVoiceCall | null>(null)
	const stopBrowserMediaRef = useRef((_reason?: 'lock' | 'logout') => {})
	const accessLossEndedCallsRef = useRef(new WeakSet<BrowserVoiceCall>())
	const closeBrowserViewRef = useRef<(reason: BrowserCallEnd) => void>(() => {})
	const voiceCallStartingRef = useRef(false)
	/**
	 * Bumped by every `endVoiceCall`. A call that is still being set up (route lookup,
	 * offer, mailbox listen) compares it after each await: pressing Cancel before the
	 * offer was posted must stop the setup, and pressing it while the offer is being
	 * posted must still tell the callee, or their phone rings for a call the caller
	 * has already abandoned.
	 */
	const voiceStartTokenRef = useRef(0)
	// The call button's pending state for the dial whose startToken is this value (null when no dial is being placed).
	const [dialPendingToken, setDialPendingToken] = useState<number | null>(null)
	const voiceMediaStartingRef = useRef(false)
	const voiceCallLiveRef = useRef(false)
	/** Desktop: open the mic on the Call click, not when the peer answers. */
	const outgoingMicPreopenRef = useRef<MediaStream | null>(null)
	// leaving the page stops a microphone that was pre-opened for a call and empties the slot (micPrewarm.ts)
	useEffect(() => () => releaseMicPreopen({ get: () => outgoingMicPreopenRef.current, set: (stream) => { outgoingMicPreopenRef.current = stream } }, stopTracksSafely), [])
	const [voiceCallConnecting, setVoiceCallConnecting] = useState(false)
	/** Browser: a dial failed before ringing; the call window shows why until End. */
	const [voiceDialFailed, setVoiceDialFailed] = useState(false)
	/** the update prompt of an old shell, opened only by a tap on the call button */
	const [showCallUpgrade, setShowCallUpgrade] = useState(false)
	/** Browser call window ringback / busy tone (the native shells play their own). */
	const callTonesRef = useRef<CallTonePlayer | null>(null)
	const ensureCallTones = useCallback((): CallTonePlayer => {
		if (!callTonesRef.current) callTonesRef.current = new CallTonePlayer()
		return callTonesRef.current
	}, [])
	useEffect(() => () => {
		callTonesRef.current?.destroy()
		callTonesRef.current = null
	}, [])

	const stopAndroidIncomingMicPrewarm = useCallback((onlySessionId?: string | null) => {
		const session = androidIncomingMicPrewarmSessionRef.current
		if (onlySessionId && session && !sameCallId(session, onlySessionId)) return
		const stream = androidIncomingMicPrewarmRef.current
		androidIncomingMicPrewarmRef.current = null
		androidIncomingMicPrewarmSessionRef.current = null
		stream?.getTracks().forEach((track) => {
			try {
				track.stop()
			} catch {
				/* ignore */
			}
		})
	}, [])

	const takeAndroidIncomingMicPrewarm = useCallback((sessionId: string): MediaStream | null => {
		const stream = androidIncomingMicPrewarmRef.current
		const live =
			sameCallId(androidIncomingMicPrewarmSessionRef.current, sessionId) &&
			Boolean(stream?.getAudioTracks().some((t) => t.readyState === 'live'))
		if (!live || !stream) return null
		androidIncomingMicPrewarmRef.current = null
		androidIncomingMicPrewarmSessionRef.current = null
		return stream
	}, [])

	useEffect(() => {
		onVoiceCallActive?.(voiceCallState === 'outgoing')
	}, [onVoiceCallActive, voiceCallState])

	// The call surface is owned by this mounted Chat instance. Do not infer
	// "minimized" from a transient thread/router state: opening the call can
	// update the parent chat state before the relay has finished, which used to
	// hide the PWA call surface and leave only the "Calling" bubble visible.
	// Minimize is now changed only by the explicit minimize/reveal actions.

	const pendingShowActiveCallRef = useRef(false)
	// Read by the global native listeners below, so they need no effect dependency.
	const voiceCallOwnedElsewhereRef = useRef(voiceCallOwnedElsewhere)
	voiceCallOwnedElsewhereRef.current = voiceCallOwnedElsewhere
	const hiddenInstanceRef = useRef(hiddenInstance)
	hiddenInstanceRef.current = hiddenInstance
	// Must be declared before any effect that closes over it — TDZ crash blanked
	// the soft-dial chat thread (`Cannot access 'incomingVoiceOffer' before initialization`).
	const [incomingVoiceOffer, setIncomingVoiceOffer] = useState<Record<string, any> | null>(null)
	const [incomingCaller, setIncomingCaller] = useState<{
		address: string
		tag: string
		claimedTag: string
		claimedAddress: string
		identityWarning: string
	} | null>(null)
	const revealActiveVoiceCall = useCallback(() => {
		onShowThread?.()
		setVoiceCallMinimized(false)
		navigate('/chat')
	}, [navigate, onShowThread])
	useEffect(() => {
		const onShowActiveCall = (event: Event) => {
			const detail = (event as CustomEvent<{ action?: string }>).detail
			if (detail?.action !== 'showActiveVoiceCall') return
			if (voiceCallOwnedElsewhereRef.current) return
			// After Hang Up, ignore shell "show active" until a real new call starts.
			// Queuing while idle reopened the full-screen dialer on a late callAnswered.
			if (voiceCallState !== 'outgoing') {
				const hasLiveOffer = Boolean(
					voiceCallOfferRef.current?.sessionId ||
					voiceCallSessionRef.current ||
					incomingVoiceOffer?.sessionId,
				)
				if (!hasLiveOffer) return
				pendingShowActiveCallRef.current = true
				return
			}
			revealActiveVoiceCall()
		}
		window.addEventListener('cashtreesandroid', onShowActiveCall)
		window.addEventListener('cashtreesios', onShowActiveCall)
		return () => {
			window.removeEventListener('cashtreesandroid', onShowActiveCall)
			window.removeEventListener('cashtreesios', onShowActiveCall)
		}
	}, [incomingVoiceOffer, revealActiveVoiceCall, voiceCallState])
	useEffect(() => {
		if (voiceCallState !== 'outgoing' || !pendingShowActiveCallRef.current) return
		pendingShowActiveCallRef.current = false
		revealActiveVoiceCall()
	}, [revealActiveVoiceCall, voiceCallState])
	const fileJobs = useSyncExternalStore(subscribeDrafts, () => heldFiles<ChatFileJob>(draftWallet, draftPeer))
	/** writes to the drafts of the conversation this callback was made for: a late upload result goes to its own conversation */
	const setFileJobs = useCallback((update: (previous: ChatFileJob[]) => ChatFileJob[]) => updateHeldFiles<ChatFileJob>(draftWallet, draftPeer, update), [draftWallet, draftPeer])
	const storageDataRef = useRef<((immediate?: boolean) => Promise<void>) | null>(null)
	/** the write of the `sending` message of the send in progress (send() waits for it before the network send). */
	const storedSendingRef = useRef<Promise<void> | null>(null)
	/** the draft autosaver of the open conversation (chatDraftStore.ts); null while the draft store cannot be made (no account yet). */
	const draftAutosaverRef = useRef<DraftAutosaver | null>(null)
	/** the durable send queue of the open conversation (sendQueue.ts); null while there is no account yet. */
	const sendQueueRef = useRef<SendQueue | null>(null)
	/** sendIds of the messages the user removed on purpose in this conversation (tombstones, written with the row; see chatRowMerge.tombstonesOf) */
	const removedSendIdsRef = useRef<Set<string>>(new Set(chatData.removedSendIds ?? []))
	/** sendIds whose sent / delivered state this page has already written to the account record (no second write of the same state) */
	const sentStateWrittenRef = useRef<Set<string>>(new Set())
	/** sendIds whose message the history worker has ACKed into the local library (senderCopy.ts: in library mode that, not the record write, is the sender's copy) */
	const libraryAckedRef = useRef<Set<string>>(new Set())
	const libraryAckInFlightRef = useRef<Map<string, Promise<boolean>>>(new Map())
	// sendIds that show the "backup pending" notice
	const [backupPendingIds, setBackupPendingIds] = useState<ReadonlySet<string>>(() => new Set())
	// displayed inbound messages whose library write is not confirmed (inboundDurable.ts): their status line says "not saved" until the page saved them (it clears itself)
	const unsavedInboundIds = useSyncExternalStore(subscribeUnsavedInbound, unsavedInboundSendIds, unsavedInboundSendIds)
	const remoteUnsentInboundIds = useSyncExternalStore(subscribeUnsavedInbound, remoteUnsentInboundSendIds, remoteUnsentInboundSendIds)
	const fileInputRef = useRef<HTMLInputElement | null>(null)
	const photoInputRef = useRef<HTMLInputElement | null>(null)
	const cameraInputRef = useRef<HTMLInputElement | null>(null)
	const cameraRequestIdRef = useRef<string | null>(null)
	const nativeCameraChunksRef = useRef<{ requestId: string; mimeType: string; chunks: string[] } | null>(null)
	const nativePhotoChunksRef = useRef<{ requestId: string; mimeType: string; filename?: string; chunks: string[] } | null>(null)
	const addChatFilesRef = useRef<((incoming: File[], dropFolderHint?: string | null, source?: 'drop' | 'picker' | 'camera') => void | Promise<void>) | null>(null)
	const [fileError, setFileError] = useState<string | null>(null)
	const [nativeCameraProcessing, setNativeCameraProcessing] = useState(false)
	const [fileDropActive, setFileDropActive] = useState(false)
	/** Nested dragenter/leave depth on the chat shell — avoids clearing the overlay when React remounts children under the cursor (relatedTarget often null). */
	const fileDragDepthRef = useRef(0)
	const [cameraStream, setCameraStream] = useState<MediaStream | null>(null)
	const [cameraRecording, setCameraRecording] = useState(false)
	const cameraRecorderRef = useRef<MediaRecorder | null>(null)
	const cameraChunksRef = useRef<Blob[]>([])
	const cameraPreviewRef = useRef<HTMLVideoElement | null>(null)
	const [chatError, setChatError] = useState<string | null>(null)
	// send notices belong to their message bubble (not to the banner at the bottom): message id -> notice, shown under that bubble until the message is sent
	const [bubbleNotes, setBubbleNotes] = useState<BubbleNotes>({})
	const noteOnBubble = (id: string, text: string) => setBubbleNotes(prev => withBubbleNote(prev, id, text))
	const clearBubbleNote = (id: string) => setBubbleNotes(prev => withoutBubbleNote(prev, id))
	// The local history read is reported independently. Legacy PGP readiness flags do not gate the page or start PGP retries.
	const localHistorySignal = historySignalOf(localHistoryRead)
	useEffect(() => () => { chatCryptoDecryptGate.enabled = false }, [])
	const chatCryptoAvail = chatCryptoAvailabilityOf(cryptoInputOf({ localHistoryReadable: localHistorySignal.localHistoryReadable, localHistoryEmpty: localHistorySignal.localHistoryEmpty }))
	const chatCryptoNotice = cryptoNoticeOf(chatCryptoAvail, 0)
	const chatActionsRef = useRef(true)
	chatActionsRef.current = cryptoActionsEnabled(chatCryptoAvail)
	chatCryptoDecryptGate.enabled = chatActionsRef.current
	const chatCryptoActionsOn = chatActionsRef.current

	const upsertPhoneCallRecord = useCallback((patch: PhoneCallRecord) => {
		// Also remember the answer in memory: an older copy of the profile can still be
		// written over this row, and the hang-up must then read "Call ended", not "Call cancelled".
		if (patch.status === 'answered') noteCallAnsweredHere(patch.callId, patch.sessionId, Number(patch.answeredAt) || Date.now())
		// Prefer CoNET_Data — React `profiles` can be stale when reject lands after quiet disconnect.
		const dataProfiles = CoNET_Data?.profiles
		const currentProfiles = Array.isArray(dataProfiles) && dataProfiles.length
			? dataProfiles
			: (Array.isArray(profiles) ? profiles : [])
		if (!currentProfiles.length) return
		const current: PhoneCallRecord[] = Array.isArray(currentProfiles[0].phoneCalls) ? currentProfiles[0].phoneCalls : []
		const previous = findPhoneCallByIds(current, patch)
		const mergedRow = mergePhoneCallRecord(previous, {
			...patch,
			createdAt: previous?.createdAt ?? patch.createdAt,
		})
		if (!mergedRow) return
		// A replayed offer for a call the shell already ended must not ring the record.
		const merged = withSettledIncomingOutcome(mergedRow)
		const nextProfiles = currentProfiles.slice()
		nextProfiles[0] = {
			...currentProfiles[0],
			// The module record may hold an empty or older chat list: the React profile's chats are kept (same account; union by address).
			chats: chatsKeptForAccount(currentProfiles[0], profiles?.[0]),
			phoneCalls: replacePhoneCallInRows(current, merged)
				.sort((a, b) => b.createdAt - a.createdAt)
				.slice(0, 200),
		}
		setProfiles(nextProfiles)
		if (CoNET_Data) {
			CoNET_Data.profiles = nextProfiles
			setCoNET_Data(CoNET_Data)
		}
		void storeSystemData()
		askShellWhichIncomingCallsRang(nextProfiles[0].phoneCalls)
		// Patch live chat bubbles in place so "Calling" upgrades even before phoneCalls re-merge.
		setMessages(prev => {
			let changed = false
			const next = prev.map(message => {
				if (!message.callRecord || !phoneCallIdsOverlap(message.callRecord, merged)) return message
				const nextRecord = mergePhoneCallRecord(message.callRecord, merged)
				if (!nextRecord || nextRecord === message.callRecord) return message
				if (nextRecord.status === message.callRecord.status && nextRecord.endedAt === message.callRecord.endedAt) {
					return message
				}
				changed = true
				return { ...message, callRecord: nextRecord }
			})
			if (changed) chatData.messages = next
			return changed ? next : prev
		})
		mirrorChatMessageToHistory(chatData.address, {
			id: `phone_${merged.sessionId || merged.callId}_${merged.status}_${Date.now()}`,
			sendId: `phone:${merged.sessionId || merged.callId}:${merged.status}`,
			from: merged.direction === 'incoming' ? 'them' : 'me',
			text: '',
			createdAt: Date.now(),
			callRecord: merged,
		}, merged.direction === 'incoming' ? 'in' : 'out')
	}, [chatData, profiles, setProfiles])

	useEffect(() => {
		const addCapturedMedia = (dataUrl: string, mimeType?: string, filename?: string) => {
			// A previous folder/drop failure must not remain visible after the
			// user successfully starts a new camera capture.
			setFileError(null)
			if (!dataUrl) {
				setNativeCameraProcessing(false)
				setFileError('Camera returned no video. Please try again.')
				return
			}
			void fetch(dataUrl)
				.then(response => response.blob())
				.then(blob => {
					if (!blob.size) throw new Error('empty_camera_video')
					const resolvedMime = mimeType || blob.type || 'application/octet-stream'
					const file = new File([blob], filename || `camera-${Date.now()}.${resolvedMime.split('/')[1] || 'bin'}`, { type: resolvedMime })
					// iOS camera recordings can use a codec that WKWebView can
					// upload but cannot decode for a local thumbnail. Keep the
					// upload path intact and skip only the optional thumbnail.
					void addChatFilesRef.current?.([file], null, 'camera')
				})
				.catch(() => {
					setNativeCameraProcessing(false)
					setFileError('The captured video could not be read. Please try again.')
				})
		}
		const handleNativeCameraResult = (event: Event) => {
			const detail = (event as CustomEvent<{
				action?: string
				ok?: boolean
				requestId?: string
				dataUrl?: string
				data?: string
				mimeType?: string
				filename?: string
				error?: string
			}>).detail
			if (!detail?.action?.startsWith('cameraCapture') && !detail?.action?.startsWith('photoPicker')) return
			if (cameraRequestIdRef.current && detail.requestId && detail.requestId !== cameraRequestIdRef.current) return
			if (detail.action === 'cameraCaptureStart') {
				setFileError(null)
				setNativeCameraProcessing(true)
				nativeCameraChunksRef.current = {
					requestId: detail.requestId || cameraRequestIdRef.current || '',
					mimeType: detail.mimeType || 'video/mp4',
					chunks: [],
				}
				return
			}
			if (detail.action === 'photoPickerStart') {
				setFileError(null)
				setNativeCameraProcessing(true)
				nativePhotoChunksRef.current = {
					requestId: detail.requestId || cameraRequestIdRef.current || '',
					mimeType: detail.mimeType || 'application/octet-stream',
					filename: detail.filename,
					chunks: [],
				}
				return
			}
			if (detail.action === 'cameraCaptureChunk') {
				const transfer = nativeCameraChunksRef.current
				if (transfer && transfer.requestId === (detail.requestId || transfer.requestId)) {
					transfer.chunks.push(detail.data || '')
				}
				return
			}
			if (detail.action === 'photoPickerChunk') {
				const transfer = nativePhotoChunksRef.current
				if (transfer && transfer.requestId === (detail.requestId || transfer.requestId)) {
					transfer.chunks.push(detail.data || '')
				}
				return
			}
			if (detail.action === 'cameraCaptureEnd') {
				const transfer = nativeCameraChunksRef.current
				nativeCameraChunksRef.current = null
				cameraRequestIdRef.current = null
				if (transfer) addCapturedMedia(`data:${transfer.mimeType};base64,${transfer.chunks.join('')}`, transfer.mimeType)
				else {
					setNativeCameraProcessing(false)
					setFileError('Camera returned no video. Please try again.')
				}
				return
			}
			if (detail.action === 'photoPickerEnd') {
				const transfer = nativePhotoChunksRef.current
				nativePhotoChunksRef.current = null
				if (transfer) addCapturedMedia(`data:${transfer.mimeType};base64,${transfer.chunks.join('')}`, transfer.mimeType, transfer.filename)
				else {
					setNativeCameraProcessing(false)
					setFileError('The selected photo or video could not be read. Please try again.')
				}
				return
			}
			cameraRequestIdRef.current = null
			if (!detail.ok) {
				setNativeCameraProcessing(false)
				// the photo picker and the camera have their own texts; a cancelled pick shows nothing (chatFileDraftSend.ts)
				const captureError = nativeCaptureErrorText(detail.action, detail.error)
				if (captureError) setFileError(captureError)
				return
			}
			addCapturedMedia(detail.dataUrl || '', detail.mimeType)
		}
		window.addEventListener('cashtreesandroid', handleNativeCameraResult)
		window.addEventListener('cashtreesios', handleNativeCameraResult)
		return () => {
			window.removeEventListener('cashtreesandroid', handleNativeCameraResult)
			window.removeEventListener('cashtreesios', handleNativeCameraResult)
		}
	}, [])

	const toAddress = chatData.address
	const walletEoa = (profiles[0]?.keyID ?? '').trim()
	const beginCall = useCallback(() => {
		if (isCashTreesNativeWebView()) return true
		const call = beginBrowserVoiceCall(walletEoa, {
			stop: reason => {
				if (reason && call) accessLossEndedCallsRef.current.add(call)
				stopBrowserMediaRef.current(reason)
			},
			close: reason => closeBrowserViewRef.current(reason),
		})
		if (!call) return false
		browserCallRef.current = call
		return true
	}, [walletEoa])



	const startVoiceMedia = useCallback(async (preopenedStream?: MediaStream | null) => {
		const logMicDiag = (phase: string, detail: Record<string, unknown>) => {
			try {
				console.warn(`[voice-mic] ${phase}`, detail)
			} catch {
				/* ignore */
			}
		}
		// Play the other side even when this device has no microphone.
		void remoteVoiceAudioContextRef.current?.resume().catch(() => {})
		if (voiceCaptureStopRef.current) {
			try { voiceCaptureStopRef.current() } catch { /* already stopped */ }
			voiceCaptureStopRef.current = null
		}
		if (!voiceCallKeyRef.current || !voiceCallPeerSessionRef.current || !voiceCallSessionRef.current) {
			logMicDiag('skip_missing_session', {
				hasCaptureStop: false,
				hasKey: Boolean(voiceCallKeyRef.current),
				hasPeerSession: Boolean(voiceCallPeerSessionRef.current),
				hasLocalSession: Boolean(voiceCallSessionRef.current),
			})
			stopTracksSafely(preopenedStream ?? null)
			return
		}
		if (voiceMediaStartingRef.current) {
			logMicDiag('skip_already_starting', {})
			stopTracksSafely(preopenedStream ?? null)
			return
		}
		if (!navigator.mediaDevices?.getUserMedia) {
			setVoiceError('Voice calling is not supported by this browser.')
			stopTracksSafely(preopenedStream ?? null)
			return
		}
		const route = voicePeerRouteRef.current || chatData.chatData?.routersArmoreds?.trim() || ''
		if (!route) {
			setVoiceError('Voice audio relay is unavailable. Please try the call again.')
			stopTracksSafely(preopenedStream ?? null)
			return
		}
		voiceMediaStartingRef.current = true
		const mediaToken = voiceStartTokenRef.current
		const mediaLease = browserCallRef.current
		const mediaAccess = browserVoiceAccessGeneration()
		const accessLost = () => mediaAccess !== browserVoiceAccessGeneration()
		const mediaEnded = () => mediaToken !== voiceStartTokenRef.current || accessLost()
		// Tell the peer once per call that this page takes split-seq video, even if
		// neither side turns video on first (the peer otherwise sends the old format).
		const connectedCallId = voiceCallOfferRef.current?.callId || ''
		if (connectedCallId && !sameCallId(mediaCapsAnnouncedCallRef.current, connectedCallId)) {
			mediaCapsAnnouncedCallRef.current = connectedCallId
			announceMediaCapsRef.current('connected')
		}
		const sleepMs = (ms: number) =>
			new Promise<void>((resolve) => {
				window.setTimeout(resolve, ms)
			})
		const isTransientMicError = (error: unknown): boolean => {
			const name = error instanceof DOMException ? error.name : ''
			return (
				name === 'NotFoundError' ||
				name === 'DevicesNotFoundError' ||
				name === 'NotReadableError' ||
				name === 'TrackStartError' ||
				name === 'OverconstrainedError' ||
				name === 'ConstraintNotSatisfiedError' ||
				name === 'AbortError'
			)
		}
		const summarizeMicDevices = async (): Promise<string> => {
			try {
				const devices = await navigator.mediaDevices.enumerateDevices()
				return devices
					.map((d) => `${d.kind}:${d.label ? 'labeled' : 'blank'}:${d.deviceId ? 'id' : 'noId'}`)
					.join(',')
			} catch {
				return 'enumerate_failed'
			}
		}
		const openMicStreamOnce = async (): Promise<MediaStream> => {
			const androidShell = getCashTreesNativeNfcHost() === 'android'
			const preferred = voiceCaptureConstraints(false)
			const plain: MediaStreamConstraints = voiceCaptureConstraints(true)
			// Android WebView + Telecom MODE_IN_COMMUNICATION often maps
			// enabled AEC/NS/AGC to NotFoundError. The uplink also writes
			// silence to the speaker, so AEC must stay off or it erases the mic.
			const primary = androidShell ? plain : preferred
			const secondary = androidShell ? preferred : plain
			try {
				logMicDiag('getUserMedia_primary', { androidShell, primary: androidShell ? 'plain' : 'preferred' })
				return await navigator.mediaDevices.getUserMedia(primary)
			} catch (primaryError) {
				const name = primaryError instanceof DOMException ? primaryError.name : ''
				const message = primaryError instanceof Error ? primaryError.message : String(primaryError)
				const retryable = isTransientMicError(primaryError)
				logMicDiag('primary_getUserMedia_failed', {
					name,
					message,
					retryable,
					androidShell,
					deviceSummary: await summarizeMicDevices(),
				})
				if (!retryable || (mediaLease ? mediaEnded() : accessLost())) throw primaryError
				logMicDiag('fallback_getUserMedia_secondary', {
					secondary: androidShell ? 'preferred' : 'plain',
				})
				return await navigator.mediaDevices.getUserMedia(secondary)
			}
		}
		const openMicStream = async (): Promise<MediaStream> => {
			const warmed = outgoingMicPreopenRef.current
			if (warmed?.getAudioTracks().some((track) => track.readyState === 'live')) {
				outgoingMicPreopenRef.current = null
				logMicDiag('reuse_dial_mic', {
					tracks: warmed.getAudioTracks().map((t) => t.label || t.id).join(',') || '0',
				})
				return warmed
			}
			stopTracksSafely(warmed ?? null)
			outgoingMicPreopenRef.current = null
			const livePreopened = preopenedStream?.getAudioTracks().some((t) => t.readyState === 'live')
				? preopenedStream
				: null
			if (livePreopened) {
				logMicDiag('reuse_preopened_stream', {
					tracks: livePreopened.getAudioTracks().map((t) => t.label || t.id).join(',') || '0',
				})
				return livePreopened
			}
			stopTracksSafely(preopenedStream ?? null)
			// Self-managed Telecom Answer flips MODE_IN_COMMUNICATION a few
			// hundred ms before WebView getUserMedia is stable. First attempts
			// often surface as NotFound/NotReadable even though a mic exists.
			const androidShell = getCashTreesNativeNfcHost() === 'android'
			const maxAttempts = androidShell ? 10 : 2
			// Android ConnectionServiceFocus flips MODE_IN_COMMUNICATION ~3.4s after
			// Answer even when setActive is deferred 12s. Retries must span past that.
			const delaysMs = androidShell
				? [0, 150, 350, 700, 1200, 2000, 3200, 4500, 6000, 8000]
				: [0, 400]
			let lastError: unknown
			for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
				const delay = delaysMs[attempt] ?? 400
				if (delay > 0) await sleepMs(delay)
				if (mediaEnded()) throw new Error('voice_capture_cancelled')
				try {
					logMicDiag('getUserMedia_attempt', { attempt: attempt + 1, maxAttempts, delay, androidShell })
					return await openMicStreamOnce()
				} catch (error) {
					lastError = error
					const name = error instanceof DOMException ? error.name : ''
					const message = error instanceof Error ? error.message : String(error)
					const canRetry = isTransientMicError(error) && attempt + 1 < maxAttempts
					logMicDiag('getUserMedia_attempt_failed', {
						attempt: attempt + 1,
						name,
						message,
						canRetry,
						deviceSummary: await summarizeMicDevices(),
					})
					if (!canRetry || (mediaLease ? mediaEnded() : accessLost())) throw error
				}
			}
			throw lastError instanceof Error ? lastError : new Error('getUserMedia_failed')
		}
		try {
			void voicePlaybackRef.current?.resume()
			let stream = await openMicStream()
			if (mediaEnded()) {
				stopTracksSafely(stream)
				return
			}
			voiceCallStreamRef.current = stream
			logMicDiag('getUserMedia_ok', {
				tracks: stream.getAudioTracks().map((t) => t.label || t.id).join(',') || '0',
			})
			// A prior attempt (or concurrent peer-accept path) may have already
			// painted the NotFound banner; clear it once the mic is open.
			setVoiceError(null)
			const key = voiceCallKeyRef.current
			const targetSessionId = voiceCallPeerSessionRef.current
			const callId = voiceCallOfferRef.current?.callId || ''
			if (!key || !targetSessionId) {
				stopTracksSafely(stream)
				return
			}
			// Promote Android Telecom to ACTIVE only after mic is live — not after
			// early GUM alone (route/acceptIncoming can still be in flight).
			const notified = notifyNativeVoiceMicReady({
				callId,
				sessionId: voiceCallSessionRef.current || targetSessionId,
			})
			logMicDiag('notify_voice_mic_ready', {
				notified,
				callId: callId ? 'set' : '',
				sessionId: voiceCallSessionRef.current ? 'local' : 'peer',
			})
			let loggedSentFrame = false
			const isCallMediaActive = () => {
				const offer = voiceCallOfferRef.current
				if (offer?.proto === 4 && !isCashTreesNativeWebView()) {
					return !!mediaLease && isBrowserVoiceCallLeaseActive(mediaLease)
						&& isBrowserVoiceCallActive(offer.callId, offer.sessionId)
				}
				return voiceCallLiveRef.current
			}
			const sendEncryptedVoiceFrame = async (payload: string) => {
				if (mediaEnded() || !isCallMediaActive()) return
				const frameRoute = voicePeerRouteRef.current || chatData.chatData?.routersArmoreds?.trim() || ''
				const localSessionId = voiceCallSessionRef.current?.trim() || ''
				// Prefer verified peer EOA from dial/accept; SI routes by targetSessionId
				// so an empty `to` must not block send when route+sessions are ready.
				const peerWallet =
					voicePeerWalletRef.current.trim() ||
					(typeof toAddress === 'string' ? toAddress.trim() : '')
				if (!frameRoute || !callId || !targetSessionId || !localSessionId) {
					if (voiceFrameSendFailuresRef.current < 3) {
						voiceFrameSendFailuresRef.current += 1
						logMicDiag('frame_not_sent', {
							route: Boolean(frameRoute),
							callId: Boolean(callId),
							targetSession: Boolean(targetSessionId),
							localSession: Boolean(localSessionId),
							peer: Boolean(peerWallet),
						})
					}
					return
				}
				const sent = await sendWorkerVoiceFrame(frameRoute, {
					type: 'voice_frame_v1',
					callId,
					sessionId: localSessionId,
					targetSessionId,
					...(peerWallet ? { to: peerWallet } : {}),
					seq: voiceFrameSeqRef.current++,
					timestamp: Math.floor(Date.now() / 1000),
					payload,
				})
				if (mediaEnded() || !isCallMediaActive()) return
				if (!sent) {
					// Not accepted: before the peer's relay is known, or while its channel
					// reopens. Warn only once nothing has gone through for a while; the
					// link watchdog ends the call after 25 s without frames either way.
					const link = voiceLinkRef.current
					const since = Math.max(link.lastTxOkAt, link.mediaStartedAt)
					if (voiceFrameSendFailuresRef.current < 3 && since > 0 && Date.now() - since >= VOICE_LINK.rxStaleMs) {
						voiceFrameSendFailuresRef.current += 1
						setVoiceError(VOICE_RELAY_UNAVAILABLE)
					}
				} else {
					if (voiceFrameSendFailuresRef.current > 0) {
						setVoiceError((prev) => (prev === VOICE_RELAY_UNAVAILABLE ? null : prev))
					}
					voiceFrameSendFailuresRef.current = 0
					voiceLinkRef.current.lastTxOkAt = Date.now()
					if (!loggedSentFrame) {
						loggedSentFrame = true
						logMicDiag('frame_sent', { seq: voiceFrameSeqRef.current })
					}
				}
			}
			// WebView getUserMedia is digital silence in MODE_IN_COMMUNICATION.
			// Release those tracks, then record with the app AudioRecord.
			if (getCashTreesNativeNfcHost() === 'android') {
				stopTracksSafely(androidIncomingMicPrewarmRef.current)
				androidIncomingMicPrewarmRef.current = null
				androidIncomingMicPrewarmSessionRef.current = null
				stopTracksSafely(voiceCallStreamRef.current)
				stopTracksSafely(stream)
				await sleepMs(200)
				if (mediaEnded()) return
				const stopNative = await startAndroidNativeMicCapture(
					key,
					sendEncryptedVoiceFrame,
					(level) => {
						setVoiceLevelSamples((previous) => [...previous.slice(-119), level])
					},
					logMicDiag,
					() => mediaEnded() || voiceCallMutedRef.current,
				)
				if (mediaEnded()) {
					stopNative?.()
					return
				}
				if (stopNative) {
					const stopHeartbeat = startVoiceMuteHeartbeat(
						key,
						sendEncryptedVoiceFrame,
						() => !mediaEnded() && voiceCallMutedRef.current,
					)
					voiceCaptureStopRef.current = () => {
						stopHeartbeat()
						stopNative()
					}
					voiceCallStreamRef.current = null
					voiceCallMutedRef.current = false
					setVoiceCallMuted(false)
					setVoiceLevelSamples([])
					setRemoteVoiceLevelSamples([])
					setVoiceCallMinimized(false)
					void remoteVoiceAudioContextRef.current?.resume().catch(() => {})
					voiceFrameSeqRef.current = 0
					voiceFrameSendFailuresRef.current = 0
					const receiveSessionId = voiceCallPeerSessionRef.current
					if (!sameCallId(voiceReceiveSessionRef.current, receiveSessionId)) {
						voiceReceiveSessionRef.current = receiveSessionId
						resetVoiceRx()
					}
					return
				}
			}
			// setActive switches the phone into communication mode and silences
			// a microphone track that was opened while the call was still ringing.
			// Open a new track after that switch; keep the old one if the new
			// open is rejected.
			if (getCashTreesNativeNfcHost() === 'android') {
				await sleepMs(600)
				if (mediaEnded()) return
				try {
					const fresh = await navigator.mediaDevices.getUserMedia(voiceCaptureConstraints(true))
					if (mediaEnded()) {
						stopTracksSafely(fresh)
						return
					}
					const previous = stream
					stream = fresh
					stopTracksSafely(previous)
					const track = fresh.getAudioTracks()[0]
					logMicDiag('reopen_after_active', {
						tracks: track?.label || track?.id || '0',
						muted: track?.muted ?? null,
						ready: track?.readyState || '',
					})
				} catch (error) {
					const name = error instanceof DOMException ? error.name : ''
					const message = error instanceof Error ? error.message : ''
					logMicDiag('reopen_after_active_failed', { name, message })
				}
			}
			voiceCallStreamRef.current = stream
			voiceCallMutedRef.current = false
			setVoiceCallMuted(false)
			setVoiceLevelSamples([])
			setRemoteVoiceLevelSamples([])
			setVoiceCallMinimized(false)
			void remoteVoiceAudioContextRef.current?.resume().catch(() => {})
			const AudioContextCtor =
				window.AudioContext ||
				(window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
			let captureGraph: { context: AudioContext; source: MediaStreamAudioSourceNode } | undefined
			if (AudioContextCtor) {
				const audioContext = new AudioContextCtor()
				void audioContext.resume().catch(() => {})
				const source = audioContext.createMediaStreamSource(stream)
				const analyser = audioContext.createAnalyser()
				analyser.fftSize = 256
				// Same source feeds the visible meter and the uplink. A second
				// AudioContext on this MediaStream gets silence on Android WebView.
				source.connect(analyser)
				voiceAudioContextRef.current = audioContext
				voiceAnalyserRef.current = analyser
				voiceLevelRafRef.current = window.requestAnimationFrame(sampleVoiceLevel)
				captureGraph = { context: audioContext, source }
			}
			voiceFrameSeqRef.current = 0
			voiceFrameSendFailuresRef.current = 0
			const receiveSessionId = voiceCallPeerSessionRef.current
			if (!sameCallId(voiceReceiveSessionRef.current, receiveSessionId)) {
				voiceReceiveSessionRef.current = receiveSessionId
				resetVoiceRx()
			}
			// r4: browser capture opts the live V4 call into the BOPU path; the Worker negotiates and reports the mode.
			voiceAudioModeRef.current = 'bpcm'
			if (voiceCallOfferRef.current?.proto === 4) {
				// r5: the Worker takes over the caps when it accepts the opt-in; a refusal keeps the page path.
				const optInCallId = callId
				capsOwnerRef.current = { callId: optInCallId, owner: 'pending' }
				// Probe first: until it passes, the caps stay BJP2-only; a finished probe re-announces them.
				void startBv01Probe().then(() => sendMediaCapsRef.current('bv01-probe'))
				const VOICE_LOCAL_VIDEO_CAPS = currentLocalVideoCaps().video
				const VOICE_LOCAL_VIDEO_CODECS = currentLocalVideoCaps().codecs
				void enableWorkerVoiceAudioPath(optInCallId, VOICE_LOCAL_VIDEO_CAPS, [...VOICE_LOCAL_VIDEO_CODECS]).then((ok) => {
					capsOwnerRef.current = { callId: optInCallId, owner: ok ? 'worker' : 'page' }
					// r8: an opted-in call pulls Opus playout regardless of the send mode.
					if (ok) opusPlayoutStartRef.current?.(optInCallId)
				})
			}
			const stopCapture = await startVoiceCapture(
				stream,
				key,
				sendEncryptedVoiceFrame,
				captureGraph,
				logMicDiag,
				() => mediaEnded() || voiceCallMutedRef.current,
				() => !mediaEnded() && isCallMediaActive(),
				undefined,
				{
					isOn: () => voiceAudioModeRef.current === 'bopu',
					onPcm: (pcm) => {
						void sendWorkerVoicePcm(callId, pcm).then((sent) => {
							if (sent) voiceLinkRef.current.lastTxOkAt = Date.now()
						})
					},
				},
			)
			if (mediaEnded()) stopCapture()
			else {
				const stopHeartbeat = startVoiceMuteHeartbeat(
					key,
					sendEncryptedVoiceFrame,
					() => !mediaEnded() && voiceCallMutedRef.current,
					undefined,
					() => !mediaEnded() && isCallMediaActive(),
				)
				voiceCaptureStopRef.current = () => {
					stopHeartbeat()
					stopCapture()
				}
			}
		} catch (error) {
			if (mediaEnded()) return
			const name = error instanceof DOMException ? error.name : ''
			const message = error instanceof Error ? error.message : ''
			let deviceSummary = ''
			try {
				deviceSummary = await summarizeMicDevices()
			} catch {
				deviceSummary = 'enumerate_failed'
			}
			if (mediaEnded()) return
			logMicDiag('getUserMedia_fatal', { name, message, deviceSummary })
			if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
				setVoiceError('Microphone access was denied. Allow microphone access and try again.')
			} else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
				// Android/iOS WebView: enumerateDevices is often empty / enumerate_failed
				// until the first successful GUM, and Telecom MODE_IN_COMMUNICATION
				// maps to NotFound even when hardware exists. Never show the permanent
				// "No microphone" banner inside any CashTrees native shell.
				const nativeShell = isCashTreesNativeWebView()
				const hasAudioInput =
					deviceSummary.includes('audioinput:') || deviceSummary === 'enumerate_failed'
				const useTemporary = nativeShell || hasAudioInput
				logMicDiag('not_found_banner', {
					nativeShell,
					hasAudioInput,
					useTemporary,
					deviceSummary,
				})
				setVoiceError(
					useTemporary
						? 'Microphone is temporarily unavailable. End the call and try again.'
						: 'No microphone was found on this device.',
				)
			} else if (name === 'NotReadableError' || name === 'TrackStartError') {
				setVoiceError('Microphone is already in use by another app.')
			} else if (message === 'voice_media_recorder_unsupported') {
				setVoiceError('Voice capture is not supported by this browser.')
			} else {
				setVoiceError('Microphone access was denied or unavailable.')
			}
		} finally {
			if (!mediaEnded()) voiceMediaStartingRef.current = false
		}
	}, [chatData.chatData, toAddress])

	const armVoicePlayback = useCallback(() => {
		const playback = voicePlaybackRef.current
		if (!playback) return
		playback.armOutput()
		remoteVoiceAudioContextRef.current = playback.context
		remoteVoiceAnalyserRef.current = playback.analyser
	}, [])

	const startVoiceCall = useCallback(async (event?: { timeStamp?: number }) => {
		// A thread that does not host the live call must not dial a second call.
		if (voiceCallOwnedElsewhereRef.current) return
		if (voiceCallStartingRef.current || voiceCallState !== 'idle') return
		// An old shell (no valid hello with voiceCallV4 and a valid native version) gets the update prompt on this tap and nothing else: the
		// tap returns before any dial step, so no prepare request, no dial bridge request and no signalling is sent. A browser, a compatible
		// shell and a shell still checking go on as before (the later capability gate still refuses a call while the state is not settled).
		if (dialTapAction(getCallCapabilityState()) === 'prompt_upgrade') {
			setShowCallUpgrade(true)
			return
		}
		if (!V4_RELAY_INTEROP_READY) { setVoiceError(VOICE_RELAY_OPEN_ERROR); return }
		if (isCashTreesNativeWebView() && !nativeV4HostRuntimeReady(shellPublicEoaOrEmpty())) {
			setVoiceError(tu('call.upgrade.chat'))
			return
		}
		if (!beginCall()) return
		const browserCall = browserCallRef.current
		const dialAccess = browserVoiceAccessGeneration()
		// The first valid tap. The guard ref, the token and the pending state are set synchronously, before the prepare request and
		// any await. Inside the shell this does not change voiceCallState (no in-page call window before the shell replies).
		voiceCallLiveRef.current = true
		voiceCallStartingRef.current = true
		const startToken = ++voiceStartTokenRef.current
		const cancelledWhileStarting = () => voiceStartTokenRef.current !== startToken
		setDialPendingToken(startToken)
		const timing = beginCallTiming(event?.timeStamp)
		// The call screen covers the chat: close the keyboard. In the iOS shell an
		// open keyboard during a lock hung the app snapshot and got the dial killed.
		if (typeof document !== 'undefined') (document.activeElement as HTMLElement | null)?.blur?.()
		// Inside the shell, show the native call screen ("Connecting") before
		// anything else runs on this tap: creating the audio context and the
		// mic request below can each take a frame or more. Route lookup and the
		// offer take seconds; startSystemCall later attaches the real call to
		// this screen with the same prepareId. Older shells without this action
		// keep the call-button spinner instead.
		const prepareId = isCashTreesNativeWebView()
			? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
			: ''
		const nativePrepared = prepareId
			? dispatchNativeSystemCallAction('prepareSystemCall', {
					prepareId,
					peerAddress: typeof toAddress === 'string' ? toAddress.trim() : '',
					dialId: timing.dialId,
					tapAt: timing.tapAt,
				})
			: false
		markCallTiming('prepare-dispatched', `native=${nativePrepared ? 1 : 0}`)
			// Dial reserve (contract C1): the waiter exists from the dispatch on, so an answer that arrives during the route lookup is kept.
			// The shell's C7 declaration is read now and awaited only before the offer; nothing here waits on the tap.
			const prepareWaiter = nativePrepared ? awaitPrepareReply(prepareId) : null
			prepareWaiterRef.current = prepareWaiter
			const reserveDeclaredRead = nativePrepared ? dialReserveDeclared() : null
		const cancelledByAccessLoss = () => !!browserCall && accessLossEndedCallsRef.current.has(browserCall)
		// The warm-up runs once and never inside the iOS native shell (micPrewarm.ts): the shell owns the audio session and the mic there.
		// Only the iOS shell (host 'ios'); isCashTreesNativeWebView() is also true for the Android shell, which keeps its warm-up.
		const prewarmAudio = createMicPrewarm({
			nativeShell: getCashTreesNativeNfcHost() === 'ios',
			nativeNfcHost: getCashTreesNativeNfcHost(),
			hasMediaDevices: !!navigator.mediaDevices?.getUserMedia,
			live: () => voiceCallLiveRef.current,
			cancelled: () => cancelledWhileStarting(),
			armVoicePlayback,
			requestMic: () => navigator.mediaDevices.getUserMedia({ audio: true }),
			stopStream: stopTracksSafely,
			preopen: { get: () => outgoingMicPreopenRef.current, set: (stream) => { outgoingMicPreopenRef.current = stream } },
		})
		if (nativePrepared) {
			// The shell plays and records the dialed call natively. In WKWebView
			// the audio context and mic request switch the app's audio session
			// on the shell's main thread, which held the call screen's first
			// frame back; run them once the offer is with the shell (or after
			// 1.5 s), so they stay off the tap-to-offer path.
			window.setTimeout(prewarmAudio, 1500)
		} else {
			// Must run before any await so the browser unlocks the speaker.
			if (!isCashTreesNativeWebView()) ensureCallTones().unlock()
			prewarmAudio()
		}
		let nativeStarted = false
		// `error` keeps the native screen up with the reason (End closes it);
		// without it the screen closes at once (cancel). Older shells ignore it.
		const closePreparedScreen = (error?: string) => {
			if (nativePrepared && !nativeStarted) {
				nativeStarted = true
				dispatchNativeSystemCallAction('cancelPreparedSystemCall', {
					prepareId,
					...(error ? { error } : {}),
				})
			}
		}
		// The dial could not be placed. The reason stays on the call page:
		// the native screen inside the shell, the in-page call window in a
		// browser (End closes it). The chat banner keeps it afterwards.
		const failDial = (message: string) => {
			setDialPendingToken((current) => (current === startToken ? null : current))
			discardCallSetup(browserCall)
			markCallTiming('dial-failed')
			closePreparedScreen(message)
			setVoiceError(message)
			setVoiceCallConnecting(false)
			voiceCallStartingRef.current = false
			voiceCallLiveRef.current = false
			stopTracksSafely(outgoingMicPreopenRef.current)
			outgoingMicPreopenRef.current = null
			if (isCashTreesNativeWebView()) {
				setVoiceCallState('idle')
			} else {
				setVoiceCallState('outgoing')
				setVoiceDialFailed(true)
			}
		}
		const applyDialState = () => {
			setVoiceDialFailed(false)
			setVoiceError(null)
			setVoiceVideoNote(null)
			setVoiceCallMinimized(false)
			setVoiceSpeakerOn(true)
			setVoiceCallConnecting(true)
			setVoiceCallState('outgoing')
		}
		// The native screen already shows the call: re-rendering the chat page here
		// held the offer's last encryption back (1.3–3.8 s). Inside the
		// shell the page state waits until the offer is handed to the native side.
		const dialState = createDialStateGate(
			() => (nativePrepared ? startTransition(applyDialState) : applyDialState()),
			nativePrepared,
		)
		let route = chatData.chatData?.routersArmoreds?.trim() || ''
		let recipientPgp = chatData.chatData?.publicArmored?.trim() || ''
		// ChatList refreshes peer routes in the background. A call can be
		// started before that refresh finishes, so resolve the peer's current
		// trusted AddressPGP record once at the action boundary instead of
				// treating the stale local mirror as authoritative.
		// the peer's current key and route are read at every call start, not only when a value is missing. A failed read is shown with its
		// fixed code; the last values are used for this call only and nothing is written from an untrusted read.
		// a call is a send to the contact: the same trust rule decides whether it starts. A held call is not dialled.
		let callHeldCode: string | undefined
		try {
			markCallTiming('route-refresh-start')
			const trust = await resolveTrustedRoute(chatData, lookupRecipientRecord)
			if (trust.ok) {
				recordFirstPinFor(chatData.address, trust) // the call uses the chain-trusted key; record the first pinned value
				route = trust.routersArmoreds?.trim() || route
				recipientPgp = trust.publicArmored?.trim() || recipientPgp
			} else {
				callHeldCode = trust.code
			}
		} catch {
			// network_error (a thrown read): shown as a network error, the call does not start.
			callHeldCode = 'route_unconfirmed'
		}
		if (cancelledWhileStarting()) {
			closePreparedScreen()
			return
		}
		if (callHeldCode) {
			failDial(callHeldText("start"))
			return
		}
		if (!route || !recipientPgp) {
			failDial(
				!recipientPgp
					? 'Voice calling requires the contact to register Chat encryption first.'
					: 'Voice calling could not resolve the contact mailbox route. Please try again.',
			)
			return
		}
		voicePeerRouteRef.current = route
		voicePeerWalletRef.current = typeof toAddress === 'string' ? toAddress.trim() : ''
		// Fail closed and visible (the decision): a shell that is not compatible does not dial; the same update prompt shows.
		const dialCapability = await probeCallCapabilityNow()
		if (cancelledWhileStarting()) return
		if (!callAllowed(dialCapability)) {
			failDial(tu('call.upgrade.chat'))
			return
		}
		markCallTiming('route-ready')
		try {
			const mailboxAligned = await timeCallStep('mailbox-aligned', () =>
				alignLiveGossipRouteToChain(privateKey, allNodes))
			if (cancelledWhileStarting()) return
			if (!mailboxAligned) {
				failDial(mailboxAlignErrorMessage())
				return
			}
			const callerWallet = isCashTreesNativeWebView() ? shellPublicEoaOrEmpty() : cachedWallet(privateKey).address
			const callerCallId = String(
				CoNET_Data?.beamio?.accountName ||
				callerWallet,
			).trim() || callerWallet
			const controller = createVoiceCallController({
				privateKey,
				localCallId: callerCallId,
				peerEoa: toAddress,
				peerPgp: recipientPgp,
				peerRoute: route,
				allNodes,
				onOfferHanded: dialState.offerHanded,
				// The call ended after its offer was handed to the relay: that offer's pre-connect cancel is sent here.
				onEndedAfterOffer: offer => {
					if (browserCall && dialAccess !== browserVoiceAccessGeneration()) return
					void sendPreconnectCancelRef.current(offer, true)
				},
				bindBrowserCall: browserCall ? identity => bindBrowserVoiceCall(browserCall, identity) : undefined,
				// F7: the accept's relay keys failed the infrastructure check. The bound browser call ends as connection_lost.
				onRelayCheckFailed: browserCall ? identity => { acceptBrowserVoiceTerminal({ ...identity, cause: 'connection_lost' }) } : undefined,
			})
			if (browserCall && !attachBrowserVoiceController(browserCall, controller)) return
			if (!isCashTreesNativeWebView()) voiceControllerRef.current = controller
			// Dial reserve (contract C1): with a declared reserve the offer waits for the shell's prepare answer. A refusal (busy, no key,
			// the shell cannot place it) or no answer within NATIVE_DIALER_ACK_MS sends no offer, and the page shows the existing failure text.
			// An undeclared shell and a browser do not wait (the old order).
			const reserveDeclared = reserveDeclaredRead ? await reserveDeclaredRead : false
			if (cancelledWhileStarting()) return
			if (awaitsPrepareReply({ nativePrepared, reserveDeclared }) && prepareWaiter) {
				const prepareOutcome = await prepareWaiter.outcome
				if (cancelledWhileStarting()) return
				if (!prepareOutcomeProceeds(prepareOutcome)) {
					// A timeout leaves the shell's prepared screen up: take it down without error text. A refusal means the shell already dropped it.
					if (prepareOutcome === 'timeout') closePreparedScreen()
					else nativeStarted = true
					failDial('Voice call could not start.')
					return
				}
			}
			const channel = await timeCallStep('offer-ready', () => controller.startOutgoing())
			if (channel && !cancelledWhileStarting()) dialState.settle()
			if (nativePrepared) window.setTimeout(prewarmAudio, 0)
			if (cancelledWhileStarting()) {
				if (cancelledByAccessLoss() || (browserCall && dialAccess !== browserVoiceAccessGeneration())) return
				// Cancel was pressed while the offer was being posted. The callee's
				// phone may already be ringing, so end the call properly: it tells
				// the callee, stops the mailbox listen, and records the attempt.
				if (channel) {
					const endedAt = Date.now()
					upsertPhoneCallRecord({
						callId: channel.signal.callId,
						sessionId: channel.sessionId,
						peerAddress: toAddress,
						direction: 'outgoing',
						status: 'cancelled',
						createdAt: endedAt,
						endedAt,
					})
				}
				if (channel) void sendPreconnectCancelRef.current({ callId: channel.signal.callId, sessionId: channel.sessionId, to: toAddress, expiresAt: channel.signal.expiresAt }, true)
				if (!browserCall) void controller.end(true)
				return
			}
			if (!channel) {
				if (voiceControllerRef.current === controller) voiceControllerRef.current = null
				failDial(VOICE_RELAY_OPEN_ERROR)
				return
			}
			voiceControllerRef.current = controller
			const sessionId = channel.sessionId
			const key = channel.sessionKey
			voiceCallSessionRef.current = sessionId
			voiceCallPeerSessionRef.current = null
			voiceCallKeyRef.current = key
			resetVoiceRx()
			setVoiceCallMuted(false)
			setVoiceLevelSamples([])
			const signal = channel.signal
			voiceCallOfferRef.current = {
				callId: signal.callId,
				sessionId,
				proto: 4,
				timestamp: signal.timestamp,
				expiresAt: signal.expiresAt,
			}
			setLiveVoiceSessionId(sessionId)
			setVoiceCallAnswered(false)
			upsertPhoneCallRecord({
				callId: signal.callId,
				sessionId,
				peerAddress: toAddress,
				direction: 'outgoing',
				status: 'ringing',
				createdAt: Date.now(),
				expiresAt: signal.expiresAt,
			})
			nativeStarted = true
			markCallTiming('start-dispatch')
			if (nativeShellAcksDialer()) {
				// Armed before the dispatch: the shell's answer may come back at once.
				clearNativeDialerAck()
				nativeDialerAckRef.current = {
					callId: signal.callId,
					sessionId,
					peerAddress: typeof toAddress === 'string' ? toAddress.trim() : '',
					dispatchedAt: Date.now(),
				}
				nativeDialerAckTimerRef.current = window.setTimeout(checkNativeDialerAck, NATIVE_DIALER_ACK_MS)
			}
			dispatchNativeSystemCallAction('startSystemCall', nativeV4DialPayload(signal as V4Offer, {
				prepareId, dialId: timing.dialId,
				peerAddress: toAddress,
				displayName: chatData.beamio?.username || toAddress,
			}))
			setDialPendingToken((current) => (current === startToken ? null : current))
			// Native shell owns dialer voice_listen + VoIP wake (offerArmor never
			// started on the worker — do not stopWorkerVoiceListen / no conflict).
			if (isCashTreesNativeWebView()) {
				voiceControllerRef.current = null
			}
			setVoiceCallConnecting(false)
		} catch (error) {
			if (cancelledWhileStarting()) return
			failDial(error instanceof Error ? error.message : 'Voice call could not start.')
		} finally {
			// Any exit without startSystemCall (error, cancel) closes the prepared screen.
			closePreparedScreen()
			if (prepareWaiterRef.current === prepareWaiter) prepareWaiterRef.current = null
			setDialPendingToken((current) => (current === startToken ? null : current))
			if (!cancelledWhileStarting()) voiceCallStartingRef.current = false
		}
	}, [allNodes, armVoicePlayback, beginCall, chatData, checkNativeDialerAck, clearNativeDialerAck, ensureCallTones, privateKey, toAddress, upsertPhoneCallRecord, voiceCallState])

	// Browser PWA: first paint of the in-page call screen after a dial.
	useEffect(() => {
		if (voiceCallState !== 'outgoing' || isCashTreesNativeWebView()) return
		if (!voiceCallStartingRef.current) return // answered call, not a dial
		markCallTiming('pwa-call-page-mounted')
		const raf = requestAnimationFrame(() => markCallTiming('pwa-call-page-painted'))
		return () => cancelAnimationFrame(raf)
	}, [voiceCallState])

	const clearSoftRemoteVideo = useCallback(() => {
		const prev = remoteVideoBlobUrlRef.current
		remoteVideoBlobUrlRef.current = null
		if (prev) {
			try { URL.revokeObjectURL(prev) } catch { /* ignore */ }
		}
		remoteVideoHasFrameRef.current = false
		remoteVideoShownCaptureRef.current = 0
		remoteVideoMinDeltaRef.current = null
		setRemoteVoiceVideoUrl(null)
		setPeerVoiceVideoEnabled(false)
		setVoiceInCallToolsExpanded(true)
	}, [])

	/** The remote `<img>` takes its first frame from the ref when it mounts. */
	const attachRemoteVideoImg = useCallback((el: HTMLImageElement | null) => {
		remoteVideoImgRef.current = el
		if (el && remoteVideoBlobUrlRef.current) el.src = remoteVideoBlobUrlRef.current
	}, [])

	/**
	 * Show one remote frame. Frames with a capture time (BJP2) keep the sender's
	 * cadence: each is shown at capture + fastest transit + a fixed delay, and a
	 * frame older than one already shown is dropped. Only the first frame goes
	 * through React state; later ones swap the `<img>` source directly, so the
	 * chat page does not re-render on every frame.
	 */
	const showRemoteVideoFrame = useCallback((decoded: BjpgDecodedFrame) => {
		const videoGeneration = softVideoToggleGenRef.current
		const stats = softVideoStatsRef.current
		const noteLateDrop = () => {
			const host = window as Window & { __voicePeerVideo?: Record<string, unknown> }
			const prev = host.__voicePeerVideo || {}
			host.__voicePeerVideo = { ...prev, lateDropped: Number(prev.lateDropped || 0) + 1 }
		}
		// Captured before the peer turned its camera off: never bring the picture back.
		if (!acceptPeerFrame(peerVideoGateRef.current, decoded.captureMs)) {
			noteLateDrop()
			return
		}
		const display = () => {
			if (videoGeneration !== softVideoToggleGenRef.current) return
			// The camera may have gone off while this frame waited for its slot.
			if (isStalePeerFrame(peerVideoGateRef.current, decoded.captureMs)) {
				noteLateDrop()
				return
			}
			if (decoded.captureMs > 0) {
				if (decoded.captureMs < remoteVideoShownCaptureRef.current) {
					stats.rxSuperseded += 1
					return
				}
				remoteVideoShownCaptureRef.current = decoded.captureMs
			}
			const url = URL.createObjectURL(new Blob([decoded.jpeg], { type: 'image/jpeg' }))
			const prev = remoteVideoBlobUrlRef.current
			remoteVideoBlobUrlRef.current = url
			const img = remoteVideoImgRef.current
			if (img) img.src = url
			if (!remoteVideoHasFrameRef.current) {
				remoteVideoHasFrameRef.current = true
				setPeerVoiceVideoEnabled(true)
				setRemoteVoiceVideoUrl(url)
			}
			if (prev) {
				try { URL.revokeObjectURL(prev) } catch { /* ignore */ }
			}
			stats.rxShown += 1
		}
		if (decoded.captureMs <= 0) {
			display()
			return
		}
		const now = Date.now()
		const delta = now - decoded.captureMs
		stats.rxLatSum += delta
		stats.rxLatN += 1
		// Track the fastest transit; relax slowly so a slower path is adopted.
		const prevMin = remoteVideoMinDeltaRef.current
		const minDelta = prevMin === null ? delta : Math.min(delta, prevMin + 2)
		remoteVideoMinDeltaRef.current = minDelta
		const waitMs = Math.max(0, decoded.captureMs + minDelta + REMOTE_VIDEO_PLAYOUT_DELAY_MS - now)
		if (waitMs <= 0) display()
		else setTimeout(display, waitMs)
	}, [])

	// Soft local PiP mounts only when softLocalVideoOn — bind stream after paint.
	useEffect(() => {
		if (!softLocalVideoOn) return
		const el = softLocalVideoElRef.current
		const stream = softLocalVideoStreamRef.current
		if (!el || !stream) return
		el.srcObject = stream
		el.muted = true
		el.playsInline = true
		void el.play().catch(() => {})
	}, [softLocalVideoOn])

	const stopSoftLocalVideo = useCallback(() => {
		bv01UplinkRef.current?.stop()
		bv01UplinkRef.current = null
		try { softVideoCaptureStopRef.current?.() } catch { /* already stopped */ }
		softVideoCaptureStopRef.current = null
		stopTracksSafely(softLocalVideoStreamRef.current)
		softLocalVideoStreamRef.current = null
		if (softLocalVideoElRef.current) {
			softLocalVideoElRef.current.srcObject = null
		}
		setSoftLocalVideoOn(false)
		setVoiceVideoNote(null)
	}, [])

	const stopVoiceDevices = useCallback((accessLossReason?: 'lock' | 'logout') => {
		if (accessLossReason && browserCallRef.current) accessLossEndedCallsRef.current.add(browserCallRef.current)
		voiceCallLiveRef.current = false
		voiceCallStartingRef.current = false
		setDialPendingToken(null)
		voiceStartTokenRef.current += 1
		try { capsBurstCancelRef.current?.() } catch { /* already stopped */ }
		capsBurstCancelRef.current = null
		try { voiceCaptureStopRef.current?.() } catch { /* already stopped */ }
		voiceCaptureStopRef.current = null
		softVideoToggleGenRef.current += 1
		try { stopSoftLocalVideo() } catch { /* continue releasing voice resources */ }
		try { clearSoftRemoteVideo() } catch { /* continue releasing voice resources */ }
		stopTracksSafely(outgoingMicPreopenRef.current)
		outgoingMicPreopenRef.current = null
		try {
			for (const track of voiceCallStreamRef.current?.getTracks() || []) {
				try { track.stop() } catch { /* keep releasing the remaining tracks */ }
			}
		} catch { /* continue releasing capture and playback resources */ }
		voiceCallStreamRef.current = null
		try { stopAndroidIncomingMicPrewarm() } catch { /* continue with browser resources */ }
		voiceMediaStartingRef.current = false
		if (voiceLevelRafRef.current !== null) {
			try { window.cancelAnimationFrame(voiceLevelRafRef.current) } catch { /* continue releasing audio resources */ }
			voiceLevelRafRef.current = null
		}
		voiceAnalyserRef.current = null
		const context = voiceAudioContextRef.current
		voiceAudioContextRef.current = null
		if (accessLossReason) {
			remoteVoiceAudioContextRef.current = null
			remoteVoiceAnalyserRef.current = null
		}
		if (context) {
			try { void context.close().catch(() => {}) } catch { /* continue closing playback */ }
		}
		if (accessLossReason) {
			try { void voicePlaybackRef.current?.destroyForAccessLoss().catch(() => {}) } catch { /* remain locally ended */ }
		}
		else voicePlaybackRef.current?.reset()
	}, [clearSoftRemoteVideo, stopAndroidIncomingMicPrewarm, stopSoftLocalVideo])
	stopBrowserMediaRef.current = stopVoiceDevices

	/**
	 * Soft BJPG / control uplink. Controls and old-style BJPG share seq with PCM;
	 * split-seq video (peer announced video ≥ 2) passes its own `seqOverride`.
	 */
	const sendSoftVoiceUplink = useCallback(async (
		plain: Uint8Array,
		mediaKind?: 'video',
		seqOverride?: number,
	): Promise<boolean> => {
		const offer = voiceCallOfferRef.current
		const sendLease = browserCallRef.current
		const sendToken = voiceStartTokenRef.current
		const sendAllowed = () => {
			if (sendToken !== voiceStartTokenRef.current || !voiceCallLiveRef.current) return false
			if (offer?.proto === 4 && !isCashTreesNativeWebView()) {
				return !!sendLease && isBrowserVoiceCallLeaseActive(sendLease)
					&& isBrowserVoiceCallActive(offer.callId, offer.sessionId)
			}
			return true
		}
		if (!sendAllowed()) return false
		const key = voiceCallKeyRef.current
		const targetSessionId = voiceCallPeerSessionRef.current
		const localSessionId = voiceCallSessionRef.current?.trim() || ''
		const callId = offer?.callId || ''
		const frameRoute =
			voicePeerRouteRef.current || chatData.chatData?.routersArmoreds?.trim() || ''
		const peerWallet =
			voicePeerWalletRef.current.trim()
			|| (typeof toAddress === 'string' ? toAddress.trim() : '')
		if (
			!(key instanceof Uint8Array)
			|| key.length !== 32
			|| !frameRoute
			|| !callId
			|| !targetSessionId
			|| !localSessionId
		) {
			return false
		}
		const payload = await encryptVoiceFrame(key, plain)
		if (!sendAllowed()) return false
		return sendWorkerVoiceFrame(frameRoute, {
			type: 'voice_frame_v1',
			callId,
			sessionId: localSessionId,
			targetSessionId,
			...(peerWallet ? { to: peerWallet } : {}),
			seq: seqOverride ?? voiceFrameSeqRef.current++,
			timestamp: Math.floor(Date.now() / 1000),
			...(mediaKind ? { mediaKind } : {}),
			payload,
		})
	}, [chatData, toAddress])

	/**
	 * Announce what this page can receive (`voice_media_caps_v1`, AES control).
	 * Only when the page itself carries the call media (not inside a native shell).
	 */
	/** Degrade to BJP2 (§3A.4): stop the BV01 uplink, declare BJP2-only caps, and tell the peer. */
	const fallbackToBjp2 = useCallback((reason: string) => {
		bv01UplinkRef.current?.stop()
		bv01UplinkRef.current = null
		setBv01Fallback(true)
		console.info('[voice-video] bv01 fallback to bjp2', reason)
		sendMediaCapsRef.current('bv01-fallback')
	}, [])

	/** Starts the BV01 uplink for the negotiated codec. Any failure or oversize at the smallest size falls back to BJP2. */
	const startBv01Uplink = useCallback((codec: 'h264' | 'vp8') => {
		bv01StartingRef.current = true
		const up = new Bv01VideoUplink({
			codec,
			// One kind=1 frame per BV01 packet; seq from the page's video sequence (VOICE_VIDEO_SEQ_BASE range).
			send: (packet) => sendSoftVoiceUplink(packet, 'video', VOICE_VIDEO_SEQ_BASE + (++softVideoSeqRef.current)),
			onFallback: (reason) => fallbackToBjp2(reason),
		})
		up.start().then(() => {
			bv01UplinkRef.current = up
			console.info('[voice-video] bv01 uplink started', codec)
		}, (error: unknown) => {
			console.info('[voice-video] bv01 start failed', error instanceof Error ? error.message : String(error))
			fallbackToBjp2('start_failed')
		}).finally(() => {
			bv01StartingRef.current = false
		})
	}, [fallbackToBjp2, sendSoftVoiceUplink])

	/** Picture request to the peer (`voice_video_pli_v1`, rate limit is in the downlink). */
	const sendBv01Pli = () => {
		const callId = voiceCallOfferRef.current?.callId || ''
		const sessionId = voiceCallSessionRef.current?.trim() || ''
		if (!callId || !sessionId) return
		void sendSoftVoiceUplink(new TextEncoder().encode(JSON.stringify({
			type: 'voice_video_pli_v1',
			callId,
			sessionId,
			at: Date.now(),
		})))
	}

	/** BV01 packet from the wire (kind=1 by magic): reassembly, decode and the existing picture element. */
	const handleBv01Rx = (plain: Uint8Array) => {
		let dl = bv01DownlinkRef.current
		if (!dl) {
			const codec: 'h264' | 'vp8' = plain[4] === 2 ? 'vp8' : 'h264'
			dl = new Bv01VideoDownlink({
				codec,
				onPicture: (jpeg, captureMs, width, height) => {
					showRemoteVideoFrame({ width, height, frameId: 0, captureMs, jpeg })
				},
				sendPli: sendBv01Pli,
				onUnsupported: () => fallbackToBjp2('rx_config_unsupported'),
			})
			bv01DownlinkRef.current = dl
			const started = dl
			void started.start().catch(() => {
				if (bv01DownlinkRef.current === started) bv01DownlinkRef.current = null
			})
		}
		dl.push(plain)
	}

	sendMediaCapsRef.current = (reason: string) => {
		if (isCashTreesNativeWebView()) return
		const offer = voiceCallOfferRef.current
		const callId = offer?.callId || ''
		const localSessionId = voiceCallSessionRef.current?.trim() || ''
		if (!callId || !localSessionId) return
		if (offer?.proto === 4 && !isBrowserVoiceCallActive(callId, offer.sessionId)) return
		if (capsSenderNow() === 'worker') {
			// r5: the Worker builds and seals the caps; the page only asks it to announce again.
			const localVideo = currentLocalVideoCaps()
			void sendWorkerVoiceCaps(callId, localVideo.video, [...localVideo.codecs])
			console.info('[voice-video] media caps refresh requested', reason)
			return
		}
		if (capsSenderNow() === 'none') return
		// Locked r16 fields only (addendum 8390c5e55013: no legacy `timestamp` on outgoing caps).
		// The page has no Opus yet, so it reports only what it can receive now.
		const body = new TextEncoder().encode(JSON.stringify(buildVoiceMediaCapsV1({
			callId,
			sessionId: localSessionId,
			at: Date.now(),
			video: currentLocalVideoCaps().video,
			codecs: currentLocalVideoCaps().codecs,
		})))
		void sendSoftVoiceUplink(body)
		console.info('[voice-video] media caps sent', reason)
	}

	announceMediaCapsRef.current = (reason: string) => {
		try { capsBurstCancelRef.current?.() } catch { /* ignore */ }
		capsBurstCancelRef.current = null
		const offer = voiceCallOfferRef.current
		const callId = offer?.callId || ''
		if (!callId) return
		// r5: in a V4 browser call the Worker runs its own burst after activation; the page does not burst.
		if (capsSenderNow() === 'worker') return
		if (offer?.proto === 4 && !isCashTreesNativeWebView()) {
			const burstToken = voiceStartTokenRef.current
			const sessionId = offer.sessionId
			capsBurstCancelRef.current = scheduleCapsBurstOnActive({
				burstMs: MEDIA_CAPS_BURST_MS,
				isTokenValid: () =>
					burstToken === voiceStartTokenRef.current &&
					voiceCallLiveRef.current &&
					sameCallId(voiceCallOfferRef.current?.callId, callId),
				isActive: () => isBrowserVoiceCallActive(callId, sessionId),
				subscribe: subscribeBrowserVoiceCall,
				onBurst: (delay) => sendMediaCapsRef.current(`${reason}+${delay}`),
			})
			return
		}
		for (const delay of MEDIA_CAPS_BURST_MS) {
			window.setTimeout(() => {
				if (!voiceCallLiveRef.current || !sameCallId(voiceCallOfferRef.current?.callId, callId)) return
				sendMediaCapsRef.current(`${reason}+${delay}`)
			}, delay)
		}
	}

	const toggleSoftLocalVideo = useCallback(async () => {
		if (softLocalVideoOn) {
			const callId = voiceCallOfferRef.current?.callId || ''
			const localSessionId = voiceCallSessionRef.current?.trim() || ''
			stopSoftLocalVideo()
			const gen = ++softVideoToggleGenRef.current
			const localEoa = (() => { try { return new ethers.Wallet(privateKey).address } catch { return '' } })()
			if (callId && localSessionId && localEoa) {
				// One "off" time for every repeat, so the peer can order it against a later "on".
				// `at` and `timestamp` share that reading; `from` is required by the contract.
				const body = new TextEncoder().encode(JSON.stringify(buildPeerVideoControlV1({
					kind: 'disable',
					callId,
					sessionId: localSessionId,
					from: localEoa,
					now: Date.now(),
				})))
				// A single control frame can be dropped on the way; repeat it until
				// the camera comes back on or the call ends.
				for (const delay of VIDEO_OFF_REPEAT_MS) {
					window.setTimeout(() => {
						if (softVideoToggleGenRef.current !== gen) return
						if (!voiceCallLiveRef.current || !sameCallId(voiceCallOfferRef.current?.callId, callId)) return
						void sendSoftVoiceUplink(body)
					}, delay)
				}
			}
			return
		}
		const videoGeneration = ++softVideoToggleGenRef.current
		if (voiceCallState !== 'outgoing' || !voiceCallLiveRef.current) {
			setVoiceVideoNote('Answer the call before starting video.')
			return
		}
		if (!navigator.mediaDevices?.getUserMedia) {
			setVoiceVideoNote('Camera is not available in this browser.')
			return
		}
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
				audio: false,
			})
			if (videoGeneration !== softVideoToggleGenRef.current) {
				stream.getTracks().forEach(track => track.stop())
				return
			}
			softLocalVideoStreamRef.current = stream
			setSoftLocalVideoOn(true)
			setVoiceVideoNote(null)
			const el = softLocalVideoElRef.current
			if (el) {
				el.srcObject = stream
				el.muted = true
				el.playsInline = true
				void el.play().catch(() => {})
			}
			const callId = voiceCallOfferRef.current?.callId || ''
			const localSessionId = voiceCallSessionRef.current?.trim() || ''
			const localEoa = (() => { try { return new ethers.Wallet(privateKey).address } catch { return '' } })()
			if (callId && localSessionId && localEoa) {
				// The peer learns our capability even if a caps frame was lost: `video` and `v` carry the same value.
				const body = new TextEncoder().encode(JSON.stringify(buildPeerVideoControlV1({
					kind: 'enable',
					callId,
					sessionId: localSessionId,
					from: localEoa,
					video: currentLocalVideoCaps().video,
					now: Date.now(),
				})))
				void sendSoftVoiceUplink(body)
				// The enable above can be dropped like any late control frame.
				if (capsSenderNow() === 'worker') sendMediaCapsRef.current('video-on')
				else announceMediaCapsRef.current('video-on')
			}
			const canvas = document.createElement('canvas')
			const ctx = canvas.getContext('2d')
			const probe = document.createElement('video')
			probe.muted = true
			probe.playsInline = true
			probe.srcObject = stream
			await probe.play().catch(() => {})
			if (videoGeneration !== softVideoToggleGenRef.current) {
				probe.pause()
				probe.srcObject = null
				return
			}
			let cancelled = false
			let timer: ReturnType<typeof setTimeout> | undefined
			let videoInFlight = 0
			const stop = () => {
				// Cancel capture only — Soft PiP / MediaStream lifecycle is owned by
				// stopSoftLocalVideo (do not stop tracks here or Soft preview dies early).
				cancelled = true
				if (timer !== undefined) clearTimeout(timer)
				timer = undefined
				try { probe.pause() } catch { /* ignore */ }
				probe.srcObject = null
			}
			softVideoCaptureStopRef.current = stop
			const notePeerVideo = (patch: Record<string, unknown>) => {
				const host = window as Window & { __voicePeerVideo?: Record<string, unknown> }
				host.__voicePeerVideo = { ...(host.__voicePeerVideo || {}), ...patch, at: Date.now() }
			}
			const schedule = () => {
				// Read the uplink state at each scheduling, never a cached value: BV01 active → 67 ms, otherwise BJP2 → 200 ms.
				const delay = bv01UplinkRef.current ? SOFT_VIDEO_BV01_CAPTURE_MS : SOFT_VIDEO_BJP2_CAPTURE_MS
				timer = setTimeout(() => {
					void (async () => {
						if (cancelled) return
						try {
							if (!ctx) return
							const stats = softVideoStatsRef.current
							// Enough frames on the way: skip this one (no seq used), so a slow
							// path costs frame rate instead of piling up stale frames.
							// BV01 once both sides negotiated h264 or vp8; until the uplink is up the BJP2 path keeps running.
							if (!bv01UplinkRef.current && !bv01StartingRef.current) {
								const neg = negotiateVideoSend(
									currentLocalVideoCaps(),
									peerVideoCapsRef.current > 0 ? { video: peerVideoCapsRef.current, codecs: peerVideoCodecsRef.current } : null,
								)
								if ((neg === 'h264' || neg === 'vp8') && probe.videoWidth >= 2) startBv01Uplink(neg)
							}
							const bv = bv01UplinkRef.current
							if (bv && probe.videoWidth >= 2) {
								// Drawn at the uplink's current ladder size; the bounded in-flight check lives in the uplink.
								const [bw, bh] = bv.size
								if (canvas.width !== bw || canvas.height !== bh) {
									canvas.width = bw
									canvas.height = bh
								}
								ctx.drawImage(probe, 0, 0, bw, bh)
								stats.txCap += 1
								bv.submit(new VideoFrame(canvas, { timestamp: Date.now() * 1000 }))
								return
							}
							if (videoInFlight >= SOFT_VIDEO_MAX_IN_FLIGHT) {
								stats.txBusy += 1
								return
							}
							const captureMs = Date.now()
							stats.txCap += 1
							// 320 px long edge and ≤ 8.8 KB, like the shells: the relay
							// rejects larger payloads, so full 640×480 frames never arrived.
							const encoded = await encodeSoftVideoJpeg(probe, canvas, ctx)
							if (cancelled || videoGeneration !== softVideoToggleGenRef.current) return
							stats.txEncodeMs += Date.now() - captureMs
							if (!encoded) {
								stats.txOversize += 1
								return
							}
							if (cancelled) return
							const { jpeg, w, h } = encoded
							softVideoFrameIdRef.current += 1
							// Split seq + capture time only for peers that announced it.
							const split = peerVideoCapsRef.current >= 2
							const framed = split
								? encodeBjp2Frame(jpeg, w, h, softVideoFrameIdRef.current, captureMs)
								: encodeBjpgFrame(jpeg, w, h, softVideoFrameIdRef.current)
							const seqOverride = split ? VOICE_VIDEO_SEQ_BASE + (++softVideoSeqRef.current) : undefined
							const frameId = softVideoFrameIdRef.current
							const sendStarted = Date.now()
							// Do not wait for the post: it takes about half a second, and
							// waiting held the camera to under 1.5 frames per second.
							videoInFlight += 1
							void sendSoftVoiceUplink(framed, 'video', seqOverride)
								.catch(() => false)
								.then((sent) => {
									if (cancelled || videoGeneration !== softVideoToggleGenRef.current) return
									const done = softVideoStatsRef.current
									done.txSendMs += Date.now() - sendStarted
									if (sent) {
										done.txSent += 1
										done.txJpegBytes += jpeg.length
									} else {
										done.txFail += 1
									}
									softVideoStatsRef.current = flushSoftVideoStats(done, peerVideoCapsRef.current)
									notePeerVideo({ localSent: sent, frameId, w, h, jpegBytes: jpeg.length })
								})
								.finally(() => {
									videoInFlight -= 1
								})
						} catch (error) {
							if (cancelled || videoGeneration !== softVideoToggleGenRef.current) return
							notePeerVideo({
								localCaptureFail: error instanceof Error ? error.message : String(error),
							})
						} finally {
							if (!cancelled && videoGeneration === softVideoToggleGenRef.current) schedule()
						}
					})()
				}, delay)
			}
			schedule()
		} catch (error) {
			if (videoGeneration !== softVideoToggleGenRef.current) return
			setSoftLocalVideoOn(false)
			setVoiceVideoNote(
				error instanceof Error && /Permission|NotAllowed/i.test(error.message)
					? 'Camera permission was denied.'
					: 'Camera could not start.',
			)
		}
	}, [privateKey, sendSoftVoiceUplink, softLocalVideoOn, startBv01Uplink, stopSoftLocalVideo, voiceCallState])

	const detachLocalVoiceCall = useCallback(() => {
		const call = browserCallRef.current
		if (call && finishBrowserVoiceCall(call, {cause: 'local_hangup', notifyPeer: false})) return
		setDialPendingToken(null)
		voiceStartTokenRef.current += 1
		voiceCallLiveRef.current = false
		const offer = voiceCallOfferRef.current
		const localSession = voiceCallSessionRef.current
		const peerSession = voiceCallPeerSessionRef.current
		if (offer?.sessionId) locallyEndedVoiceSessionsRef.current.add(offer.sessionId)
		if (offer?.callId) locallyEndedVoiceSessionsRef.current.add(offer.callId)
		if (localSession) locallyEndedVoiceSessionsRef.current.add(localSession)
		if (peerSession) locallyEndedVoiceSessionsRef.current.add(peerSession)
		if (offer?.callId && offer.sessionId) markVoiceCallTerminal(offer.callId, offer.sessionId)
		voiceCallOfferRef.current = null
		voiceCallSessionRef.current = null
		voiceCallPeerSessionRef.current = null
		voiceCallKeyRef.current = null
		voicePeerRouteRef.current = ''
		voicePeerWalletRef.current = ''
		voiceReceiveSessionRef.current = null
		resetVoiceRx()
		voiceMediaStartingRef.current = false
		peerVideoCapsRef.current = 0
		peerVideoCodecsRef.current = []
		bv01UplinkRef.current?.stop()
		bv01UplinkRef.current = null
		bv01DownlinkRef.current?.close()
		bv01DownlinkRef.current = null
		setBv01Fallback(false)
		peerVideoGateRef.current = newPeerVideoGate()
		softVideoToggleGenRef.current += 1
		softVideoSeqRef.current = 0
		softVideoStatsRef.current = newSoftVideoStats()
		const controller = voiceControllerRef.current
		voiceControllerRef.current = null
		try { capsBurstCancelRef.current?.() } catch { /* already stopped */ }
		capsBurstCancelRef.current = null
		try { voiceCaptureStopRef.current?.() } catch { /* already stopped */ }
		voiceCaptureStopRef.current = null
		stopSoftLocalVideo()
		clearSoftRemoteVideo()
		outgoingMicPreopenRef.current?.getTracks().forEach((track) => track.stop())
		outgoingMicPreopenRef.current = null
		voiceCallStreamRef.current?.getTracks().forEach((track) => track.stop())
		voiceCallStreamRef.current = null
		voicePlaybackRef.current?.reset()
		setVoiceCallConnecting(false)
		setVoiceCallMinimized(false)
		setLiveVoiceSessionId('')
		setVoiceCallAnswered(false)
		setVoiceCallState('idle')
		if (controller) void controller.end(false)
		else if (localSession) void stopWorkerVoiceListen(localSession)
	}, [clearSoftRemoteVideo, stopSoftLocalVideo])

	// App admits offers globally. The conversation reads only the in-memory offer and
	// verified callback inbox; message history cannot ring or open a call.
	useEffect(() => {
		let ringTimer: number | undefined
		const refresh = () => {
			window.clearTimeout(ringTimer)
			const eoa = profiles?.[0]?.keyID || ''
			if (!eoa) return
			const incoming = rememberedRingingV4Offers(eoa, toAddress)[0]
			if (incoming) {
				const until = voiceCallOfferRingingUntil(incoming)
				ringTimer = window.setTimeout(refresh, Math.max(0, until - Date.now()))
				const liveSessions = new Set([
					voiceCallOfferRef.current?.sessionId || '',
					voiceCallPeerSessionRef.current || '',
					voiceCallSessionRef.current || '',
				].filter(Boolean))
				const currentStartMs = normalizeVoiceTimestampMs(voiceCallOfferRef.current?.timestamp)
				if (offerReplacesLiveCall(incoming, liveSessions, currentStartMs)) detachLocalVoiceCall()
				const address = recoverVoiceCallOfferSigner(incoming) || ''
				const tag = formatLookedUpBeamioTag(address ? resolvePeerSearchResult(address)?.username : '')
				const mismatch = voiceCallClaimMismatchesKey(incoming, address || null, tag)
				setIncomingVoiceOffer(previous =>
					sameCallId(previous?.callId, incoming.callId) && sameCallId(previous?.sessionId, incoming.sessionId)
						? previous : incoming)
				setIncomingCaller({
					address, tag,
					claimedTag: mismatch ? claimedVoiceCallerTag(incoming) : '',
					claimedAddress: mismatch ? claimedVoiceCallerAddress(incoming) : '',
					identityWarning: mismatch ? VOICE_CALL_IDENTITY_WARNING : '',
				})
			} else {
				setIncomingVoiceOffer(previous => previous?.proto === 4 ? null : previous)
			}
			const offer = voiceCallOfferRef.current
			const controller = voiceControllerRef.current
			if (isCashTreesNativeWebView() || !offer || !controller) return
			const accept = pendingBrowserV4Accept(offer.callId, offer.sessionId)
			if (!accept || voiceAcceptHandledRef.current.has(accept.callId) ||
				locallyEndedVoiceSessionsRef.current.has(accept.callId) ||
				locallyEndedVoiceSessionsRef.current.has(accept.sessionId)) return
			voiceAcceptHandledRef.current.add(accept.callId)
			void (async () => {
				const opened = await controller.applyAccept(accept)
				if (voiceControllerRef.current !== controller) return
				if (!opened) {
					// F7 (relay key check failed): the controller already ended the call as connection_lost; keep that text.
					if (controller.relayCheckFailed) return
					voiceAcceptHandledRef.current.delete(accept.callId)
					setVoiceError(VOICE_RELAY_OPEN_ERROR)
					void endVoiceCallRef.current?.('ended')
					return
				}
				voiceCallSessionRef.current = opened.sessionId
				voiceCallPeerSessionRef.current = opened.peerSessionId
				if (!sameCallId(voiceReceiveSessionRef.current, opened.peerSessionId)) {
					voiceReceiveSessionRef.current = opened.peerSessionId
					voiceRxReorderRef.current?.reset(1)
					voiceRxQueueRef.current?.clear()
				}
				voiceCallLiveRef.current = true
				setVoiceCallAnswered(true)
				setVoiceCallMinimized(false)
				setVoiceCallState('outgoing')
				void voicePlaybackRef.current?.resume()
				upsertPhoneCallRecord({
					callId: accept.callId, sessionId: accept.sessionId, peerAddress: toAddress,
					direction: 'outgoing', status: 'answered', createdAt: Date.now(), answeredAt: Date.now(),
				})
				void startVoiceMedia()
			})()
		}
		window.addEventListener(INCOMING_VOICE_OFFER_AVAILABLE, refresh)
		window.addEventListener(VOICE_V4_SIGNAL_AVAILABLE, refresh)
		refresh()
		return () => {
			window.clearTimeout(ringTimer)
			window.removeEventListener(INCOMING_VOICE_OFFER_AVAILABLE, refresh)
			window.removeEventListener(VOICE_V4_SIGNAL_AVAILABLE, refresh)
		}
	}, [detachLocalVoiceCall, liveVoiceSessionId, profiles, resolvePeerSearchResult, startVoiceMedia, toAddress, upsertPhoneCallRecord])

	const acceptVoiceCall = useCallback(async (offerOverride?: VoiceCallSignal | null) => {
		const offer = offerOverride || incomingVoiceOffer
		const callerEoa = recoverVoiceCallOfferSigner(offer as VoiceCallSignal | null)
		// S3: every pre-3891 exit must leave a page-inline English alert; keep action idle.
		if (incomingVoiceAction !== 'idle') return
		if (!V4_RELAY_INTEROP_READY) {
			setVoiceError(VOICE_RELAY_OPEN_ERROR)
			return
		}
		if (!offer || !callerEoa) {
			const missing = missingCallerAcceptOutcome(callHeldText('answer'))
			setVoiceError(missing.alert)
			return
		}
		if (offer.proto === 4 && isCashTreesNativeWebView() && !nativeV4HostRuntimeReady(offer.to || '')) {
			setVoiceError(tu('call.upgrade.incoming'))
			return
		}
		if (!beginCall()) {
			setVoiceError(
				beginCallBlockedMessage(hasBrowserVoiceCall(), {
					busy: tu('recovery.native.busy'),
					noAccount: tu('account.unavailable.no_account'),
				}),
			)
			return
		}
		const answerAuthorizedAtMs = Date.now()
		const browserCall = browserCallRef.current
		armVoicePlayback()
		incomingAcceptIdsRef.current = offer.callId && offer.sessionId ? { callId: offer.callId, sessionId: offer.sessionId } : null
		setIncomingVoiceAction('accepting')
		setVoiceError(null)
		setVoiceCallMinimized(false)
		setVoiceCallConnecting(true)
		setVoiceCallState('outgoing')
		// Android: prefer mic opened while Telecom was still RINGING (prewarm).
		// Otherwise open ASAP before route/PGP work. ConnectionServiceFocus may
		// flip MODE_IN_COMMUNICATION ~3.4s after Answer even with deferred setActive.
		setDialPendingToken(null)
		const answerToken = ++voiceStartTokenRef.current
		const answerEnded = () => answerToken !== voiceStartTokenRef.current
		const cancelledByAccessLoss = () => !!browserCall && accessLossEndedCallsRef.current.has(browserCall)
		let earlyMicStream: MediaStream | null = null
		/** S2: never leave incomingVoiceAction stuck on 'accepting' without a visible alert. */
		const failAccept = (message: string) => {
			if (cancelledByAccessLoss()) {
				stopTracksSafely(earlyMicStream)
				earlyMicStream = null
				return
			}
			discardCallSetup(browserCall)
			stopTracksSafely(earlyMicStream)
			earlyMicStream = null
			setVoiceError(message)
			setVoiceCallConnecting(false)
			setVoiceCallState('idle')
			setIncomingVoiceAction('idle')
		}
		if (getCashTreesNativeNfcHost() === 'android' && navigator.mediaDevices?.getUserMedia) {
			const sleepEarly = (ms: number) =>
				new Promise<void>((resolve) => {
					window.setTimeout(resolve, ms)
				})
			const isTransientEarly = (error: unknown): boolean => {
				const name = error instanceof DOMException ? error.name : ''
				return (
					name === 'NotFoundError' ||
					name === 'DevicesNotFoundError' ||
					name === 'NotReadableError' ||
					name === 'TrackStartError' ||
					name === 'AbortError'
				)
			}
			const offerSessionId = String(offer.sessionId || '')
			const prewarmed = takeAndroidIncomingMicPrewarm(offerSessionId)
			if (prewarmed) {
				earlyMicStream = prewarmed
				voiceCallStreamRef.current = earlyMicStream
			} else {
				const earlyDelaysMs = [0, 200, 500, 1000, 2000, 3500, 5000]
				for (let attempt = 0; attempt < earlyDelaysMs.length; attempt += 1) {
					const delay = earlyDelaysMs[attempt] ?? 0
					if (delay > 0) await sleepEarly(delay)
					if (answerEnded()) {
						failAccept(tu('pgp.temporary.body'))
						return
					}
					try {
						earlyMicStream = await navigator.mediaDevices.getUserMedia(voiceCaptureConstraints(true))
						if (answerEnded()) {
							earlyMicStream.getTracks().forEach(track => track.stop())
							failAccept(tu('pgp.temporary.body'))
							return
						}
						voiceCallStreamRef.current = earlyMicStream
						break
					} catch (earlyError) {
						const canRetry = isTransientEarly(earlyError) && attempt + 1 < earlyDelaysMs.length
						earlyMicStream = null
						if (!canRetry) break
					}
				}
			}
		}
		// the answer goes to the CALLER's key and route, read from the caller's own chat record. The open chat is
		// not the caller's record, so its copy is never used here.
		// S1: signature-verified V4 + first_fetch_pending held material may proceed (resolvePeerVoiceMaterialAsync).
		// route_unconfirmed / fingerprint_changed stay empty → existing callHeldText('answer'). S2: bound resolve timeout.
		const { material: callerPeer, timedOut: peerTimedOut } = await racePeerMaterialAccept(
			() => resolvePeerVoiceMaterialAsync(profiles?.[0]?.chats, callerEoa, privateKey),
			PEER_MATERIAL_ACCEPT_TIMEOUT_MS,
			(fn, ms) => window.setTimeout(fn, ms) as unknown as number,
			(id) => window.clearTimeout(id),
		)
		if (answerEnded()) {
			failAccept(acceptFailMessageForEndedOrTimeout(tu('pgp.temporary.body')))
			return
		}
		if (peerTimedOut) {
			failAccept(acceptFailMessageForEndedOrTimeout(tu('pgp.temporary.body')))
			return
		}
		let route = ''
		let recipientPgp = ''
		let routeReadFailed = false
		if (callerPeer.peerPgp && callerPeer.peerRoute) {
			route = callerPeer.peerRoute
			recipientPgp = callerPeer.peerPgp
		} else {
			// Empty material: route_unconfirmed / fingerprint_changed / missing route — keep existing held copy.
			failAccept(callHeldText('answer'))
			return
		}
		if (!route || !recipientPgp) {
			failAccept(
				!recipientPgp && !routeReadFailed
					? 'Voice calling requires the contact to register Chat encryption first.'
					: 'Voice calling could not resolve the contact mailbox route. Please try again.',
			)
			return
		}
		const answerCapability = await probeCallCapabilityNow()
		if (answerEnded()) {
			failAccept(tu('pgp.temporary.body'))
			return
		}
		if (!callAllowed(answerCapability)) {
			// Fail closed and visible (the decision): the incoming call is not answered; the update prompt shows.
			failAccept(tu('call.upgrade.incoming'))
			return
		}
		voicePeerRouteRef.current = route
		voicePeerWalletRef.current = callerEoa
		try {
			const mailboxAligned = await alignLiveGossipRouteToChain(privateKey, allNodes)
			if (answerEnded()) {
				failAccept(tu('pgp.temporary.body'))
				return
			}
			if (!mailboxAligned) {
				failAccept(mailboxAlignErrorMessage())
				return
			}
			const localWallet = new ethers.Wallet(privateKey).address
			const controller = createVoiceCallController({
				privateKey,
				localCallId: String(CoNET_Data?.beamio?.accountName || localWallet).trim() || localWallet,
				peerEoa: callerEoa,
				peerPgp: recipientPgp,
				peerRoute: route,
				allNodes,
				bindBrowserCall: browserCall ? identity => bindBrowserVoiceCall(browserCall, identity) : undefined,
				calleeAuthorizedAtMs: answerAuthorizedAtMs,
			})
			if (browserCall && !attachBrowserVoiceController(browserCall, controller)) {
				failAccept(VOICE_RELAY_OPEN_ERROR)
				return
			}
			if (!isCashTreesNativeWebView()) voiceControllerRef.current = controller
			const channel = await controller.acceptIncoming(offer as VoiceCallSignal, answerAuthorizedAtMs)
			if (answerEnded()) {
				if (!browserCall) void controller.end(false)
				failAccept(tu('pgp.temporary.body'))
				return
			}
			const nativeShellOwnsAccept = isCashTreesNativeWebView() && !channel
			if (!channel && !nativeShellOwnsAccept) {
				if (voiceControllerRef.current === controller) voiceControllerRef.current = null
				setIncomingVoiceOffer(null)
				failAccept(VOICE_RELAY_OPEN_ERROR)
				return
			}
			voiceControllerRef.current = controller
			const dialerSessionId = String(offer.sessionId || '').trim()
			const localSessionId = channel?.sessionId || dialerSessionId
			voiceCallKeyRef.current = channel?.sessionKey || null
			setVoiceCallMuted(false)
			setVoiceLevelSamples([])
			voiceCallSessionRef.current = localSessionId
			// Callee: frames go to the caller's voice channel (created by us in the accept).
			voiceCallPeerSessionRef.current = channel?.peerSessionId || dialerSessionId
			voiceCallLiveRef.current = true
			voiceCallOfferRef.current = {
				callId: channel?.callId || offer.callId,
				sessionId: dialerSessionId,
				proto: offer.proto === 4 ? 4 : undefined,
				from: offer.from,
				timestamp: offer.timestamp,
				expiresAt: offer.expiresAt,
			}
			if (!nativeShellOwnsAccept && offer.proto === 4 && voiceCallPeerSessionRef.current &&
				!sameCallId(voiceReceiveSessionRef.current, voiceCallPeerSessionRef.current)) {
				voiceReceiveSessionRef.current = voiceCallPeerSessionRef.current
				voiceRxReorderRef.current?.reset(1)
				voiceRxQueueRef.current?.clear()
			}
			setLiveVoiceSessionId(dialerSessionId)
			setVoiceCallAnswered(true)
			setIncomingVoiceOffer(null)
			setVoiceCallState('outgoing')
			upsertPhoneCallRecord({
				callId: offer.callId,
				sessionId: dialerSessionId,
				peerAddress: offer.from,
				direction: 'incoming',
				status: 'answered',
				createdAt: Number(offer.createdAt) || Date.now(),
				answeredAt: Date.now(),
			})
			markVoiceCallTerminal(offer.callId, offer.sessionId)
			// Android Answer already set the incoming Telecom connection active and
			// removed the system card. placeCall here would open another system call.
			if (getCashTreesNativeNfcHost() !== 'android') {
				dispatchNativeSystemCallAction('startSystemCall', {
					callId: offer.callId,
					sessionId: offer.sessionId,
					peerAddress: offer.from,
					// Opaque title only — EOA as CallKit name collapses bottom chrome.
					displayName: tu('call_system_title'),
				})
			}
			if (!nativeShellOwnsAccept) {
				forgetIncomingVoiceOffer(offer.callId, offer.sessionId)
				await startVoiceMedia(earlyMicStream)
				if (answerEnded()) {
					failAccept(tu('pgp.temporary.body'))
					return
				}
			} else {
				// Shell owns mic uplink + AES Accept; stop unused WebView GUM.
				earlyMicStream?.getTracks().forEach((track) => track.stop())
			}
			earlyMicStream = null
			setVoiceCallConnecting(false)
			setVoiceCallMinimized(false)
		} catch {
			if (answerEnded()) {
				failAccept(tu('pgp.temporary.body'))
				return
			}
			failAccept(tu('call.held.answer'))
		} finally {
			if (!answerEnded()) setIncomingVoiceAction('idle')
		}
	}, [
		allNodes,
		beginCall,
		chatData.chatData,
		incomingVoiceAction,
		incomingVoiceOffer,
		privateKey,
		armVoicePlayback,
		startVoiceMedia,
		takeAndroidIncomingMicPrewarm,
		upsertPhoneCallRecord,
	])

	// Android: open mic while Telecom is still RINGING (MODE_RINGTONE). Answer
	// later flips MODE_IN_COMMUNICATION (~3.4s) and WebView getUserMedia NotFounds.
	// Not in shells with the native voice channel: they record and end calls
	// themselves, and the stream stayed open after the call (camera blocked).
	useEffect(() => {
		const sessionId = typeof incomingVoiceOffer?.sessionId === 'string' ? incomingVoiceOffer.sessionId : ''
		if (
			!shouldPrewarmAndroidMic({
				host: getCashTreesNativeNfcHost(),
				shellOwnsCallAudio: androidShellOwnsCallAudio(),
				sessionId,
				hasGetUserMedia: Boolean(navigator.mediaDevices?.getUserMedia),
			})
		) {
			return
		}
		const liveSameSession =
			sameCallId(androidIncomingMicPrewarmSessionRef.current, sessionId) &&
			Boolean(androidIncomingMicPrewarmRef.current?.getAudioTracks().some((t) => t.readyState === 'live'))
		if (liveSameSession) return

		let cancelled = false
		let expiry: number | undefined
		void (async () => {
			try {
				const stream = await navigator.mediaDevices.getUserMedia(voiceCaptureConstraints(true))
				if (cancelled) {
					stream.getTracks().forEach((track) => {
						try {
							track.stop()
						} catch {
							/* ignore */
						}
					})
					return
				}
				stopAndroidIncomingMicPrewarm()
				androidIncomingMicPrewarmRef.current = stream
				androidIncomingMicPrewarmSessionRef.current = sessionId
				// Never outlive the ring window, whatever happens to the offer.
				expiry = window.setTimeout(() => {
					if (!sameCallId(androidIncomingMicPrewarmSessionRef.current, sessionId)) return
					stopAndroidIncomingMicPrewarm(sessionId)
				}, androidMicPrewarmMaxMs(INCOMING_CALL_RING_TIMEOUT_MS))
			} catch {
				/* mic prewarm failed; Answer will request again */
			}
		})()
		return () => {
			cancelled = true
			if (expiry !== undefined) window.clearTimeout(expiry)
			// Offer cleared or replaced: an untaken stream for it is not needed.
			// Answer takes it first (takeAndroidIncomingMicPrewarm), so this is a no-op then.
			stopAndroidIncomingMicPrewarm(sessionId)
		}
	}, [incomingVoiceOffer?.sessionId, stopAndroidIncomingMicPrewarm])

	// Page hidden with no ringing offer and no call: nothing will use the prewarm.
	useEffect(() => {
		if (getCashTreesNativeNfcHost() !== 'android') return
		const releaseIfIdle = () => {
			if (
				shouldReleaseAndroidMicPrewarm({
					pageHidden: document.visibilityState === 'hidden',
					hasIncomingOffer: Boolean(incomingVoiceOffer?.sessionId),
					callIdle: voiceCallState !== 'outgoing',
				})
			) {
				stopAndroidIncomingMicPrewarm()
			}
		}
		releaseIfIdle()
		document.addEventListener('visibilitychange', releaseIfIdle)
		return () => document.removeEventListener('visibilitychange', releaseIfIdle)
	}, [incomingVoiceOffer?.sessionId, voiceCallState, stopAndroidIncomingMicPrewarm])

	const rejectVoiceCall = useCallback(async (offerOverride?: VoiceCallSignal | null) => {
		const offer = offerOverride || incomingVoiceOffer
		if (!offer || incomingVoiceAction !== 'idle') return
		stopAndroidIncomingMicPrewarm(String(offer.sessionId || ''))
		setIncomingVoiceAction('declining')
		try {
			const localWallet = new ethers.Wallet(privateKey).address
			// Always resolve materials for offer.from — never the open Chat thread.
			const chats = (profiles?.[0]?.chats || []) as Array<{
				address?: string
				chatData?: { publicArmored?: string; routersArmoreds?: string }
			}>
			const { peerPgp, peerRoute } = await resolvePeerVoiceMaterialAsync(
				chats,
				String(offer.from || ''),
				privateKey,
			)
			await declineIncomingVoiceOffer({
				privateKey,
				localCallId: String(CoNET_Data?.beamio?.accountName || localWallet).trim() || localWallet,
				peerEoa: offer.from,
				peerPgp,
				peerRoute,
				allNodes,
			}, offer as VoiceCallSignal)
			upsertPhoneCallRecord({
				callId: offer.callId,
				sessionId: offer.sessionId,
				peerAddress: offer.from,
				direction: 'incoming',
				status: 'declined',
				createdAt: Number(offer.createdAt) || Date.now(),
				endedAt: Date.now(),
			})
			markVoiceCallTerminal(offer.callId, offer.sessionId)
			dispatchNativeSystemCallAction('endSystemCall', { callId: offer.callId })
			setIncomingVoiceOffer(null)
		} finally {
			setIncomingVoiceAction('idle')
		}
	}, [
		allNodes,
		incomingVoiceAction,
		incomingVoiceOffer,
		privateKey,
		profiles,
		stopAndroidIncomingMicPrewarm,
		upsertPhoneCallRecord,
	])

	const acceptVoiceCallTap = useReliableTapHandler(() => {
		void acceptVoiceCall()
	})
	const rejectVoiceCallTap = useReliableTapHandler(() => {
		void rejectVoiceCall()
	})

	const endVoiceCall = useCallback(async (
		requestedStatus?: PhoneCallRecord['status'],
		notifyPeer = true,
		idHint?: { callId?: string; sessionId?: string; peerAddress?: string },
		browserEnd?: BrowserCallEnd,
	) => {
		// An end that names another call (a replayed cancel of an older incoming
		// offer, a shell action for a call that is not ours) closes only that
		// call's record, offer and system call. The current call, above all a
		// dial that is still ringing, keeps going. A current call whose record
		// already ended is stale state: the end then tears it down as before.
		const currentOffer = voiceCallOfferRef.current
		const hintedOffer=lookupIncomingVoiceOffer(String(idHint?.callId || ''),String(idHint?.sessionId || ''))
		const nativeV4Call = isCashTreesNativeWebView() && (currentOffer?.proto === 4 || hintedOffer?.proto === 4)
		const callRows: PhoneCallRecord[] = Array.isArray(CoNET_Data?.profiles?.[0]?.phoneCalls)
			? CoNET_Data!.profiles[0].phoneCalls
			: (Array.isArray(profiles?.[0]?.phoneCalls) ? profiles[0].phoneCalls : [])
		const currentRow = currentOffer ? findPhoneCallByIds(callRows, currentOffer) : undefined
		const currentIds = isPhoneCallTerminalStatus(currentRow?.status)
			? []
			: [
				currentOffer?.callId,
				currentOffer?.sessionId,
				voiceCallSessionRef.current,
				voiceCallPeerSessionRef.current,
			]
		if (endHintTargetsOtherCall(idHint, currentIds, voiceCallStartingRef.current)) {
			const otherCallId = String(idHint?.callId || '').trim()
			const otherSessionId = String(idHint?.sessionId || '').trim()
			// the row keeps the ids as the shell sent them; the trimmed ones stay for matching and control.
			const otherCallIdRaw = String(idHint?.callId ?? '')
			const otherSessionIdRaw = String(idHint?.sessionId ?? '')
			const otherRow = findPhoneCallByIds(callRows, { callId: otherCallId, sessionId: otherSessionId })
			const otherOffer = lookupIncomingVoiceOffer(otherCallId, otherSessionId)
			console.info('[voice-end] other call, current call kept', {
				callId: otherCallId.slice(0, 8),
				status: requestedStatus || '',
			})
			if (otherSessionId) locallyEndedVoiceSessionsRef.current.add(otherSessionId)
			if (otherCallId) locallyEndedVoiceSessionsRef.current.add(otherCallId)
			markVoiceCallTerminal(otherCallId || otherSessionId, otherSessionId || otherCallId)
			forgetIncomingVoiceOffer(otherCallId || otherSessionId, otherSessionId || otherCallId)
			setIncomingVoiceOffer(previous =>
				previous && phoneCallIdsOverlap(previous, { callId: otherCallId, sessionId: otherSessionId })
					? null
					: previous)
			if (otherRow || otherOffer) {
				const endedAt = Date.now()
				const status = isPhoneCallTerminalStatus(otherRow?.status)
					? otherRow!.status
					: (requestedStatus || (otherRow?.status === 'answered' ? 'ended' : 'cancelled'))
				upsertPhoneCallRecord({
					callId: otherRow?.callId || otherCallIdRaw || '',
					sessionId: otherRow?.sessionId || otherSessionIdRaw || '',
					peerAddress: otherRow?.peerAddress || otherOffer?.from || String(idHint?.peerAddress || '').trim(),
					direction: otherRow?.direction || 'incoming',
					status,
					createdAt: otherRow?.createdAt || Number(otherOffer?.createdAt) || endedAt,
					endedAt: isPhoneCallTerminalStatus(otherRow?.status) ? otherRow?.endedAt : endedAt,
					durationMs: otherRow?.durationMs,
				})
			}
			if (!nativeV4Call && pageEndsSystemCall(requestedStatus, isCashTreesNativeWebView())) {
				dispatchNativeSystemCallAction('endSystemCall', {
					callId: otherCallId || otherSessionId,
					sessionId: otherSessionId || otherCallId,
				})
			}
			return
		}
		const browserCall = browserCallRef.current
		if (!browserEnd && browserCall) {
			// Pre-connect cancel (Chat call protocol §5A) before the browser early return below: the hang-up path's cancel is not reached for a browser caller.
			const pendingOffer = voiceCallOfferRef.current
			void sendBrowserPreAnswerCancel({
				offer: pendingOffer, toAddress, proto: pendingOffer?.proto,
				// J1025 一: "connected" is the active signal, so a hang-up in the accept-to-active window still sends the cancel.
				wasConnected: isBrowserVoiceCallActive(pendingOffer?.callId, pendingOffer?.sessionId),
				notifyPeer, requestedStatus, privateKey, chats: profiles?.[0]?.chats, nodes: allNodes,
				// J1017: an accepted call has no outgoing row on the callee's side, so the row filter is lifted for it.
				callRows: voiceCallAnsweredRef.current ? null : callRowsForCancel(), shell: isShellContext(), send: sendMessage, resolvePeer: resolvePeerVoiceMaterialAsync,
			})
			if (finishBrowserVoiceCall(browserCall, {
				cause: 'local_hangup', notifyPeer: notifyPeer && requestedStatus !== 'timed_out', status: requestedStatus,
			})) return
		}
		// Hang-up during a busy hold (or the hold's own end): no second close.
		if (busyHoldTimerRef.current !== null) {
			window.clearTimeout(busyHoldTimerRef.current)
			busyHoldTimerRef.current = null
		}
		voiceCallLiveRef.current = false
		setVoiceDialFailed(false)
		// Invalidate a call that is still being set up (see voiceStartTokenRef).
		setDialPendingToken(null)
		voiceStartTokenRef.current += 1
		outgoingMicPreopenRef.current?.getTracks().forEach((track) => track.stop())
		outgoingMicPreopenRef.current = null
		// Capture IDs before clearing — quiet disconnect may already have wiped refs
		// when callRejected arrives; idHint keeps the chat bubble updateable.
		const sessionId = String(idHint?.sessionId || voiceCallSessionRef.current || '').trim()
		// the row keeps the ids as the shell sent them (untrimmed); the trimmed ids stay for matching and control.
		const sessionIdRaw = String(idHint?.sessionId || voiceCallSessionRef.current || '')
		const callIdRaw = String(idHint?.callId || browserEnd?.identity?.callId || voiceCallOfferRef.current?.callId || '')
		const callSessionIdRaw = String(idHint?.sessionId || browserEnd?.identity?.sessionId || voiceCallOfferRef.current?.sessionId || voiceCallSessionRef.current || '')
		const callId = callIdRaw.trim()
		const callSessionId = String(
			idHint?.sessionId ||
			browserEnd?.identity?.sessionId ||
			voiceCallOfferRef.current?.sessionId ||
			sessionId ||
			'',
		).trim()
		const peerSessionId = voiceCallPeerSessionRef.current || ''
		const hintPeer = String(idHint?.peerAddress || '').trim()
		const rowsSource = Array.isArray(CoNET_Data?.profiles?.[0]?.phoneCalls)
			? CoNET_Data!.profiles[0].phoneCalls
			: (Array.isArray(profiles?.[0]?.phoneCalls) ? profiles[0].phoneCalls : [])
		// Without ids, fall back to this peer's open call from the last 15 minutes
		// (a call never runs longer). With a callId the record must match it: an
		// older open row of the same peer is another call, never this one.
		const fallbackSince = Date.now() - VOICE_CALL_MAX_DURATION_MS
		const previous = findPhoneCallByIds(rowsSource, { callId, sessionId: callSessionId || sessionId })
			|| (!browserEnd && !callId && (hintPeer || toAddress)
				? [...rowsSource]
					.filter((item: PhoneCallRecord) =>
						(item.direction === 'outgoing' || item.direction === 'incoming') &&
						(item.status === 'ringing' || item.status === 'answered') &&
						phoneCallStampMs(item.createdAt) >= fallbackSince &&
						String(item.peerAddress || '').toLowerCase() === String(hintPeer || toAddress).toLowerCase())
					.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))[0]
				: undefined)
		const upsertCallId = callId || previous?.callId || ''
		const upsertSessionId = callSessionId || sessionId || previous?.sessionId || ''
		const endRowCallId = callIdRaw || previous?.callId || ''
		const endRowSessionId = callSessionIdRaw || sessionIdRaw || previous?.sessionId || ''
		const upsertId = String(upsertCallId || upsertSessionId || '').trim()
		if (upsertSessionId) locallyEndedVoiceSessionsRef.current.add(upsertSessionId)
		if (upsertCallId) locallyEndedVoiceSessionsRef.current.add(upsertCallId)
		if (sessionId) locallyEndedVoiceSessionsRef.current.add(sessionId)
		if (peerSessionId) locallyEndedVoiceSessionsRef.current.add(peerSessionId)
		if (upsertCallId && upsertSessionId) markVoiceCallTerminal(upsertCallId, upsertSessionId)
		else if (upsertSessionId) markVoiceCallTerminal(upsertSessionId, upsertSessionId)
		if (upsertCallId || upsertSessionId) {
			forgetIncomingVoiceOffer(upsertCallId || upsertSessionId, upsertSessionId || upsertCallId)
		}
		// Never reopen the call surface after Hang Up (native showActiveVoiceCall race).
		pendingShowActiveCallRef.current = false
		// Write terminal status BEFORE idle / clearing refs so "Calling" cannot stick
		// after dialer already hid.
		let endSystemCallByRow = false
		if (upsertId && browserEnd?.cause !== 'account_changed' && browserEnd?.cause !== 'setup_failed') {
			const terminalAlready = isPhoneCallTerminalStatus(previous?.status)
			// No row yet for a known call: the page never dialed it, so it is an
			// incoming call whose offer the page has not read yet (the shell rang
			// and ended it natively). Record it as incoming; never borrow the
			// direction, start or duration of another call.
			const unseenIncoming = !previous && Boolean(callId) && voiceCallState !== 'outgoing'
			const unseenAnswered = unseenIncoming &&
				phoneCallWasAnswered({ callId: upsertCallId, sessionId: upsertSessionId } as PhoneCallRecord)
			const status = terminalAlready && (!requestedStatus || requestedStatus === 'ended' || requestedStatus === 'cancelled')
				? previous!.status
				: (requestedStatus
					|| (unseenIncoming ? (unseenAnswered ? 'ended' : 'cancelled')
						: previous?.status === 'ringing' ? 'cancelled' : previous?.status === 'missed' ? 'missed' : 'ended'))
			const endedAt = Date.now()
			upsertPhoneCallRecord({
				callId: endRowCallId,
				sessionId: endRowSessionId,
				peerAddress: previous?.peerAddress || hintPeer || (unseenIncoming ? '' : toAddress),
				direction: previous?.direction || (unseenIncoming ? 'incoming' : 'outgoing'),
				status,
				createdAt: previous?.createdAt || endedAt,
				endedAt,
				durationMs: previous?.answeredAt ? Math.max(0, endedAt - previous.answeredAt) : previous?.durationMs,
			})
			// A busy shell dialer plays its own busy tone before ending.
			endSystemCallByRow = pageEndsSystemCall(status, isCashTreesNativeWebView())
		}
		// Snapshot before clearing — native Accept never creates a controller, so
		// hangup must still reach the dialer via AES + Chat when notifyPeer.
		const offerForHangup = voiceCallOfferRef.current
		clearConnectedCallIfMatches(offerForHangup?.callId, offerForHangup?.sessionId || voiceCallSessionRef.current || undefined)
		voiceCallOfferRef.current = null
		voiceCallSessionRef.current = null
		voiceCallPeerSessionRef.current = null
		const controller = voiceControllerRef.current
		voiceControllerRef.current = null
		// A connected call (answered) ends its system call locally on hang-up (v63 §70). The PWA sends voice_end_v1 itself (controller.end).
		const wasConnectedHangup = voiceCallAnsweredRef.current
			// J1025 一: the active signal, read here before finishBrowserVoiceCall clears it (pre-connect cancel judgment only).
			// Shell: the native active key of this call. Answered is set at accept, before active, so it is not the signal here (J1017).
			const wasActiveHangup = browserEnd ? browserEnd.wasActive === true : nativeV4ActiveKeyIsCall(nativeV4ActiveAppliedRef.current, offerForHangup?.callId, offerForHangup?.sessionId)
		setVoiceError(null)
		setVoiceCallConnecting(false)
		setVoiceCallMinimized(false)
		setLiveVoiceSessionId('')
		setVoiceCallAnswered(false)
		setIncomingVoiceOffer(null)
		setVoiceCallState('idle')
		const endAccess = browserVoiceAccessGeneration()
		finishVoiceCallLocally(() => {
			if (!browserEnd) stopVoiceDevices()
			setIncomingVoiceAction('idle')
			setVoiceLevelSamples([])
			setRemoteVoiceLevelSamples([])
			setVoiceSpeakerOn(true)
			setVoiceVideoNote(null)
			setVoiceCallMuted(false)
			voiceCallKeyRef.current = null
			voiceCallPeerSessionRef.current = null
			voiceCallSessionRef.current = null
			voicePeerRouteRef.current = ''
			voicePeerWalletRef.current = ''
			voiceReceiveSessionRef.current = null
			resetVoiceRx()
			if (!nativeV4Call && wasConnectedHangup && offerForHangup?.callId && offerForHangup.sessionId) {
				dispatchNativeSystemCallAction('endSystemCall', {
					callId: offerForHangup.callId,
					sessionId: offerForHangup.sessionId,
				})
			} else if (!nativeV4Call && endSystemCallByRow) {
				dispatchNativeSystemCallAction('endSystemCall', {
					callId: upsertCallId || upsertId,
					sessionId: upsertSessionId || upsertId,
				})
			}
			const nativeOffer = offerForHangup ?? hintedOffer
			if (nativeV4Call && notifyPeer && nativeOffer) {
				sendNativeV4HangupIntent(nativeOffer.callId, nativeOffer.sessionId, shellPublicEoaOrEmpty().toLowerCase())
			}
		}, async () => {
			// The delivery microtask can run after a synchronous browser lock or logout.
			if (endAccess !== browserVoiceAccessGeneration()) return
			// Pre-connect cancel (Chat call protocol §5A): an unanswered caller's hang-up (page key or browser) or ring timeout sends the pre-connect cancel.
			if (preconnectCancelDue({ browserEnd, proto: offerForHangup?.proto, wasConnected: wasActiveHangup, notifyPeer, requestedStatus })) {
				await sendPreconnectCancelOnce({
					offer: { ...offerForHangup, to: toAddress }, privateKey, chats: profiles?.[0]?.chats, nodes: allNodes,
					callRows: wasConnectedHangup ? null : callRowsForCancel(), shell: isShellContext(),
					send: sendMessage, resolvePeer: resolvePeerVoiceMaterialAsync,
				})
			}
			// Browser end and Forget are owned by the lifecycle; the native host owns V4 signing.
			if (browserEnd) return
			if (!nativeV4Call && controller) {
				if (requestedStatus === 'timed_out' && notifyPeer) {
					await controller.notifyRingTimeout()
					await controller.end(false)
				} else {
					await controller.end(notifyPeer)
				}
			} else if (!nativeV4Call) {
				if (notifyPeer && offerForHangup?.callId && offerForHangup.proto !== 4 && privateKey) {
					const hangupPeer = String(
						offerForHangup.from || hintPeer || toAddress || '',
					).trim()
					if (hangupPeer) {
						void (async () => {
							try {
								// The shell (iOS / Android) sends the ringing cancel itself.
								const shellCancel = nativeDialerCancelOutcome(offerForHangup.callId)
								if (shellCancel !== 'none') return
								const chats = (profiles?.[0]?.chats || []) as Array<{
									address?: string
									chatData?: { publicArmored?: string; routersArmoreds?: string }
								}>
								const { peerPgp } = await resolvePeerVoiceMaterialAsync(
									chats,
									hangupPeer,
									privateKey,
								)
								const selfAddress = new ethers.Wallet(privateKey).address
								if (peerPgp) {
									const signal = makeVoiceCallSignal({
										type: 'voice_end_v1',
										callId: offerForHangup.callId,
										sessionId:
											offerForHangup.sessionId ||
											upsertSessionId ||
											sessionId,
										from: selfAddress,
										to: hangupPeer,
									})
									await sendMessage(
										peerPgp,
										JSON.stringify(signal),
										privateKey,
										allNodes,
										{ beamioNoPush: true },
									)
								}
							} catch {
								/* best-effort peer hangup */
							}
						})()
					}
				}
				if (sessionId) await stopWorkerVoiceListen(sessionId, notifyPeer)
			}
		})
	}, [allNodes, privateKey, profiles, stopVoiceDevices, toAddress, upsertPhoneCallRecord, voiceCallState])
	closeBrowserViewRef.current = end => {
		browserCallRef.current = null
		void endVoiceCall(end.status, false, undefined, end)
		if (end.cause === 'connection_lost' || end.cause === 'transport_stopped') setVoiceError('Call ended: connection lost')
	}

	useEffect(() => {
		if (!isCashTreesNativeWebView()) return
		const onActive = (event?: Event) => {
			if (voiceCallOwnedElsewhereRef.current) return
			const id = event
				? (event as CustomEvent<{callId:string;sessionId:string;eoa:string;generation:string}>).detail
				: nativeVoiceV4Bridge.activeIdentity()
			if (!id || !nativeVoiceV4Bridge.isActive(id.callId,id.sessionId,id.eoa,id.generation)) return
			const activeKey=`${id.eoa}:${id.callId}:${id.sessionId}:${id.generation}`
			if(nativeV4ActiveAppliedRef.current===activeKey)return
			const eoa = shellPublicEoaOrEmpty().toLowerCase()
			if (id.eoa !== eoa) return
			const incoming = lookupIncomingVoiceOffer(id.callId,id.sessionId)
			const current = voiceCallOfferRef.current
			const currentMatches = !!current && sameCallId(current.callId,id.callId) && sameCallId(current.sessionId,id.sessionId)
			const bridged = incoming || currentMatches ? null : nativeVoiceV4Bridge.currentOffer(id.callId,id.sessionId,id.eoa,id.generation)
			if (!incoming && !currentMatches && (!bridged || bridged.to !== id.eoa)) return
			nativeV4ActiveAppliedRef.current=activeKey
			const peer = incoming?.from || bridged?.from || toAddress
			if (incoming) {
				voiceCallOfferRef.current = {callId:id.callId,sessionId:id.sessionId,proto:4,from:incoming.from,
					timestamp:incoming.timestamp,expiresAt:incoming.expiresAt}
				voicePeerWalletRef.current = incoming.from
				forgetIncomingVoiceOffer(id.callId,id.sessionId)
				setIncomingVoiceOffer(null)
			} else if (bridged) {
				voiceCallOfferRef.current = {callId:id.callId,sessionId:id.sessionId,proto:4,from:bridged.from,timestamp:bridged.timestamp,expiresAt:bridged.expiresAt}
				voicePeerWalletRef.current = bridged.from
			}
			voiceCallLiveRef.current=true
			setLiveVoiceSessionId(id.sessionId)
			setVoiceCallAnswered(true)
			setVoiceCallConnecting(false)
			setVoiceCallState('outgoing')
			upsertPhoneCallRecord({callId:id.callId,sessionId:id.sessionId,peerAddress:peer,
				direction:incoming||bridged?'incoming':'outgoing',status:'answered',
				createdAt:Number((incoming||bridged)?.createdAt)||Date.now(),answeredAt:Date.now()})
		}
		const onTerminal=(event:Event)=>{
			if (voiceCallOwnedElsewhereRef.current) return
			const detail=(event as CustomEvent<{callId:string;sessionId:string;cause:string}>).detail
			if (!detail) return
			const current=voiceCallOfferRef.current
			const incoming=lookupIncomingVoiceOffer(detail.callId,detail.sessionId)
			if ((!current || current.proto!==4 || !sameCallId(current.callId,detail.callId) || !sameCallId(current.sessionId,detail.sessionId)) &&
				(!incoming || incoming.proto!==4)) return
			// Pre-connect cancel (J1017, ih (b)): a local hang-up or a connection loss before active (Android connection_lost, J1127 pc1), and a setup failure (voice_accept_or_relay_failed, B6 §7),
			// send it here. iOS reports its setup failure as local_hangup (VoiceV4RelayTransport.swift:61). A pre-active
			// nativeCallHangup (VoiceV4HostCall finish: only when active) may not be emitted, so onTerminal is the fallback. The entry.end() path
			// and this path send once together (claimPreconnectCancelSend).
			if (current && current.proto === 4 && sameCallId(current.callId, detail.callId) && sameCallId(current.sessionId, detail.sessionId)) notePageHeldCall(detail.callId, detail.sessionId)
			const cancel = preconnectCancelTerminalDecision({
					cause: detail.cause,
					sameCall: Boolean(current && current.proto === 4 && sameCallId(current.callId, detail.callId) && sameCallId(current.sessionId, detail.sessionId)),
					activeKeyIsCall: nativeV4ActiveKeyIsCall(nativeV4ActiveAppliedRef.current, detail.callId, detail.sessionId),
					answered: voiceCallAnsweredRef.current,
				})
				if (current && cancel.send) {
				void sendPreconnectCancelRef.current(current, cancel.callerKnown)
			}
			void endVoiceCall('ended',false,{callId:detail.callId,sessionId:detail.sessionId}).then(()=>{
				if(detail.cause==='connection_lost')setVoiceError('Call ended: connection lost')
			})
		}
		window.addEventListener('beamio-voice-v4-active',onActive)
		window.addEventListener('beamio-voice-v4-terminal',onTerminal)
		onActive()
		return ()=>{
			window.removeEventListener('beamio-voice-v4-active',onActive)
			window.removeEventListener('beamio-voice-v4-terminal',onTerminal)
		}
	},[endVoiceCall,privateKey,toAddress,upsertPhoneCallRecord])

	// Browser call link watchdog. The worker's media SSE is not reopened when
	// it drops mid-call, so audio stopped while both sides showed the call.
	// Once media runs: 8 s without a peer frame reopens voice_listen for the same
	// session (backoff 1/2/4/8 s; voice_unlisten first from the 2nd try, since
	// the mailbox answers session_conflict while it still holds the old socket).
	// No wake fields, no wallet: the session id is the only capability used.
	// No peer frame AND no accepted uplink for 25 s ends the call.
	useEffect(() => {
		if (isCashTreesNativeWebView()) return
		if (voiceCallState !== 'outgoing' || !voiceCallAnswered) return
		const sessionId = voiceCallSessionRef.current?.trim() || ''
		if (!sessionId) return
		const link = newVoiceLinkState(Date.now())
		voiceLinkRef.current = link
		setVoiceReconnecting(false)
		let disposed = false
		const timer = window.setInterval(() => {
			if (disposed) return
			const decision = tickVoiceLink(link, Date.now())
			if (decision.kind === 'none') return
			if (decision.kind === 'lost') {
				setVoiceReconnecting(false)
				console.warn('[voice-link] connection lost', { attempts: link.attempt })
				// endVoiceCall clears voiceError; show the reason once it is done.
				// For V4, the Worker owns both clocks and emits the global terminal.
				if (!browserCallRef.current) {
					void endVoiceCall('ended', false).finally(() => setVoiceError('Call ended: connection lost'))
				}
				return
			}
			if (decision.startedReconnecting) setVoiceReconnecting(true)
			if (decision.kind !== 'reconnect') return
			link.inFlight = true
			void (async () => {
				try {
					// v3 caller: our own channel is known only after the accept, so
					// read it now rather than when this effect started.
					const current = voiceCallSessionRef.current?.trim() || sessionId
					const v4Controller=voiceCallOfferRef.current?.proto===4 ? voiceControllerRef.current : null
					if (decision.unlistenFirst && !v4Controller) {
						await stopWorkerVoiceListen(current)
						await new Promise((done) => setTimeout(done, 1_500))
					}
					if (disposed) return
					const ok = v4Controller ? await v4Controller.reconnect() : await startWorkerVoiceListen(current)
					console.info('[voice-link] reopen', { attempt: decision.attempt, ok })
				} finally {
					link.inFlight = false
				}
			})()
		}, 1_000)
		return () => {
			disposed = true
			window.clearInterval(timer)
		}
	}, [endVoiceCall, voiceCallAnswered, voiceCallState])

	// A failed browser dial has no call to end: just close the call window.
	const endOrDismissVoiceCall = useCallback(() => {
		if (voiceDialFailed && !voiceCallSessionRef.current) {
			setVoiceDialFailed(false)
			setVoiceCallState('idle')
			return
		}
		void endVoiceCall()
	}, [endVoiceCall, voiceDialFailed])

	useEffect(() => {
		const latest = [...messages].reverse().find((message) => message.from === 'them' && message.text)
		if (!latest?.text || !incomingVoiceOffer) return
		const signal = storedVoiceSignal(latest)
		if (
			signal?.type === 'voice_end_v1' &&
			sameCallId(signal.sessionId, incomingVoiceOffer.sessionId)
		) {
			// The caller cancelled this incoming call. End only that call (its ids
			// below): a call this page dialed meanwhile must keep ringing.
			markVoiceCallTerminal(signal.callId, signal.sessionId)
			setIncomingVoiceOffer(null)
			void endVoiceCall('cancelled', false, {
				callId: signal.callId || incomingVoiceOffer.callId,
				sessionId: signal.sessionId,
				peerAddress: incomingVoiceOffer.from,
			})
		}
	}, [endVoiceCall, incomingVoiceOffer, messages])

	useEffect(() => {
		const onIncomingCancelled = (event: Event) => {
			const detail = (event as CustomEvent<{ callId?: string; sessionId?: string }>).detail
			if (!detail?.callId || !detail.sessionId) return
			const ringing = Boolean(incomingVoiceOffer) && sameCallId(incomingVoiceOffer?.callId, detail.callId) && sameCallId(incomingVoiceOffer?.sessionId, detail.sessionId)
			// J1025 一: in the browser, an accepted call not yet active takes the cancel of that same call (the shell keeps its own rules).
			const offerNow = voiceCallOfferRef.current
			const connectedIds = !isCashTreesNativeWebView() && voiceCallAnsweredRef.current && offerNow && !isBrowserVoiceCallActive(offerNow.callId, offerNow.sessionId)
				? { callId: offerNow.callId, sessionId: offerNow.sessionId }
				: null
			// J1017 (Q2c): the caller's own browser dial before its accept is processed (ringing, not answered, not active).
			// The callee's verified cancel of this call ends it. A shell caller is handled by the shell, not here.
			const dialingIds = !isCashTreesNativeWebView() && offerNow && offerNow.proto === 4 && !voiceCallAnsweredRef.current && !isBrowserVoiceCallActive(offerNow.callId, offerNow.sessionId)
				? { callId: offerNow.callId, sessionId: offerNow.sessionId }
				: null
			if (!incomingCancelApplies({ ringing, accepting: incomingVoiceAction === 'accepting', acceptingIds: incomingAcceptIdsRef.current, connected: connectedIds, dialing: dialingIds }, { callId: detail.callId, sessionId: detail.sessionId })) return
			setIncomingVoiceOffer(null)
			void endVoiceCall('cancelled', false, { callId: detail.callId, sessionId: detail.sessionId, peerAddress: incomingVoiceOffer?.from })
		}
		window.addEventListener('beamio-voice-incoming-cancelled', onIncomingCancelled)
		return () => window.removeEventListener('beamio-voice-incoming-cancelled', onIncomingCancelled)
	}, [endVoiceCall, incomingVoiceAction, incomingVoiceOffer])

	const toggleVoiceCallMute = useCallback(() => {
		const nextMuted = !voiceCallMuted
		voiceCallMutedRef.current = nextMuted
		voiceCallStreamRef.current?.getAudioTracks().forEach(track => {
			track.enabled = !nextMuted
		})
		setVoiceCallMuted(nextMuted)
	}, [voiceCallMuted])

	const autoVoiceCallActionHandledRef = useRef<string | null>(null)
	const remoteRejectHandledRef = useRef<string | null>(null)
	const remoteEndHandledRef = useRef<string | null>(null)
	useEffect(() => {
		if (!handoffVoiceError) return
		setVoiceError(handoffVoiceError)
		onHandoffVoiceErrorConsumed?.()
	}, [handoffVoiceError, onHandoffVoiceErrorConsumed])
	useEffect(() => {
		if (!autoVoiceCallAction) return
		const offer = autoVoiceCallOffer
			? rememberedRingingV4Offers(profiles?.[0]?.keyID || '', toAddress).find(candidate =>
				sameCallId(candidate.callId, autoVoiceCallOffer.callId)
				&& sameCallId(candidate.sessionId, autoVoiceCallOffer.sessionId))
			: incomingVoiceOffer
		if (!offer?.sessionId) {
			if (autoVoiceCallOffer) {
				onAutoVoiceCallActionHandled?.()
				if (autoVoiceCallAction === 'reject') onAutoVoiceRejectDone?.()
			}
			return
		}
		const ended =
			locallyEndedVoiceSessionsRef.current.has(String(offer.sessionId)) ||
			(offer.callId ? locallyEndedVoiceSessionsRef.current.has(String(offer.callId)) : false)
		if (ended) {
			onAutoVoiceCallActionHandled?.()
			if (autoVoiceCallAction === 'reject') onAutoVoiceRejectDone?.()
			return
		}
		const key = JSON.stringify([offer.callId, offer.sessionId, autoVoiceCallAction])
		if (autoVoiceCallActionHandledRef.current === key) return
		autoVoiceCallActionHandledRef.current = key
		onAutoVoiceCallActionHandled?.()
		if (autoVoiceCallAction === 'accept') {
			void acceptVoiceCall(offer as VoiceCallSignal)
		} else {
			// Decline from the call list card or the global window: the thread stays
			// hidden; tell the parent once the reject is out so it can close it.
			void rejectVoiceCall(offer as VoiceCallSignal).finally(() => onAutoVoiceRejectDone?.())
		}
	}, [acceptVoiceCall, autoVoiceCallAction, autoVoiceCallOffer, incomingVoiceOffer, onAutoVoiceCallActionHandled, onAutoVoiceRejectDone, profiles, rejectVoiceCall, toAddress])

	useEffect(() => {
		if (voiceCallState !== 'outgoing') return
		const offer = voiceCallOfferRef.current
		if (!offer) return
		for (let index = messages.length - 1; index >= 0; index -= 1) {
			const message = messages[index]
			if (message.from !== 'them' || !message.text) continue
			const signal = storedVoiceSignal(message)
			const peerStatus = signal?.type === 'voice_call_reject_v1'
				? 'declined'
				: signal?.type === 'voice_call_timeout_v1'
					? 'timed_out'
					: null
			if (
				!peerStatus ||
				!signal ||
				!sameCallId(signal.callId, offer.callId) ||
				!sameCallId(signal.sessionId, offer.sessionId)
			) continue
			const mark = Number(signal.timestamp || signal.createdAt)
			if (
				!Number.isFinite(mark) ||
				mark <= Number(offer.timestamp || 0) ||
				mark > Date.now() + 60_000 ||
				sameCallId(remoteRejectHandledRef.current, signal.sessionId)
			) continue
			remoteRejectHandledRef.current = signal.sessionId
			void endVoiceCall(peerStatus, false, { callId: offer.callId, sessionId: offer.sessionId })
			return
		}
	}, [endVoiceCall, messages, voiceCallState])

	// Peer Hang Up on a live call, Chat copy. The peer's `end()` sends
	// `voice_end_v1` over the user-PGP Chat path, and its `sessionId` is the
	// peer's own session, so the call is matched by callId (unique per call).
	// Without this the call screen stayed up after the other side hung up.
	useEffect(() => {
		if (voiceCallState !== 'outgoing') return
		const offer = voiceCallOfferRef.current
		if (!offer?.callId) return
		for (let index = messages.length - 1; index >= 0; index -= 1) {
			const message = messages[index]
			if (message.from !== 'them' || !message.text) continue
			const signal = storedVoiceSignal(message)
			if (signal?.type !== 'voice_end_v1' || !sameCallId(signal.callId, offer.callId)) continue
			const mark = Number(signal.timestamp || signal.createdAt)
			if (
				!Number.isFinite(mark) ||
				mark <= Number(offer.timestamp || 0) ||
				mark > Date.now() + 60_000 ||
				sameCallId(remoteEndHandledRef.current, offer.callId)
			) continue
			remoteEndHandledRef.current = offer.callId
			void endVoiceCall('ended', false, { callId: offer.callId, sessionId: offer.sessionId })
			return
		}
	}, [endVoiceCall, messages, voiceCallState])

	// Row reader and sender for the effects and the dial path; they read the same page state the hang-up path reads.
	const callRowsForCancel = (): ReadonlyArray<{ callId?: string; sessionId?: string; direction?: string }> =>
		(CoNET_Data?.profiles?.[0]?.phoneCalls ?? profiles?.[0]?.phoneCalls ?? []) as ReadonlyArray<{ callId?: string; sessionId?: string; direction?: string }>
	const sendPreconnectCancelRef = useRef<(offer: { callId?: string; sessionId?: string; to?: string; expiresAt?: number }, callerKnown: boolean) => Promise<void>>(async () => {})
	sendPreconnectCancelRef.current = async (offer, callerKnown) => {
		await sendPreconnectCancelOnce({
			offer: { ...offer, to: offer.to || toAddress }, privateKey, chats: profiles?.[0]?.chats, nodes: allNodes,
			callRows: callerKnown ? null : callRowsForCancel(), shell: isShellContext(),
			send: sendMessage, resolvePeer: resolvePeerVoiceMaterialAsync,
		})
	}
	const endVoiceCallRef = useRef(endVoiceCall)
	// The connected call is registered for the App's native hang-up watcher (v66 §73), so it works without this page mounted.
	// The registration ends when the call is no longer connected (any end path sets voiceCallAnswered back to false), so a
	// later native event for the same handles is a no-op. Unmounting does not clear it: the call may still be connected.
	const registeredCallRef = useRef<{ callId: string; sessionId: string } | null>(null)
	const pageUnmountedRef = useRef(false)
	// Order matters: this mount effect (which resets the flag for React.StrictMode's simulated remount) is declared before the
	// unmount marker and the registration effect below, so the dev-only remount sees the flag cleared.
	useEffect(() => {
		pageUnmountedRef.current = false
		return () => { pageUnmountedRef.current = true }
	}, [])
	useEffect(() => {
		if (!voiceCallAnswered) {
			const registered = registeredCallRef.current
			if (registered) clearConnectedCallIfMatches(registered.callId, registered.sessionId)
			registeredCallRef.current = null
			return
		}
		const offer = voiceCallOfferRef.current
		const sessionId = offer?.sessionId || voiceCallSessionRef.current || ''
		if (!offer?.callId || !sessionId) return
		const callId = offer.callId
		registeredCallRef.current = { callId, sessionId }
		const call = browserCallRef.current
		setConnectedCall({ callId, sessionId, end: () => {
			if (call) finishBrowserVoiceCall(call, {cause: 'system_hangup', notifyPeer: true, status: 'ended'})
			else void endVoiceCallRef.current('ended', true, {callId, sessionId})
		} })
		// Cleanup runs when the connected state changes (the call is no longer connected). It does not run on unmount: a page
		// unmount keeps the registration (the call may still be connected, see the release notes).
		return () => {
			if (pageUnmountedRef.current) return
			clearConnectedCallIfMatches(callId, sessionId)
			registeredCallRef.current = null
		}
	}, [voiceCallAnswered])
	endVoiceCallRef.current = endVoiceCall
	// Browser busy: a new offer while this page has a call up is answered "busy" (App.tsx).
	// Shared probe: this thread reports its call; other mounted threads do not overwrite or clear it.
	useBrowserVoiceCallProbe(() => ({
		live: voiceCallLiveRef.current || voiceCallStartingRef.current,
		callId: voiceCallOfferRef.current?.callId,
		sessionId: voiceCallOfferRef.current?.sessionId,
	}))
	// Nobody answered yet? Also reads the call record and the shell's answered
	// mark: inside the shell the accept can reach the shell before this page.
	const ringTimeoutStillApplies = (offer: { callId?: string; sessionId?: string }): boolean => {
		const rows = Array.isArray(CoNET_Data?.profiles?.[0]?.phoneCalls)
			? CoNET_Data!.profiles[0].phoneCalls
			: (Array.isArray(profiles?.[0]?.phoneCalls) ? profiles[0].phoneCalls : [])
		return voiceRingTimeoutApplies({
			answered: voiceCallAnsweredRef.current,
			callId: offer.callId,
			sessionId: offer.sessionId,
			record: findPhoneCallByIds(rows, offer),
		})
	}
	const ringTimeoutStillAppliesRef = useRef(ringTimeoutStillApplies)
	ringTimeoutStillAppliesRef.current = ringTimeoutStillApplies
	useEffect(() => {
		// Answered: the ring window is over; the cleanup below drops the timer.
		if (voiceCallState !== 'outgoing' || voiceCallAnswered) return
		const offer = voiceCallOfferRef.current
		if (!offer?.sessionId) return
		const started = Number(offer.timestamp || Date.now())
		// The caller owns the ring window: time out exactly at its end. Inside the
		// iOS / Android shell the shell times out first (it sends the timeout and
		// tells us `callTimedOut`); this page timer is only the fallback there.
		// The callee's page answers with the caller's offer, so it runs this too.
		const shellSlackMs = isCashTreesNativeWebView() ? 10_000 : 0
		const delay = Math.max(0, started + INCOMING_CALL_RING_TIMEOUT_MS + shellSlackMs - Date.now())
		const timer = window.setTimeout(() => {
			if (!sameCallId(voiceCallOfferRef.current?.sessionId, offer.sessionId)) return
			if (sameCallId(remoteRejectHandledRef.current, offer.sessionId)) return
			if (!ringTimeoutStillAppliesRef.current(offer)) {
				console.info(`[voiceCall] ring window over, call answered; no timeout callId=${String(offer.callId || '').slice(0, 8)}`)
				return
			}
			remoteRejectHandledRef.current = offer.sessionId
			void endVoiceCallRef.current('timed_out', true)
		}, delay)
		return () => window.clearTimeout(timer)
	}, [voiceCallState, voiceCallAnswered])

	/**
	 * Browser dialer wake receipt. The callee's device sends `voice_call_ringing_v1`
	 * as soon as it rings: "Ringing", then the normal accept / decline / 60 s
	 * timeout. Nothing within 8 s: the push may not have woken their phone
	 * (Samsung deep sleep, force stop), say so and keep ringing. Nothing after
	 * five rings (`VOICE_PEER_UNREACHABLE_MS`): "Unreachable", the ringback stops,
	 * the call is recorded `unreachable` and ends with the cancel (`voice_end_v1`).
	 * A receipt after that is ignored. Inside the iOS / Android shell the shell
	 * runs this itself and tells the page `callUnreachable`.
	 */
	const [voicePeerWake, setVoicePeerWake] = useState<VoicePeerWake>('waiting')
	const voicePeerWakeCallRef = useRef('')
	const upsertPhoneCallRecordRef = useRef(upsertPhoneCallRecord)
	upsertPhoneCallRecordRef.current = upsertPhoneCallRecord
	// Runs again when the dial's session id is set: the offer (callId) only exists
	// after startOutgoing() returns, well after the state turned 'outgoing'.
	useEffect(() => {
		if (voiceCallState !== 'outgoing' || voiceCallAnswered) {
			if (voiceCallState !== 'outgoing') {
				voicePeerWakeCallRef.current = ''
				setVoicePeerWake('waiting')
			}
			return
		}
		const offer = voiceCallOfferRef.current
		if (!offer?.callId) {
			voicePeerWakeCallRef.current = ''
			setVoicePeerWake('waiting')
			return
		}
		if (!sameCallId(voicePeerWakeCallRef.current, offer.callId)) {
			voicePeerWakeCallRef.current = offer.callId
			setVoicePeerWake('waiting')
		}
		// The receipt may have come before this effect subscribed.
		if (wasVoicePeerRinging(offer)) setVoicePeerWake(voicePeerWakeAfterReceipt)
		const onRinging = (event: Event) => {
			const detail = (event as CustomEvent<{ callId?: string; sessionId?: string }>).detail
			if (voicePeerRingingMatches(detail, offer)) setVoicePeerWake(voicePeerWakeAfterReceipt)
		}
		window.addEventListener('beamio-voice-peer-ringing', onRinging)
		const started = Number(offer.timestamp || Date.now())
		const restrictedTimer = window.setTimeout(() => {
			setVoicePeerWake((current) => voicePeerWakeAfterTimer(current, 'restricted'))
		}, Math.max(0, started + VOICE_PEER_WAKE_TIMEOUT_MS - Date.now()))
		const timers = [restrictedTimer]
		if (!isCashTreesNativeWebView()) {
			timers.push(window.setTimeout(() => {
				const current = voiceCallOfferRef.current
				if (!sameCallId(current?.callId, offer.callId)) return
				// Read the receipt map too: a receipt in the same tick has not rendered yet.
				if (wasVoicePeerRinging(offer)) return
				// An accept in the same tick has not rendered yet either.
				if (!ringTimeoutStillAppliesRef.current(offer)) return
				setVoicePeerWake((wake) => voicePeerWakeAfterTimer(wake, 'unreachable'))
				// Record now (stops the ringback, survives a hang-up during the notice).
				upsertPhoneCallRecordRef.current({
					callId: offer.callId,
					sessionId: offer.sessionId,
					peerAddress: toAddress,
					direction: 'outgoing',
					status: 'unreachable',
					createdAt: started,
					endedAt: Date.now(),
				})
				timers.push(window.setTimeout(() => {
					if (!sameCallId(voiceCallOfferRef.current?.callId, offer.callId)) return
					if (!ringTimeoutStillAppliesRef.current(offer)) return
					void endVoiceCallRef.current('unreachable', true)
				}, VOICE_PEER_UNREACHABLE_NOTICE_MS))
			}, Math.max(0, started + VOICE_PEER_UNREACHABLE_MS - Date.now())))
		}
		return () => {
			window.removeEventListener('beamio-voice-peer-ringing', onRinging)
			timers.forEach((timer) => window.clearTimeout(timer))
		}
	}, [voiceCallState, voiceCallAnswered, liveVoiceSessionId])

	useEffect(() => {
		const currentProfiles = Array.isArray(profiles) ? profiles : []
		if (!currentProfiles.length) return
		const rows: PhoneCallRecord[] = Array.isArray(currentProfiles[0].phoneCalls) ? currentProfiles[0].phoneCalls : []
		const cutoff = Date.now() - INCOMING_CALL_RING_TIMEOUT_MS - 15_000
		let changed = false
		const nextRows = rows.map(item => {
			const started = phoneCallStampMs(item.createdAt)
			if (item.status !== 'ringing' || (started > 0 && started > cutoff)) return item
			changed = true
			return { ...item, status: 'timed_out' as const, endedAt: item.endedAt || Date.now() }
		})
		if (!changed) return
		const nextProfiles = currentProfiles.slice()
		nextProfiles[0] = { ...currentProfiles[0], phoneCalls: nextRows }
		setProfiles(nextProfiles)
		if (CoNET_Data) {
			CoNET_Data.profiles = nextProfiles
			setCoNET_Data(CoNET_Data)
		}
		void storeSystemData()
	}, [profiles, setProfiles])

	useEffect(() => {
		const onPeerStopped = (stopped: 'declined' | 'timed_out') => (event: Event) => {
			// only the instance that owns the call writes its record (a thread that is not the call's owner stays out of it)
			if (voiceCallOwnedElsewhereRef.current) return
			const detail = (event as CustomEvent<{ callId?: string; sessionId?: string; reason?: string }>).detail
			// A decline with reason "busy": the callee is in another call.
			const status: 'declined' | 'timed_out' | 'busy' = stopped === 'declined' && detail?.reason === 'busy' ? 'busy' : stopped
			const sessionId = String(detail?.sessionId || '').trim()
			const callId = String(detail?.callId || '').trim()
			// a row keeps the ids as the shell sent them, never the other field's value.
			const rowCallId = String(detail?.callId ?? '')
			const rowSessionId = String(detail?.sessionId ?? '')
			const rows: PhoneCallRecord[] = Array.isArray(CoNET_Data?.profiles?.[0]?.phoneCalls)
				? CoNET_Data!.profiles[0].phoneCalls
				: (Array.isArray(profiles?.[0]?.phoneCalls) ? profiles[0].phoneCalls : [])
			const previous = findPhoneCallByIds(rows, { callId, sessionId })
				|| [...rows]
					.filter(item => item.direction === 'outgoing' && (item.status === 'ringing' || item.status === 'answered'))
					.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))[0]
			const offer = voiceCallOfferRef.current
			const idsMatchOffer = Boolean(offer) && (
				(sessionId && sameCallId(offer?.sessionId, sessionId)) ||
				(callId && sameCallId(offer?.callId, callId)) ||
				(!sessionId && !callId)
			)
			const handledKey = sessionId || callId || offer?.sessionId || ''
			if (handledKey && remoteRejectHandledRef.current === handledKey) return
			if (handledKey) remoteRejectHandledRef.current = handledKey
			const peerAddress = previous?.peerAddress || toAddress
			// Browser dialer still ringing and the callee declined (or is busy):
			// a short busy tone, like a phone, while the window closes.
			if (status === 'declined' || status === 'busy') callTonesRef.current?.busyIfRinging()
			if (previous || callId || sessionId) {
				upsertPhoneCallRecord({
					callId: rowCallId || previous?.callId || '',
					sessionId: rowSessionId || previous?.sessionId || '',
					peerAddress,
					direction: previous?.direction || 'outgoing',
					status,
					createdAt: previous?.createdAt || Date.now(),
					endedAt: Date.now(),
				})
			}
			if (idsMatchOffer || voiceCallState === 'outgoing' || previous?.direction === 'outgoing') {
				const closeCall = () => void endVoiceCall(status, false, {
					callId: callId || previous?.callId || offer?.callId,
					sessionId: sessionId || previous?.sessionId || offer?.sessionId,
					peerAddress,
				})
				// Busy: keep the window up with "On another call" while the busy tone
				// plays; hang-up during the hold closes it at once (endVoiceCall).
				const holdMs = callWindowHoldMs(status, isCashTreesNativeWebView())
				if (holdMs > 0) {
					if (busyHoldTimerRef.current !== null) window.clearTimeout(busyHoldTimerRef.current)
					busyHoldTimerRef.current = window.setTimeout(() => {
						busyHoldTimerRef.current = null
						closeCall()
					}, holdMs)
				} else {
					closeCall()
				}
			}
		}
		const onPeerDeclined = onPeerStopped('declined')
		const onPeerTimedOut = onPeerStopped('timed_out')
		window.addEventListener('beamio-voice-peer-declined', onPeerDeclined)
		window.addEventListener('beamio-voice-peer-timed-out', onPeerTimedOut)
		return () => {
			window.removeEventListener('beamio-voice-peer-declined', onPeerDeclined)
			window.removeEventListener('beamio-voice-peer-timed-out', onPeerTimedOut)
		}
	}, [endVoiceCall, profiles, toAddress, upsertPhoneCallRecord, voiceCallState])

	useEffect(() => {
		const onNativeCallAction = (event: Event) => {
			// the call belongs to the owning instance: another thread's mounted instance does not act on it
			if (voiceCallOwnedElsewhereRef.current) return
			const detail = (event as CustomEvent<{
				action?: string
				callId?: string
				sessionId?: string
			}>).detail
			// Dial reserve (contract C2): the prepare answer carries a prepareId and no callId yet, so it is read before the guard below.
				// A reply for another prepareId is ignored; the old callDialerStarted/Failed (no prepareId) keep their path.
				if (isPrepareDialerReply(detail)) {
					prepareWaiterRef.current?.reply(detail)
					return
				}
				// Native call live (contract C3): the event carries only `live`, so it is read here, before the guard below.
				const liveNow = nativeCallLiveFromEvent(detail)
				if (liveNow !== null) {
					nativeLiveRef.current = liveNow
					setNativeCallLive(liveNow)
					return
				}
				if (!detail?.action || (!detail.callId && !detail.sessionId)) return
			// The shell ended or refused the call: drop any prewarmed WebView mic.
			if (
				detail.action === 'callEnded' ||
				detail.action === 'callRejected' ||
				detail.action === 'callTimedOut' ||
				detail.action === 'callBusy' ||
				detail.action === 'callUnreachable'
			) {
				stopAndroidIncomingMicPrewarm()
			}
			const nativeShell = isCashTreesNativeWebView()
			const nativeOffer = incomingVoiceOffer || lookupIncomingVoiceOffer(detail.callId || '', detail.sessionId || '')
			const matchesIncoming =
				Boolean(nativeOffer) &&
				((detail.sessionId && sameCallId(nativeOffer?.sessionId, detail.sessionId)) ||
					(detail.callId && sameCallId(nativeOffer?.callId, detail.callId)))
			const matchesOutgoing =
				Boolean(voiceCallOfferRef.current) &&
				((detail.sessionId && sameCallId(voiceCallOfferRef.current?.sessionId, detail.sessionId)) ||
					(detail.callId && sameCallId(voiceCallOfferRef.current?.callId, detail.callId)))
			if (detail.action === 'callDialerStarted' || detail.action === 'callDialerFailed') {
				const dialCallId = String(detail.callId || '').trim()
				const pending = nativeDialerAckRef.current
				const pendingMatch = Boolean(pending && sameCallId(pending.callId, dialCallId))
				if (detail.action === 'callDialerStarted') {
					if (pendingMatch) clearNativeDialerAck()
					return
				}
				// Failed: before the answer (attach) or later (CallKit refused the call).
				if (!pendingMatch && !matchesOutgoing) return
				cancelDialWithoutNativeDialer('failed to start', {
					callId: dialCallId || voiceCallOfferRef.current?.callId || '',
					sessionId: String(detail.sessionId || '').trim()
						|| pending?.sessionId
						|| voiceCallOfferRef.current?.sessionId
						|| '',
					peerAddress: pending?.peerAddress
						|| voicePeerWalletRef.current
						|| (typeof toAddress === 'string' ? toAddress.trim() : ''),
				})
				return
			}
			if (detail.action === 'callAnswered') {
				if (nativeShell && (nativeOffer?.proto === 4 || voiceCallOfferRef.current?.proto === 4)) return
				const answeredCallId = String(detail.callId || '').trim()
				const answeredSessionId = String(detail.sessionId || '').trim()
				if (
					(answeredSessionId && locallyEndedVoiceSessionsRef.current.has(answeredSessionId)) ||
					(answeredCallId && locallyEndedVoiceSessionsRef.current.has(answeredCallId))
				) {
					return
				}
				if (matchesIncoming) {
					// Shell already sent Accept + owns temporary media — UI sync only.
					// Still bind peerSession/key/live so PWA RX (Accept AES / video / __voicePeerRx)
					// is not stuck on no_peer_session when Chat was already mounted.
					if (nativeShell) {
						const offer = nativeOffer as VoiceCallSignal
						const dialerSessionId = String(offer.sessionId || '').trim()
						const acceptSessionId = String(detail.sessionId || '').trim() || dialerSessionId
						voiceCallOfferRef.current = {
							callId: offer.callId,
							sessionId: dialerSessionId,
							proto: offer.proto === 4 ? 4 : undefined,
							from: offer.from,
							timestamp: offer.timestamp,
							expiresAt: offer.expiresAt,
						}
						// Callee: frames from dialer use offer.sessionId as the peer media id.
						voiceCallPeerSessionRef.current = dialerSessionId
						voiceCallSessionRef.current = acceptSessionId
						voiceCallLiveRef.current = true
						voicePeerWalletRef.current = String(offer.from || '').trim()
						forgetIncomingVoiceOffer(offer.callId, offer.sessionId)
						setIncomingVoiceOffer(null)
						setLiveVoiceSessionId(dialerSessionId)
						setVoiceCallAnswered(true)
						upsertPhoneCallRecord({
							callId: offer.callId,
							sessionId: dialerSessionId,
							peerAddress: offer.from,
							direction: 'incoming',
							status: 'answered',
							createdAt: Number(offer.createdAt) || Date.now(),
							answeredAt: Date.now(),
						})
						markVoiceCallTerminal(offer.callId, offer.sessionId)
						setVoiceCallState('outgoing')
						setVoiceCallConnecting(false)
						setVoiceCallMinimized(false)
						return
					}
					void acceptVoiceCall(nativeOffer as VoiceCallSignal)
					return
				}
				if (matchesOutgoing || voiceCallState === 'outgoing') {
					// Dialer: shell enableMedia after remote accept — no PWA startVoiceMedia.
					// detail.sessionId is THIS dialer's listenSessionId (shell), NOT the
					// callee accept session — peerSession must come from AES accept frame.
					const offer = voiceCallOfferRef.current
					if (offer?.sessionId) {
						voiceAcceptHandledRef.current.add(String(detail.sessionId || offer.sessionId))
						voiceCallLiveRef.current = true
						setLiveVoiceSessionId(offer.sessionId)
						setVoiceCallAnswered(true)
						upsertPhoneCallRecord({
							callId: offer.callId,
							sessionId: offer.sessionId,
							peerAddress: toAddress,
							direction: 'outgoing',
							status: 'answered',
							createdAt: Date.now(),
							answeredAt: Date.now(),
						})
					}
					setVoiceCallConnecting(false)
					setVoiceCallMinimized(false)
					setVoiceCallState('outgoing')
				}
			} else if (detail.action === 'callRejected') {
				// Dialer reject always carries the outbound callId/sessionId. Prefer
				// treating that as outgoing so a stale incomingVoiceOffer cannot steal
				// the event and leave the chat bubble stuck on "Calling".
				const detailCallId = String(detail.callId || '').trim()
				const detailSessionId = String(detail.sessionId || '').trim()
				const rowsForReject: PhoneCallRecord[] = Array.isArray(CoNET_Data?.profiles?.[0]?.phoneCalls)
					? CoNET_Data!.profiles[0].phoneCalls
					: (Array.isArray(profiles?.[0]?.phoneCalls) ? profiles[0].phoneCalls : [])
				const matchedByIds = findPhoneCallByIds(rowsForReject, {
					callId: detailCallId,
					sessionId: detailSessionId,
				})
				// Ids that name the incoming offer and not our call are that incoming
				// call (callIds are unique), even while a dial or call is on: declining
				// a waiting call must not record or end our own call.
				const treatAsOutgoing = Boolean(
					matchesOutgoing
					|| matchedByIds?.direction === 'outgoing'
					|| (!matchesIncoming && (
						voiceCallState === 'outgoing'
						|| voiceCallOfferRef.current
						|| detailCallId
						|| detailSessionId
					)),
				)
				if (matchesIncoming && !treatAsOutgoing) {
					if (nativeShell) {
						const offer = nativeOffer as VoiceCallSignal
						forgetIncomingVoiceOffer(offer.callId, offer.sessionId)
						setIncomingVoiceOffer(null)
						upsertPhoneCallRecord({
							callId: offer.callId,
							sessionId: offer.sessionId,
							peerAddress: offer.from,
							direction: 'incoming',
							status: 'declined',
							createdAt: Number(offer.createdAt) || Date.now(),
							endedAt: Date.now(),
						})
						markVoiceCallTerminal(offer.callId, offer.sessionId)
						// Must clear full-screen call UI — terminal phoneCalls alone
						// used to leave voiceCallState stuck on outgoing.
						void endVoiceCall('declined', false, {
							callId: offer.callId,
							sessionId: offer.sessionId,
							peerAddress: offer.from,
						})
						return
					}
					void rejectVoiceCall(nativeOffer as VoiceCallSignal)
					return
				}
				// Always force declined onto the outbound bubble — dialer may already
				// have quiet-disconnected (refs idle / matchesOutgoing false).
				const previousOutgoing = (matchedByIds?.direction === 'outgoing' ? matchedByIds : undefined)
					|| findPhoneCallByIds(rowsForReject, {
						callId: detailCallId,
						sessionId: detailSessionId,
					})
					|| [...rowsForReject]
						.filter(item =>
							item.direction === 'outgoing' &&
							(item.status === 'ringing' || item.status === 'answered') &&
							(!toAddress || String(item.peerAddress || '').toLowerCase() === String(toAddress).toLowerCase()))
						.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))[0]
				const offer = voiceCallOfferRef.current
				const declineCallId = detailCallId || previousOutgoing?.callId || offer?.callId || ''
				const declineSessionId = detailSessionId || previousOutgoing?.sessionId || offer?.sessionId || ''
				// the row keeps the ids as the shell sent them; the trimmed ones stay for matching and control.
				const declineCallIdRaw = String(detail.callId ?? '') || previousOutgoing?.callId || offer?.callId || ''
				const declineSessionIdRaw = String(detail.sessionId ?? '') || previousOutgoing?.sessionId || offer?.sessionId || ''
				const peerAddress = previousOutgoing?.peerAddress || toAddress
				if (declineCallId || declineSessionId) {
					upsertPhoneCallRecord({
						callId: declineCallIdRaw,
						sessionId: declineSessionIdRaw,
						peerAddress,
						direction: 'outgoing',
						status: 'declined',
						createdAt: previousOutgoing?.createdAt || Date.now(),
						endedAt: Date.now(),
					})
					markVoiceCallTerminal(declineCallId || declineSessionId, declineSessionId || declineCallId)
				}
				void endVoiceCall('declined', false, {
					callId: declineCallId,
					sessionId: declineSessionId,
					peerAddress,
				})
			} else if (detail.action === 'callTimedOut' && matchesIncoming && nativeOffer) {
				const offer = nativeOffer as VoiceCallSignal
				if (nativeShell) {
					forgetIncomingVoiceOffer(offer.callId, offer.sessionId)
					upsertPhoneCallRecord({
						callId: offer.callId,
						sessionId: offer.sessionId,
						peerAddress: offer.from,
						direction: 'incoming',
						status: 'timed_out',
						createdAt: Number(offer.createdAt) || Date.now(),
						endedAt: Date.now(),
					})
					markVoiceCallTerminal(offer.callId, offer.sessionId)
					setIncomingVoiceOffer(null)
					void endVoiceCall('timed_out', false, {
						callId: offer.callId,
						sessionId: offer.sessionId,
						peerAddress: offer.from,
					})
					return
				}
				if (!privateKey) return
				const localWallet = new ethers.Wallet(privateKey).address
				void (async () => {
					const chats = (profiles?.[0]?.chats || []) as Array<{
						address?: string
						chatData?: { publicArmored?: string; routersArmoreds?: string }
					}>
					const { peerPgp, peerRoute } = await resolvePeerVoiceMaterialAsync(
						chats,
						String(offer.from || ''),
						privateKey,
					)
					await timeoutIncomingVoiceOffer({
						privateKey,
						localCallId: String(CoNET_Data?.beamio?.accountName || localWallet).trim() || localWallet,
						peerEoa: offer.from,
						peerPgp,
						peerRoute,
						allNodes,
					}, offer)
				})()
				upsertPhoneCallRecord({
					callId: offer.callId,
					sessionId: offer.sessionId,
					peerAddress: offer.from,
					direction: 'incoming',
					status: 'timed_out',
					createdAt: Number(offer.createdAt) || Date.now(),
					endedAt: Date.now(),
				})
				setIncomingVoiceOffer(null)
			} else if (detail.action === 'callTimedOut' && (matchesOutgoing || voiceCallState === 'outgoing')) {
				// Our dial rang out: tell the callee (ring timeout), so their phone
				// stops ringing even when the shell's own cancel did not get out.
				void endVoiceCall('timed_out', true, {
					callId: String(detail.callId || '').trim() || voiceCallOfferRef.current?.callId,
					sessionId: String(detail.sessionId || '').trim() || voiceCallOfferRef.current?.sessionId,
				})
			} else if (detail.action === 'callUnreachable' && (matchesOutgoing || voiceCallState === 'outgoing')) {
				// No ringing receipt after five rings: the shell shows "Unreachable" and
				// posts its ready cancel (`dialerCancelPosting` came first). The page
				// sends its own cancel only when no shell took it.
				void endVoiceCall('unreachable', true, {
					callId: String(detail.callId || '').trim() || voiceCallOfferRef.current?.callId,
					sessionId: String(detail.sessionId || '').trim() || voiceCallOfferRef.current?.sessionId,
				})
			} else if (detail.action === 'callBusy' && (matchesOutgoing || voiceCallState === 'outgoing' || voiceCallOfferRef.current)) {
				// The shell's dialer got the callee's busy reject and plays the busy tone itself.
				void endVoiceCall('busy', false, {
					callId: String(detail.callId || '').trim() || voiceCallOfferRef.current?.callId,
					sessionId: String(detail.sessionId || '').trim() || voiceCallOfferRef.current?.sessionId,
				})
			} else if (detail.action === 'callEnded') {
				// V4 has a separate, authenticated terminal event. Legacy callEnded cannot assert peer end.
				if (nativeShell && (nativeOffer?.proto === 4 || voiceCallOfferRef.current?.proto === 4)) return
				const endCallId = String(detail.callId || '').trim()
				const endSessionId = String(detail.sessionId || '').trim()
				if (matchesIncoming || endCallId || endSessionId) {
					forgetIncomingVoiceOffer(endCallId || endSessionId, endSessionId || endCallId)
					setIncomingVoiceOffer(null)
				}
				// Always tear down the full-screen call UI. When the call was live,
				// notifyPeer so the remote dialer gets voice_end_v1 (AES + Chat);
				// native sendHangup may race forgetOffer — PWA backup must still fire.
				// voiceCallState is only 'idle' | 'outgoing' | 'ended' (incoming is offer-driven).
				const wasLive =
					voiceCallLiveRef.current ||
					voiceCallAnswered ||
					voiceCallState === 'outgoing' ||
					Boolean(voiceCallOfferRef.current?.sessionId) ||
					Boolean(nativeOffer?.sessionId)
				void endVoiceCall(undefined, wasLive, {
					callId: endCallId || voiceCallOfferRef.current?.callId || nativeOffer?.callId,
					sessionId: endSessionId || voiceCallOfferRef.current?.sessionId || nativeOffer?.sessionId,
					// The open chat is the peer only for the call this page dialed.
					peerAddress: String(nativeOffer?.from || (matchesOutgoing ? toAddress : '') || '').trim() || undefined,
				})
			}
		}
		window.addEventListener('cashtreesios', onNativeCallAction)
		window.addEventListener('cashtreesandroid', onNativeCallAction)
		return () => {
			window.removeEventListener('cashtreesios', onNativeCallAction)
			window.removeEventListener('cashtreesandroid', onNativeCallAction)
		}
	}, [
		acceptVoiceCall,
		allNodes,
		cancelDialWithoutNativeDialer,
		clearNativeDialerAck,
		stopAndroidIncomingMicPrewarm,
		endVoiceCall,
		incomingVoiceOffer,
		privateKey,
		profiles,
		rejectVoiceCall,
		toAddress,
		upsertPhoneCallRecord,
		voiceCallAnswered,
		voiceCallState,
	])

	// Turn an unanswered offer into an explicit chat record instead of leaving
	// the protocol message as an empty bubble.
	useEffect(() => {
		const incoming = incomingVoiceOffer
		const outgoing = voiceCallState === 'outgoing' ? voiceCallOfferRef.current : null
		const expiresAt = Number(incoming?.expiresAt || outgoing?.expiresAt || 0)
		if (!expiresAt || expiresAt <= Date.now()) return

		const timer = window.setTimeout(() => {
			if (incoming?.callId) {
				const current = (Array.isArray(profiles?.[0]?.phoneCalls) ? profiles[0].phoneCalls : [])
					.find((item: PhoneCallRecord) => sameCallId(item.sessionId, incoming.sessionId))
				if (current?.status === 'ringing') {
					if (!privateKey) return
					const localWallet = new ethers.Wallet(privateKey).address
					void (async () => {
						const chats = (profiles?.[0]?.chats || []) as Array<{
							address?: string
							chatData?: { publicArmored?: string; routersArmoreds?: string }
						}>
						const { peerPgp, peerRoute } = await resolvePeerVoiceMaterialAsync(
							chats,
							String(incoming.from || ''),
							privateKey,
						)
						await timeoutIncomingVoiceOffer({
							privateKey,
							localCallId: String(CoNET_Data?.beamio?.accountName || localWallet).trim() || localWallet,
							peerEoa: incoming.from,
							peerPgp,
							peerRoute,
							allNodes,
						}, incoming as VoiceCallSignal)
					})()
					upsertPhoneCallRecord({
						...current,
						status: 'timed_out',
						endedAt: Date.now(),
					})
					dispatchNativeSystemCallAction('endSystemCall', {
						callId: incoming.callId,
						sessionId: incoming.sessionId,
					})
					setIncomingVoiceOffer(null)
				}
				return
			}

			const callId = outgoing?.callId
			if (!callId) return
			const current = (Array.isArray(profiles?.[0]?.phoneCalls) ? profiles[0].phoneCalls : [])
				.find((item: PhoneCallRecord) => sameCallId(item.sessionId, outgoing?.sessionId))
			// A row can still say "ringing" after the shell took the accept.
			// Our own dial rang out: tell the callee (ring timeout), never end it quietly.
			if (current?.status === 'ringing' && ringTimeoutStillAppliesRef.current(outgoing!)) {
				void endVoiceCall('timed_out', true, { callId, sessionId: outgoing?.sessionId })
			}
		}, Math.max(0, expiresAt - Date.now()))

		return () => window.clearTimeout(timer)
	}, [allNodes, endVoiceCall, incomingVoiceOffer, privateKey, profiles, upsertPhoneCallRecord, voiceCallState])

	useEffect(() => {
		const playback = new VoicePlaybackBuffer()
		voicePlaybackRef.current = playback
		remoteVoiceAudioContextRef.current = playback.context
		remoteVoiceAnalyserRef.current = playback.analyser
		const rxQueue = new VoiceRxSerialQueue()
		voiceRxQueueRef.current = rxQueue
		voiceRxReorderRef.current = new VoiceRxReorderBuffer<() => Promise<void>>((_seq, job) => {
			rxQueue.push(job)
		})
		return () => {
			playback.destroy()
			resetVoiceRx()
			if (voicePlaybackRef.current === playback) voicePlaybackRef.current = null
			remoteVoiceAnalyserRef.current = null
			remoteVoiceAudioContextRef.current = null
		}
	}, [])

	useEffect(() => onVoiceFrame((frame) => {
		const receiveLease = browserCallRef.current
		const receiveOffer = voiceCallOfferRef.current
		const receiveOwnerCurrent = () => {
			if (!receiveOffer || !sameCallId(receiveOffer.callId, voiceCallOfferRef.current?.callId) ||
				!sameCallId(receiveOffer.sessionId, voiceCallOfferRef.current?.sessionId)) return false
			if (receiveOffer.proto === 4 && !isCashTreesNativeWebView()) {
				return !!receiveLease && browserCallRef.current === receiveLease && isBrowserVoiceCallLeaseActive(receiveLease)
			}
			return true
		}
		if (
			!receiveOwnerCurrent() ||
			voiceCallState !== 'outgoing' ||
			frame.type !== 'voice_frame_v1' ||
			typeof frame.payload !== 'string' ||
			!sameCallId(frame.callId, voiceCallOfferRef.current?.callId)
		) {
			if (frame?.type === 'voice_frame_v1') {
				console.warn('[voice-rx] drop', {
					state: voiceCallState,
					call: sameCallId(frame.callId, voiceCallOfferRef.current?.callId),
					session: frame.sessionId,
					peer: voiceCallPeerSessionRef.current,
				})
			}
			return
		}
		const peerSession = voiceCallPeerSessionRef.current
		const offerSession = voiceCallOfferRef.current?.sessionId
		// During Ringing the dialer has no peerSession yet (accept sets it).
		// Callee Decline arrives as a temp-relay frame with callId matched and
		// sessionId either equal to our ring offer or a fresh envelope id —
		// requiring peerSession here dropped every reject and left desktop
		// stuck on Ringing.
		const sessionOk =
			!peerSession ||
			sameCallId(frame.sessionId, peerSession) ||
			(!!offerSession && sameCallId(frame.sessionId, offerSession))
		if (!sessionOk) {
			console.warn('[voice-rx] drop', {
				state: voiceCallState,
				call: true,
				session: frame.sessionId,
				peer: peerSession,
				offer: offerSession,
			})
			return
		}
		console.warn('[voice-rx] take', frame.seq)
		if (noteVoiceLinkRx(voiceLinkRef.current, Date.now())) setVoiceReconnecting(false)
		const notePeerRx = (patch: Record<string, unknown>) => {
			const host = window as Window & { __voicePeerRx?: Record<string, unknown> }
			host.__voicePeerRx = { ...(host.__voicePeerRx || {}), ...patch, at: Date.now() }
		}
		const rxCounters = () => {
			const rx = voiceRxReorderRef.current
			const playback = voicePlaybackRef.current
			return {
				rxLateBeyondWindow: rx?.stats.lateBeyondWindow ?? 0,
				rxDuplicate: rx?.stats.duplicate ?? 0,
				rxSkippedHole: rx?.stats.skippedHoles ?? 0,
				skippedByWindow: rx?.stats.skippedByWindow ?? 0,
				skippedByTimeout: rx?.stats.skippedByTimeout ?? 0,
				rxGen: rx?.generation ?? -1,
				leadSec: playback?.leadSec ?? null,
				underruns: playback?.underruns ?? null,
				clipsInFlight: playback?.clipsInFlightCount ?? null,
				rxDroppedLate: playback?.droppedLate ?? null,
			}
		}
		const reportVoiceRxFail = (error: unknown, seqForNote: unknown) => {
			if (!receiveOwnerCurrent()) return
			const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
			;(window as Window & { __voiceDecodeFail?: string }).__voiceDecodeFail = message
			notePeerRx({ decodeFail: message, seq: seqForNote })
			console.warn('[voice-rx] decode_fail', message)
			setVoiceError('Incoming voice audio could not be decoded.')
		}
		void (async () => {
			try {
				const key = voiceCallKeyRef.current
				if (!(key instanceof Uint8Array) || key.length !== 32) {
					console.warn('[voice-rx] drop_no_key')
					notePeerRx({ drop: 'no_key', seq: frame.seq })
					return
				}
				const rxGenBeforeDecrypt = voiceRxReorderRef.current?.generation
				const pbGenBeforeDecrypt = voicePlaybackRef.current?.generation
				const plain = await decryptVoiceFrame(
					key,
					frame.payload as string,
				)
				if (!receiveOwnerCurrent()) return
				if (rxGenBeforeDecrypt !== undefined && rxGenBeforeDecrypt !== voiceRxReorderRef.current?.generation) return
				if (pbGenBeforeDecrypt !== undefined && pbGenBeforeDecrypt !== voicePlaybackRef.current?.generation) return
				notePeerRx({
					seq: frame.seq,
					decrypt: 'ok',
					plainBytes: plain.byteLength,
					likelyMedia: isLikelyVoiceMediaPlain(plain),
				})
				let control: { type?: string; callId?: string; sessionId?: string; timestamp?: number; createdAt?: number } | null = null
				// Android native uplink is raw PCM (no BPCM). Never JSON.parse those
				// bytes — a rare '{' first byte would discard inbound audio as "control".
				if (!isLikelyVoiceMediaPlain(plain)) {
					try {
						control = JSON.parse(new TextDecoder().decode(plain)) as {
							type?: string
							callId?: string
							sessionId?: string
							timestamp?: number
							createdAt?: number
						}
					} catch {
						// Audio frames are binary; only JSON payloads are control frames.
					}
				}
				if (control && typeof control.type === 'string') voiceRxReorderRef.current?.markNonAudio(Number(frame.seq))
					if (control?.type === 'voice_end_v1') {
					// The V4 Worker sends a dedicated authenticated terminal to the App lifecycle.
					if (voiceCallOfferRef.current?.proto === 4) return
					const endedCallId = String(control.callId || '')
					const liveCallId = voiceCallOfferRef.current?.callId || ''
					if (!endedCallId || !sameCallId(endedCallId, liveCallId) || sameCallId(remoteEndHandledRef.current, liveCallId)) {
						return
					}
					remoteEndHandledRef.current = liveCallId
					void endVoiceCall('ended', false, {
						callId: liveCallId,
						sessionId: voiceCallOfferRef.current?.sessionId,
					})
					return
				}
				if (control?.type === 'voice_media_caps_v1') {
					// Addendum 8390c5e55013: `at` first, legacy `timestamp` only if absent, `audio` key rejected.
					const capsParsed = parseVoiceMediaCapsV1(control as Record<string, unknown>)
					if (!capsParsed.ok) {
						console.info('[voice-video] media caps rejected', capsParsed.reason)
						return
					}
					// Before active: not this call yet (media-control vector before-active). Dropped; the burst repeats.
					if (!voiceCallLiveRef.current || !voiceCallPeerSessionRef.current) {
						console.info('[voice-video] media caps before active dropped')
						return
					}
					const video = capsParsed.video
					peerVideoCodecsRef.current = parseVoiceVideoCodecsV1(control as Record<string, unknown>)
					if (video > 0) {
						const first = peerVideoCapsRef.current === 0
						peerVideoCapsRef.current = video
						console.info('[voice-video] peer media caps', video)
						// Reply once so both sides know even if our first announcement was lost.
						// r5: a V4 browser call's Worker replies to the first valid peer caps itself.
						if (first && capsSenderNow() === 'page') sendMediaCapsRef.current('reply')
					}
					return
				}
				if (control?.type === 'voice_video_pli_v1') {
					// Before active: ignored. Otherwise one key frame on the BV01 uplink (rate limit inside).
					if (!voiceCallLiveRef.current || !voiceCallPeerSessionRef.current) return
					bv01UplinkRef.current?.onPli()
					return
				}
				if (control?.type === 'voice_video_enable_v1') {
					// Send time: `at` first, `timestamp` for an older peer. Neither valid: dropped.
					const peerAt = peerControlTime(control as { at?: unknown; timestamp?: unknown })
					if (peerAt === null) return
					const video = Number((control as { video?: unknown }).video || 0)
					if (video > 0) peerVideoCapsRef.current = video
					// Older than an "off" already applied: the camera is off now.
					if (!applyPeerVideoControl(peerVideoGateRef.current, 'enable', peerAt)) return
					// The peer is about to send video: make sure it knows what we can receive.
					sendMediaCapsRef.current('peer-video-on')
					setPeerVoiceVideoEnabled(true)
					const host = window as Window & { __voicePeerVideo?: Record<string, unknown> }
					host.__voicePeerVideo = {
						...(host.__voicePeerVideo || {}),
						peerEnable: true,
						at: Date.now(),
					}
					return
				}
				if (control?.type === 'voice_video_disable_v1') {
					const peerAt = peerControlTime(control as { at?: unknown; timestamp?: unknown })
					if (peerAt === null) return
					// A repeated "off" older than a later "on": the camera is on again.
					if (!applyPeerVideoControl(peerVideoGateRef.current, 'disable', peerAt)) return
					// Take the picture down at once (last frame included) and show the
					// audio-call background; late frames are dropped by the gate.
					clearSoftRemoteVideo()
					const host = window as Window & { __voicePeerVideo?: Record<string, unknown> }
					host.__voicePeerVideo = {
						...(host.__voicePeerVideo || {}),
						peerEnable: false,
						at: Date.now(),
					}
					return
				}
				// Any other JSON control frame is not audio. Never decode it as PCM:
				// that raised "could not be decoded" for control types this build
				// does not know yet.
				if (control && typeof control.type === 'string') return
				// Media only after Accept. Re-read ref — Accept may have landed mid-await.
				const livePeer = voiceCallPeerSessionRef.current
				if (!livePeer) {
					notePeerRx({ drop: 'no_peer_session', seq: frame.seq })
					return
				}
				// Media is flowing: the ringback must be gone even if the accept was missed.
				callTonesRef.current?.stopRingback()
				const seq = Number(frame.seq)
				if (!Number.isSafeInteger(seq) || seq < 0) return
				// Split-seq video: its own seq range, never mixed into the audio seq
				// bookkeeping below (the worker already dropped duplicates).
				// V4 has an independent sequence space per channel. The Worker has
				// already checked its video replay window; never compare it with PCM.
				if (seq >= VOICE_VIDEO_SEQ_BASE ||
					(voiceCallOfferRef.current?.proto === 4 && (frame as { mediaKind?: string }).mediaKind === 'video')) {
					if (isBv01Plain(plain)) {
						handleBv01Rx(plain)
						return
					}
					const decoded = decodeBjpgFrame(plain)
					const stats = softVideoStatsRef.current
					if (!decoded) {
						notePeerRx({ rxFail: 'video_decode', seq })
						return
					}
					stats.rxIn += 1
					stats.rxBytes += plain.length
					showRemoteVideoFrame(decoded)
					softVideoStatsRef.current = flushSoftVideoStats(stats, peerVideoCapsRef.current)
					return
				}
				// Bounded reorder window: frames are released in seq order to the PCM
				// player through a serial queue; duplicates and frames behind the window
				// are counted, never enqueued.
				const rx = voiceRxReorderRef.current
				if (!rx) return
				const gen = rx.generation
				const deliver = async (): Promise<void> => {
					if (!receiveOwnerCurrent() || gen !== voiceRxReorderRef.current?.generation) return
					try {
						const frameMediaKind = String(
							(frame as { mediaKind?: string }).mediaKind || '',
						).toLowerCase()
						// BJPG / voice video — before PCM. Independent of __voicePeerRx audio gate.
						if (hasBjpgMagic(plain) || frameMediaKind === 'video') {
							const decoded = decodeBjpgFrame(plain)
							const host = window as Window & { __voicePeerVideo?: Record<string, unknown> }
							if (!decoded) {
								host.__voicePeerVideo = {
									...(host.__voicePeerVideo || {}),
									rxFail: 'bjpg_decode',
									seq,
									plainBytes: plain.length,
									at: Date.now(),
								}
								return
							}
							softVideoStatsRef.current.rxIn += 1
							softVideoStatsRef.current.rxBytes += plain.length
							showRemoteVideoFrame(decoded)
							softVideoStatsRef.current = flushSoftVideoStats(softVideoStatsRef.current, peerVideoCapsRef.current)
							host.__voicePeerVideo = {
								...(host.__voicePeerVideo || {}),
								rxOk: true,
								seq,
								frameId: decoded.frameId,
								w: decoded.width,
								h: decoded.height,
								jpegBytes: decoded.jpeg.length,
								source: 'wire_bjpg',
								at: Date.now(),
							}
							return
						}
						const level = voiceLevelFromPcmBytes(plain)
						if (level !== null) {
							setRemoteVoiceLevelSamples(previous => [...previous.slice(-119), level])
						}
						notePeerRx({
							...rxCounters(),
							seq,
							decode: level === null ? 'level_null' : 'ok',
							level,
							peerSession: livePeer,
							inbound: 'peer',
							plainBytes: plain.length,
							rxDroppedLate: voicePlaybackRef.current?.droppedLate,
						})
						const playback = voicePlaybackRef.current
						// Soft resume before push — Dial armed the graph; Accept must not remount.
						void playback?.resume()
						playback?.pushPlain(plain, pbGenBeforeDecrypt)
						const playFail = (window as Window & { __voicePlayFail?: Record<string, unknown> }).__voicePlayFail
						notePeerRx({
							...rxCounters(),
							seq,
							play: playFail && Number(playFail.at || 0) > Date.now() - 2000 ? 'fail' : 'queued',
							level,
							playFail: playFail || null,
							rxDroppedLate: voicePlaybackRef.current?.droppedLate,
						})
						setVoiceError(null)
					} catch (error) {
						reportVoiceRxFail(error, seq)
					}
				}
				const verdict = rx.accept(seq, deliver)
				if (verdict === 'duplicate' || verdict === 'late' || verdict === 'invalid') notePeerRx(rxCounters())
			} catch (error) {
				reportVoiceRxFail(error, frame.seq)
			}
		})()
	}), [clearSoftRemoteVideo, endVoiceCall, showRemoteVideoFrame, voiceCallState])

	const openMultisigFromChat = useCallback(
		(messageText: string, isMeMessage: boolean, taskId: string, aaAccount?: string) => {
			const fromEoa = isMeMessage ? walletEoa : toAddress
			if (walletEoa && fromEoa) {
				try {
					ingestAaMultisigFromChat({ displayText: messageText, fromEoa, walletEoa })
				} catch {
					/* multisig ingest must not break chat navigation */
				}
			}
			// Expired / completed tasks only appear under History — never hardcode Pending.
			let tab: 'pending' | 'history' = 'pending'
			let resolvedAa = (aaAccount ?? '').trim()
			if (walletEoa && taskId) {
				const stored = getAaMultisigTaskAny(walletEoa, taskId)
				if (stored) {
					tab = multisigTaskDeepLinkTab(stored)
					if (!resolvedAa && stored.aaAccount) resolvedAa = stored.aaAccount
				}
			}
			const params = new URLSearchParams({ tab, taskId })
			if (resolvedAa) params.set('aaAccount', resolvedAa)
			navigate(`/wallet/aa-multisig?${params.toString()}`)
		},
		[navigate, walletEoa, toAddress]
	)
	const pressTimerRef = useRef<number | null>(null)
	const messagesRef = useRef<ChatMessage[]>(chatData.messages || [])
	const liveFileMessagesRef = useRef(new Map<string, ChatMessage>())
	const skipNextReflashdataRef = useRef(false)
	/** bumped by a deferred re-read (chatWriteLock.ts) so the re-read effect runs again once the writers are done. */
	const [reflashTick, setReflashTick] = useState(0)
	const [showContactProfile, setShowContactProfile] = useState(false)
	const [plusOpen, setPlusOpen] = useState(false)
	const plusBtnRef = useRef<HTMLButtonElement | null>(null)
	const [reactionUI, setReactionUI] = useState<{
		open: boolean
		messageId?: string
		x: number
		y: number
		placement: "top"
		/** 被长按气泡的视口矩形，用于在气泡下方定位 iOS 风格上下文菜单 */
		rect?: { top: number; left: number; width: number; height: number; bottom: number }
		isMe?: boolean
		text?: string
		hasCard?: boolean
		createdAt?: number
	}>(() => ({ open: false, x: 0, y: 0, placement: "top" }))
	/** 引用回复草稿：用户点 Reply 后在输入框上方显示，发送时随 quote 一起发出 */
	const [replyTo, setReplyTo] = useState<{ id: string; text: string; from: "me" | "them" } | null>(null)
	/** 长按底部消息时，为让菜单完整显示而临时增加的底部占位高度（无法继续滚动时上提） */
	const [menuBottomSpacer, setMenuBottomSpacer] = useState(0)
	/** 接收方点击 Pay 后，在卡片内显示确认（该条消息的 sendId 或 id） */
	const [payConfirmForSendId, setPayConfirmForSendId] = useState<string | null>(null)
	/** 正在执行 Payment Request 转账的 sendId（显示 loading） */
	const [payTransferLoading, setPayTransferLoading] = useState<string | null>(null)
	const [payTransferError, setPayTransferError] = useState<string | null>(null)
	/** 正在发送 Decline 的 sendId（防止重复点击） */
	const [declineLoadingForSendId, setDeclineLoadingForSendId] = useState<string | null>(null)

	/** 仅展示“正文”消息（含文字或 paymentCard）；带 reply 的 reaction 消息不单独成行，用于在目标消息上显示 icon */
	const displayableMessages = useMemo(() => {
		const allPhoneCalls: PhoneCallRecord[] = Array.isArray(profiles?.[0]?.phoneCalls) ? profiles[0].phoneCalls : []
		const peerLower = String(chatData.address || '').toLowerCase()
		const currentChatCalls = allPhoneCalls.filter((record: PhoneCallRecord) =>
			!peerLower || String(record.peerAddress || '').toLowerCase() === peerLower || !record.peerAddress)
		// Match by callId/sessionId across all rows — peer filter alone can miss a
		// declined write whose peerAddress was blank during the quiet-disconnect race.
		const findLiveCall = (sessionId?: string, callId?: string): PhoneCallRecord | undefined => {
			const byId = findPhoneCallByIds(allPhoneCalls, { callId, sessionId })
			if (!byId) return undefined
			if (!peerLower) return byId
			const byPeer = String(byId.peerAddress || '').toLowerCase()
			if (!byPeer || byPeer === peerLower) return byId
			return findPhoneCallByIds(currentChatCalls, { callId, sessionId }) || byId
		}
		const callDedupeKey = (record: PhoneCallRecord | undefined): string => {
			const sid = String(record?.sessionId || '').trim()
			if (sid) return `s:${sid}`
			const cid = String(record?.callId || '').trim()
			return cid ? `c:${cid}` : ''
		}
		const seenCallKeys = new Set<string>()
		const mergedMessages: ChatMessage[] = []

		for (const message of messages || []) {
			const callRecord = message.callRecord
			const sessionId = String(callRecord?.sessionId || '').trim()
			const callId = String(callRecord?.callId || '').trim()
			if (!sessionId && !callId) {
				mergedMessages.push(message)
				continue
			}

			// Prefer the live phoneCalls row (may already be declined) over a stale
			// ringing mirror still sitting on the history message.
			const currentRecord = findLiveCall(sessionId, callId)
			const bestRecord = mergePhoneCallRecord(callRecord, currentRecord) || currentRecord || callRecord
			const key = callDedupeKey(bestRecord) || callDedupeKey(callRecord)
			if (!key) {
				mergedMessages.push(message)
				continue
			}
			if (seenCallKeys.has(key)) {
				const existingIndex = mergedMessages.findIndex(item => callDedupeKey(item.callRecord) === key)
				if (existingIndex >= 0) {
					const kept = mergePhoneCallRecord(mergedMessages[existingIndex].callRecord, bestRecord) || bestRecord
					if (kept) {
						mergedMessages[existingIndex] = {
							...mergedMessages[existingIndex],
							from: kept.direction === 'outgoing' ? 'me' : 'them',
							callRecord: kept,
						}
					}
				}
				continue
			}
			seenCallKeys.add(key)
			if (!bestRecord) {
				mergedMessages.push(message)
				continue
			}
			const bubbleId = sessionId || callId
			mergedMessages.push({
				...message,
				id: `phone_${bubbleId}`,
				sendId: `phone:${bubbleId}`,
				from: bestRecord.direction === 'outgoing' ? 'me' : 'them',
				callRecord: bestRecord,
			})
		}

		for (const record of currentChatCalls) {
			const key = callDedupeKey(record)
			if (!key) continue
			// Prefer terminal status when ringing+declined duplicates share a key.
			const bestSynthetic = findPhoneCallByIds(currentChatCalls, {
				callId: record.callId,
				sessionId: record.sessionId,
			}) || record
			if (seenCallKeys.has(key)) {
				const existingIndex = mergedMessages.findIndex(item => callDedupeKey(item.callRecord) === key)
				if (existingIndex >= 0) {
					const kept = mergePhoneCallRecord(mergedMessages[existingIndex].callRecord, bestSynthetic) || bestSynthetic
					if (kept) {
						mergedMessages[existingIndex] = {
							...mergedMessages[existingIndex],
							from: kept.direction === 'outgoing' ? 'me' : 'them',
							callRecord: kept,
						}
					}
				}
				continue
			}
			seenCallKeys.add(key)
			const bubbleId = bestSynthetic.sessionId || bestSynthetic.callId
			mergedMessages.push({
				id: `phone_${bubbleId}`,
				sendId: `phone:${bubbleId}`,
				from: bestSynthetic.direction === 'outgoing' ? 'me' : 'them',
				text: '',
				createdAt: bestSynthetic.createdAt,
				callRecord: bestSynthetic,
			} satisfies ChatMessage)
		}

		return mergedMessages.filter(m => {
			if (m.text) {
				if (isVoiceCallProtocolMessage(m.text)) return false
			}
			return !m.reply || !!m.text || !!m.paymentCard || !!m.voiceMessage || !!m.fileMessage || !!m.callRecord
		})
	}, [chatData.address, messages, profiles])

	/**
	 * Render window (D7): only the newest `historyWindowCount` messages are grouped
	 * and rendered. Scrolling near the top adds one older page and keeps the visible content in place.
	 */
	const [historyWindowCount, setHistoryWindowCount] = useState(CHAT_WINDOW_INITIAL)
	const historyAnchorRef = useRef<{ scrollTop: number; scrollHeight: number } | null>(null)
	const renderedMessages = useMemo(() => windowTail(displayableMessages, historyWindowCount), [displayableMessages, historyWindowCount])
	const sections = useMemo(() => {
		return groupChatMessages(renderedMessages, new Date())
	}, [renderedMessages])
	useEffect(() => {
		setHistoryWindowCount(CHAT_WINDOW_INITIAL)
		historyAnchorRef.current = null
	}, [chatData.address])
	const expandHistoryWindowIfNeeded = useCallback(() => {
		const sc = scrollRef.current
		if (!sc) return
		const total = displayableMessages.length
		const hidden = hiddenCount(total, historyWindowCount)
		if (!shouldExpandWindow({ scrollTop: sc.scrollTop, scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight, hidden })) return
		historyAnchorRef.current = { scrollTop: sc.scrollTop, scrollHeight: sc.scrollHeight }
		setHistoryWindowCount(count => nextWindowCount(count, total))
	}, [displayableMessages.length, historyWindowCount])
	// Keep the content the user is reading in place after older rows were added above it.
	useLayoutEffect(() => {
		const sc = scrollRef.current
		const anchor = historyAnchorRef.current
		if (!sc || !anchor) return
		historyAnchorRef.current = null
		sc.scrollTop = anchoredScrollTop(anchor, sc.scrollHeight)
	}, [historyWindowCount])
	// Short content never scrolls, so no scroll event would load older rows: fill the window here.
	useEffect(() => {
		expandHistoryWindowIfNeeded()
	}, [displayableMessages.length, historyWindowCount, expandHistoryWindowIfNeeded])

	/** messageId（或时间戳字符串）-> 该条消息收到的 reaction 列表。paymentRequestCancel / paymentRequestPaid 不计入 reaction。 */
	const reactionsByMessageId = useMemo(() => {
		const map = new Map<string, { reactionKey: string; from: 'me' | 'them' }[]>()
		for (const m of messages || []) {
			if (!m.reply) continue
			if (m.reply.replyType === 'paymentRequestCancel' || m.reply.replyType === 'paymentRequestPaid') continue
			if (!m.reply.reactionKey) continue
			const list = map.get(m.reply.messageId) || []
			list.push({ reactionKey: m.reply.reactionKey, from: m.from })
			map.set(m.reply.messageId, list)
		}
		return map
	}, [messages])

	/** 已被取消的 Payment Request：sendId -> 取消消息的 createdAt（用于显示取消时间） */
	const cancelledPaymentRequestMap = useMemo(() => {
		const map = new Map<string, number>()
		for (const m of messages || []) {
			if (m.reply?.replyType === 'paymentRequestCancel' && m.reply.messageId != null && m.createdAt != null) {
				// 若同一条 request 被多次 cancel，保留第一次的 timestamp
				if (!map.has(m.reply.messageId)) map.set(m.reply.messageId, m.createdAt)
			}
		}
		return map
	}, [messages])
	const cancelledPaymentRequestSendIds = useMemo(() => new Set(cancelledPaymentRequestMap.keys()), [cancelledPaymentRequestMap])

	/** 已支付的 Payment Request：sendId -> { hash, createdAt }（用于卡片显示绿色 check + hash） */
	const paidPaymentRequestMap = useMemo(() => {
		const map = new Map<string, { hash: string; createdAt: number }>()
		for (const m of messages || []) {
			if (m.reply?.replyType === 'paymentRequestPaid' && m.reply.messageId != null && m.reply.paymentHash && m.createdAt != null) {
				if (!map.has(m.reply.messageId)) map.set(m.reply.messageId, { hash: m.reply.paymentHash, createdAt: m.createdAt })
			}
		}
		return map
	}, [messages])

	/** 1 USDC = ? in given currency (for converting fiat amount to USDC at Pay click) */
	function fxRateUSDCToCurrency(currency: ICurrency): number {
		const usdcToUSD = Number((currencyData as Record<string, number>)?.USDC ?? 1)
		if (currency === 'USD') return usdcToUSD
		const usdToCurrency = Number((currencyData as Record<string, number>)?.[currency] ?? 1)
		return usdcToUSD * usdToCurrency
	}

	/** 取某条消息对应的 reaction 列表：优先 sendId（reply 必须指向 sendId），再 id/createdAt/时间戳容差（兼容旧数据） */
	const getReactionsForMessage = useCallback(
		(m: ChatMessage) => {
			if (m.sendId) {
				const bySendId = reactionsByMessageId.get(m.sendId)
				if (bySendId?.length) return bySendId
			}
			const byId = reactionsByMessageId.get(m.id ?? '')
			if (byId?.length) return byId
			const byCreated = reactionsByMessageId.get(String(m.createdAt ?? ''))
			if (byCreated?.length) return byCreated
			const ts = Number(m.createdAt)
			if (!Number.isFinite(ts)) return undefined
			const tolerance = 15000
			for (const [key, list] of reactionsByMessageId) {
				const keyNum = Number(key)
				if (Number.isFinite(keyNum) && Math.abs(keyNum - ts) <= tolerance) return list
			}
			return undefined
		},
		[reactionsByMessageId]
	)


	// Bump after mutating chatData.chatData so hasRoute / presence re-read props
	// (open-thread chatData is a frozen reference from index.tsx, not live-bound to profiles).
	const [routeHydrateGen, setRouteHydrateGen] = useState(0)
	void routeHydrateGen
	const hasRoute = !!(chatData.chatData?.routersArmoreds?.trim())
	const peerTag = lookupByAddress(chatData.address)
	// null = unknown (the last presence read failed): not offline, and it never locks the call button
	const [peerOnline, setPeerOnline] = useState<boolean | null>(initialPresenceValue(peerTag?.online, chatData.chatData?.online))
	const [peerNativeWakeable, setPeerNativeWakeable] = useState<boolean | null>(initialPresenceValue(peerTag?.nativeWakeable, chatData.chatData?.nativeWakeable))
	const [peerOnlineConfirmed, setPeerOnlineConfirmed] = useState(false)
	const [peerNativeWakeableConfirmed, setPeerNativeWakeableConfirmed] = useState(false)
	const activePresenceOwner = resolvePresenceOwnerAccount(profiles, (privateKey || '').trim(), isShellContext())
	const livePresenceOwnerRef = useRef(activePresenceOwner)
	livePresenceOwnerRef.current = activePresenceOwner
	const activePresencePeerRef = useRef((chatData.address || '').trim().toLowerCase())
	activePresencePeerRef.current = (chatData.address || '').trim().toLowerCase()
	const presenceProfilesRef = useRef(profiles)
	presenceProfilesRef.current = profiles
	const presenceInstanceSeqRef = useRef(0)

	useEffect(() => {
		if (typeof peerTag?.online === 'boolean') {
			setPeerOnline(current => (current === peerTag.online ? current : !!peerTag.online))
		}
		if (typeof peerTag?.nativeWakeable === 'boolean') {
			setPeerNativeWakeable(current => (current === peerTag.nativeWakeable ? current : !!peerTag.nativeWakeable))
		}
	}, [peerTag?.online, peerTag?.nativeWakeable, peerTag?.onlineAt, peerTag?.nativeWakeAt])

	// Parse the wallet and the peer's two keys once the chat is open, so a dial
	// does not pay for them after the native call screen covers the page.
	useEffect(() => {
		const peerPgp = chatData.chatData?.publicArmored
		const peerRoute = chatData.chatData?.routersArmoreds
		const timer = window.setTimeout(() => prewarmDialKeys(privateKey, [peerPgp, peerRoute]), 300)
		return () => window.clearTimeout(timer)
	}, [privateKey, chatData.chatData?.publicArmored, chatData.chatData?.routersArmoreds])

	// the peer's key and mailbox route are re-read from AddressPGP (public data, no page key) on open, on a fixed period while
	// the chat is open, and after a failed send. A failed re-read is shown as an error; the old values are not kept silently.
	const chatDataRef = useRef(chatData)
	chatDataRef.current = chatData
	/** the code of the last send that was not made, so the failed bubble can show it (undefined after a delivered send). */
	const lastSendCodeRef = useRef<string | undefined>(undefined)
	// sends whose POST may have reached a node with no clear answer, keyed by their own send context (one attempt never reads another attempt's outcome)
	const unknownSendAttempts = useRef(new WeakSet<SendArmorContext>())
	/** the fingerprint read with the last held send (shown for the comparison; undefined when sent). */
	const lastSendHeldRef = useRef<HeldKey | undefined>(undefined)
	/** The stored verified fingerprint of this contact: the held bubbles follow it (BCHAT 43). Re-read when the route or trust is written. */
	const [storedVerifiedFp, setStoredVerifiedFp] = useState<string | null>(null)
	useEffect(() => {
		let cancelled = false
		void storedVerifiedFingerprintOf((chatData.address || '').trim()).then((fp) => { if (!cancelled) setStoredVerifiedFp(fp) }).catch(() => undefined)
		return () => { cancelled = true }
	}, [chatData.address, routeHydrateGen])
	// a first pin written by a non-text path (a call or payment started from this page, a gift, a receipt) is applied to this page's own chatData copy too
	useEffect(() => {
		const onPinned = (e: Event) => {
			const d = (e as CustomEvent<FirstPinAppliedDetail>).detail
			if (!d || !d.address || !d.pinned) return
			const current = chatDataRef.current
			const next = pinnedChatDataForOpenChat(current, d.address, d.pinned)
			if (!next) return
			current.chatData = next as chatData['chatData']
			setRouteHydrateGen(g => g + 1)
		}
		window.addEventListener(FIRST_PIN_APPLIED_EVENT, onPinned)
		return () => window.removeEventListener(FIRST_PIN_APPLIED_EVENT, onPinned)
	}, [])
	/** The bubble of a held message: the stored trust decides between "Not verified yet" and the send-again state (BCHAT 43). */
	const heldBubbleOf = (m: { sendFingerprint?: string | null }): HeldBubble => heldBubble({ sendFingerprint: m.sendFingerprint, storedVerified: storedVerifiedFp, storedKeyFingerprint })
	/**held sends (route_unconfirmed) by message id: the text, the number of retries so far, and the timer of the next retry. */
	const heldSendsRef = useRef(new Map<string, { text: string; attempt: number; timer?: number; pinned?: HeldKey }>())
	useEffect(() => () => {
		heldSendsRef.current.forEach((h) => { if (h.timer !== undefined) window.clearTimeout(h.timer) })
	}, [])

	useEffect(() => {
		let cancelled = false
		const run = async () => {
			const r = await refreshPeerRoute()
			if (cancelled) return
			// a failed periodic refresh is silent (project decision 2026-12-02): it is retried on the next period and clears itself when a refresh succeeds; the code only goes to the console
			if (!r.ok) console.warn(`[chat] periodic route refresh not read: ${r.code}`)
			else if (r.fingerprintChanged) setChatError(chatHeldBannerText("fingerprint_changed"))
		}
		void run()
		const timer = window.setInterval(() => { void run() }, RECIPIENT_REFRESH_PERIOD_MS)
		return () => {
			cancelled = true
			window.clearInterval(timer)
		}
	}, [chatData.address])

	/** the one-time verification prompt for this contact, shown on the first open of an existing contact that has no verified key. */
	const [verifyPrompt, setVerifyPrompt] = useState<HeldKey | null>(null)
	useEffect(() => {
		let cancelled = false
		const current = chatDataRef.current
		if (!oneTimeVerifyPromptDue(current)) {
			setVerifyPrompt(null)
			return
		}
		void (async () => {
			const trust = await resolveTrustedRoute(current, lookupRecipientRecord)
			if (cancelled) return
			// Only a first fetch with a key shows the prompt; a failed read or a missing record does not (no prompt on a guess).
			setVerifyPrompt(!trust.ok && trust.code === 'first_fetch_pending' && trust.held ? trust.held : null)
		})()
		return () => {
			cancelled = true
		}
	}, [chatData.address])

	/**
	 * "Verified, continue": the key on screen is written as verified (with its fingerprint), the prompt is not shown again for this contact,
	 * and the held messages of this chat are sent again. Each is read again: it goes out only on the verified key.
	 */
	async function confirmVerifyPrompt() {
		const held = verifyPrompt
		setVerifyPrompt(null)
		if (!held) return
		const current = chatDataRef.current
		const saved = await applyPeerRoute(current, held, true)
		patchStoredChatRow(current.address, { verifyPromptSeen: true })
		// The held messages go out only when the trust is stored: the send gate then reads the stored value.
		if (saved) await resendHeldAfterTrust()
	}

	/** The held text messages of this chat are sent again after the user's verification (a key read now that is not the verified one holds again). */
	async function resendHeldAfterTrust(): Promise<void> {
		const ids = (messagesRef.current || []).filter(m => m.status === 'first_fetch_pending' && m.id).map(m => m.id as string)
		for (const id of ids) await retryHeldSend(id, 'fresh')
	}

	/** "Later": the prompt is not shown again for this contact (persisted per contact). */
	function dismissVerifyPrompt() {
		setVerifyPrompt(null)
		patchStoredChatRow(chatDataRef.current.address, { verifyPromptSeen: true })
	}

	/** Writes a field of this contact's stored record (the profile state and the stored copy), as applyPeerRoute does. */
	function patchStoredChatRow(address: string, patch: { verifyPromptSeen?: boolean }) {
		const addrLower = (address || '').trim().toLowerCase()
		const apply = (chats: chatData[]): { next: chatData[]; changed: boolean } => {
			let changed = false
			const next = chats.map(row => {
				if (String(row?.address || '').toLowerCase() !== addrLower) return row
				if (row.verifyPromptSeen === patch.verifyPromptSeen) return row
				changed = true
				return { ...row, ...patch }
			})
			return { next, changed }
		}
		setProfiles(prev => {
			if (!prev?.length) return prev
			const cur = prev[0]
			const { next, changed } = apply(Array.isArray(cur?.chats) ? cur.chats : [])
			if (!changed) return prev
			const nextProfiles = [...prev]
			nextProfiles[0] = { ...cur, chats: next }
			return nextProfiles
		})
		const stored = CoNET_Data
		if (stored?.profiles?.length) {
			const cur = stored.profiles[0]
			const { next, changed } = apply(Array.isArray(cur?.chats) ? cur.chats : [])
			if (changed) {
				const nextProfiles = [...stored.profiles]
				nextProfiles[0] = { ...cur, chats: next }
				stored.profiles = nextProfiles
				setCoNET_Data(stored)
				void storeSystemData()
			}
		}
		const current = chatDataRef.current
		if (current && (current.address || '').trim().toLowerCase() === addrLower) current.verifyPromptSeen = patch.verifyPromptSeen
	}

	/** Re-reads the peer's key and route; a change is written to the chat copy, the profile state and the stored record. */
	async function refreshPeerRoute(): Promise<{ ok: true; fingerprintChanged: boolean } | { ok: false; code: 'recipient_no_record' | 'network_error' | 'recipient_key_unavailable' | 'recipient_key_invalid' }> {
		const current = chatDataRef.current
		const r = await refreshRecipient(current, lookupRecipientRecord)
		// the trust rule also decides whether the contact's route stays offered to the native receipt path (the observer sees this decision)
		decideTrustedRoute(current, r)
		if (!r.ok) return { ok: false, code: r.code }
		// A changed fingerprint is not written here: the held send asks the user to accept the new key.
		if (r.fingerprintChanged) return { ok: true, fingerprintChanged: true }
		if (r.changed || !readStoredKeyFingerprint(current.chatData?.keyFingerprint)) applyPeerRoute(current, r)
		return { ok: true, fingerprintChanged: false }
	}

	/** Writes a refreshed key and route to the chat copy, the profile state and the stored record. */
	function applyPeerRoute(current: chatData, r: { publicArmored: string; routersArmoreds: string; routePgpKeyID?: string; fingerprint?: string }, trusted = false): Promise<boolean> {
		const addr = (current.address || '').trim()
		// A new object, never a change in place: the stored row may hold the same chatData object as the copy (BCHAT 36). The comparison below
		// is made against the object before the write, so a trust write is persisted.
		const before = current.chatData
		const next = nextPeerChatData(before, r, trusted)
		const moved = routeFieldsDiffer(before, next)
		current.chatData = next as chatData['chatData']
		setRouteHydrateGen(g => g + 1)
		setProfiles(prev => {
			if (!prev?.length) return prev
			const cur = prev[0]
			const { rows, changed } = applyPeerRouteToRows(Array.isArray(cur?.chats) ? cur.chats : [], addr, next, moved || trusted)
			if (!changed) return prev
			const nextProfiles = [...prev]
			nextProfiles[0] = { ...cur, chats: rows }
			return nextProfiles
		})
		let persisted: Promise<boolean> = Promise.resolve(true)
		const stored = CoNET_Data
		if (stored?.profiles?.length) {
			const cur = stored.profiles[0]
			const curRows = Array.isArray(cur?.chats) ? cur.chats : []
			let { rows, changed } = applyPeerRouteToRows(curRows, addr, next, moved || trusted)
			if (!changed && trusted && addr) {
				// The stored record has no row for this contact (the page shows the chat from memory only). A trust write must land, so the row is created
				// in this account's own first profile (never another account's) with the trusted route; it is saved below, and the result is the real one.
				const created = { ...(current as object), address: addr, chatData: next } as unknown as (typeof curRows)[number]
				rows = [...curRows, created]
				changed = true
			}
			if (changed) {
				const nextProfiles = [...stored.profiles]
				nextProfiles[0] = { ...cur, chats: rows }
				stored.profiles = nextProfiles
				setCoNET_Data(stored)
				// A trust write waits for the write to land: a failed save is reported, never silent (BCHAT 38, R86 item 2).
				if (trusted) persisted = storeSystemDataAndWait()
				else void storeSystemData()
			}
		} else if (trusted) {
			// no stored profile at all: nothing can be written, and that is never reported as saved
			persisted = Promise.resolve(false)
		}
		if (trusted) {
			void persisted.then(async (saved) => {
				if (!saved) setChatError('The verified key could not be saved on this device. Verify again.')
				// the user verified this contact: its route is offered to the native receipt path now (the trust rule is checked again with a fresh read)
				else void offerContactRoute(addr, { force: true })
			})
		}
		return persisted
	}

	/** the send to the chat's recipient. The key comes from the chat copy or AddressPGP; a failed send re-reads the key and route once. */
	/**
	 * The verified fingerprint of this contact in the STORED row (null when none, or when the row cannot be read). The send gate uses only this
	 * value (BCHAT 40, R87): a value that exists only in the page's memory copy is not trust.
	 */
	async function storedVerifiedFingerprintOf(addr: string): Promise<string | null> {
		const profiles = await readStoredProfilesForVerify()
		const first = Array.isArray(profiles) ? (profiles[0] as { chats?: Array<{ address?: string; chatData?: { verifiedFingerprint?: string } }> } | undefined) : undefined
		const row = (first?.chats ?? []).find(c => String(c?.address || '').toLowerCase() === addr.toLowerCase())
		return row?.chatData?.verifiedFingerprint || null
	}

	/** The send gate's copy of the contact, with the stored trust. */
	async function trustGateCopy(current: chatData): Promise<chatData> {
		const addr = (current.address || '').trim()
		const stored = await storedVerifiedFingerprintOf(addr).catch(() => null)
		const gate = gateChatFromStore(current, stored)
		return gate
	}

	const allNodesRef = useRef(allNodes)
	allNodesRef.current = allNodes
	/**
	 * Waits for the entry nodes of a shell whose chat start has not finished (identityPublic was not ready when it ran); asks for one start,
	 * single flight, and gives up after maxMs. True when the nodes are there. Outside a shell it does not wait.
	 */
	async function waitNodesForAction(maxMs: number): Promise<boolean> {
		if (allNodesRef.current?.length) return true
		if (!isShellContext()) return false
		const t0 = Date.now()
		while (Date.now() - t0 < maxMs) {
			askShellChatStartForSend()
			await new Promise<void>(r => window.setTimeout(r, 500))
			if (allNodesRef.current?.length) return true
		}
		return false
	}
	async function sendChatToRecipient(text: string, opts?: { viaCachedRoute?: boolean; pinned?: HeldKey; armor?: SendArmorContext; onReceipt?: (r: SendReceipt) => void; onNotDelivered?: (code: string) => void }): Promise<boolean> {
		const current = chatDataRef.current
		// a queued text message carries its stored armor context (the retry posts the first armor) and hears the entry's receipt
		const send = (pgp: string, body: string, pk: string, nodes: typeof allNodes) => {
			return sendMessage(pgp, body, pk, nodes ?? [], { armor: opts?.armor, onReceipt: opts?.onReceipt, onOutcome: () => { if (opts?.armor) unknownSendAttempts.current.add(opts.armor) } })
		}
		//every send fetches the recipient's key and route first; a network error holds the send.: a key the user has not verified is held
		// (first_fetch_pending), or another key is held (fingerprint_changed). The user's verification or acceptance sends the key on screen (pinned,
		// no fetch).
		const result = opts?.pinned
			? await sendWithPinnedRoute(text, privateKey, allNodesRef.current ?? [], {
				pinned: opts.pinned,
				send,
				onAccepted: (pinned) => applyPeerRoute(current, pinned, true),
			})
			: opts?.viaCachedRoute
				? await sendViaCachedRoute(await trustGateCopy(current), text, privateKey, allNodesRef.current ?? [], { send })
				: await sendWithFreshRoute(await trustGateCopy(current), text, privateKey, allNodesRef.current ?? [], {
					fetchKeys: lookupRecipientRecord,
					send,
					onRefreshed: (r) => applyPeerRoute(current, r),
					// the product rule: a first contact trusted from the chain (chainPgpTrust.ts) is sent with no notice; its fingerprint becomes the first pinned value
					// a pin that does not persist already shows applyPeerRoute's notice
					onFirstPinned: (r) => { void applyPeerRoute(current, r, true).then(() => undefined, () => undefined) },
				})
		lastSendHeldRef.current = result.ok ? undefined : result.held
		if (result.ok) {
			lastSendCodeRef.current = undefined
			return true
		}
		lastSendCodeRef.current = result.code
		console.warn(`[chat] send not delivered: ${result.code}`)
		// the caller owns the notice: a message bubble shows it under the message; a caller with no bubble passes its own handler
		if (result.code !== 'send_failed') (opts?.onNotDelivered ? opts.onNotDelivered(result.code) : setChatError(chatHeldBannerText(result.code)))
		return false
	}

	/** /.5a: a held send is tried again after 30 s, 2 min and 10 min; after that only the user's choice moves it. */
	function scheduleHeldSend(tempId: string) {
		const held = heldSendsRef.current.get(tempId)
		if (!held) return
		// a message in the send queue is retried by the queue (back-off, online, visible, reopen), through the same claim; this ladder does not run a second, unclaimed retry for it
		const queuedSendId = (messagesRef.current || []).find(x => x.id === tempId)?.sendId
		if (queuedSendId && sendQueueRef.current?.has(queuedSendId)) return
		const delay = RECIPIENT_ROUTE_RETRY_DELAYS_MS[held.attempt]
		if (delay === undefined) return
		held.timer = window.setTimeout(() => { void retryHeldSend(tempId, 'fresh') }, delay)
	}

	/**
	 * a send that is not text (file, voice, reaction, payment receipt or cancel). A held send keeps its message with the held status
	 * and the retry buttons, not a banner only: the wire text and the key that was read are kept for the retry, and a route_unconfirmed hold is
	 * retried on the 30 s, 2 min, 10 min ladder. Returns the status the message takes.
	 */
	function settleSendStatus(tempId: string, wire: string, ok: boolean): ChatMessage['status'] {
		if (ok) {
			heldSendsRef.current.delete(tempId)
			return 'sent'
		}
		const code = lastSendCodeRef.current
		if (isHeldRouteCode(code)) {
			const prev = heldSendsRef.current.get(tempId)
			if (prev?.timer !== undefined) window.clearTimeout(prev.timer)
			heldSendsRef.current.set(tempId, { text: wire, attempt: 0, pinned: lastSendHeldRef.current })
			if (code === 'route_unconfirmed') scheduleHeldSend(tempId)
		}
		return statusOfUnsentCode(code)
	}

	/**
	 * The held wire of a text message that has no held record in memory (after a reload or a new page). The payload is the one a text send built:
	 * the stored message carries the same fields. Other kinds of message are not rebuilt.
	 */
	function heldRecordFromMessage(tempId: string): { text: string; attempt: number } | null {
		const m = (messagesRef.current || []).find(x => x.id === tempId)
		const text = m ? heldWireFromMessage(m) : null
		return text === null ? null : { text, attempt: 0 }
	}

	/**
	 * Sends a held message again. `verify` and `accept` send the key the user saw on screen (no new fetch); `fresh` reads the route again;
	 * `cached` sends on the chat copy and marks it as an unconfirmed route (send anyway).
	 */
	async function retryHeldSend(tempId: string, mode: 'fresh' | 'cached' | 'accept' | 'verify') {
		// BCHAT 40 (R87): "Verify and send" with no key on screen (after a reload) never sends. The key is read once; a first contact opens the
		// verify panel, and only "Verified, continue" writes the trust (which then resends on the stored trust).
		if ((mode === 'verify' || mode === 'accept') && !heldSendsRef.current.get(tempId)?.pinned) {
			const cur = chatDataRef.current
			const trust = await resolveTrustedRoute(await trustGateCopy(cur), lookupRecipientRecord)
			const code = trust.ok ? 'ok' : trust.code === 'first_fetch_pending' ? 'first_fetch_pending' : 'other'
			if (verifyModeDecision({ mode, hasPinned: false, trust: code }) === 'open_panel' && !trust.ok && trust.held) {
				setVerifyPrompt(trust.held)
				return
			}
		}
		let held = heldSendsRef.current.get(tempId)
		if (!held) {
			const rebuilt = heldRecordFromMessage(tempId)
			if (!rebuilt) {
				// Not in memory and not a text that can be rebuilt: the user sends again (visible, not silent).
				noteOnBubble(tempId, tu('chat.held.lost'))
				return
			}
			held = rebuilt
			heldSendsRef.current.set(tempId, held)
		}
		if (held.timer !== undefined) window.clearTimeout(held.timer)
		held.timer = undefined
		const wantsPinned = mode === 'verify' || mode === 'accept'
		const pinned = wantsPinned ? held.pinned : undefined
		// No key in memory (a reload, or a new page): the key is read again. Trust is never written by a send: a held key opens the verify panel,
		// and "Verified, continue" writes the trust (BCHAT 38, R86 item 1).
		const effective: 'fresh' | 'cached' | 'accept' | 'verify' = wantsPinned && !pinned ? 'fresh' : mode
		// a held retry follows the same rules as every other send of this sendId: the stored armor is reused (no second ciphertext) and the queue lets the item go ONLY on a bound receipt for this
		// sendId, never on `ok` alone
		const heldSid = (messagesRef.current || []).find(x => x.id === tempId)?.sendId
		const heldQueue = sendQueueRef.current
		let heldArmor: SendArmorContext | undefined
		let heldArmorUnreadable = false
		try { heldArmor = (await armorContextFor({ rowSendId: heldSid, wire: held.text, queue: heldQueue })).ctx } catch { heldArmorUnreadable = true; noteArmorContextUnreadable() }
		let heldReceipt: SendReceipt | null = null
		if (heldArmorUnreadable) lastSendCodeRef.current = 'send_failed'
		const ok = heldArmorUnreadable ? false : await sendChatToRecipient(held.text, { viaCachedRoute: effective === 'cached', pinned, armor: heldArmor, onReceipt: (r) => { heldReceipt = r }, onNotDelivered: () => undefined })
		const code = lastSendCodeRef.current
		const heldKey = lastSendHeldRef.current
		// the kind of answer is stored with the item as on every other send path (diagnostic: it releases nothing)
		{ const answered = heldReceipt as SendReceipt | null; if (heldSid && answered) await heldQueue?.recordReceipt(heldSid, answered.kind).catch(() => undefined) }
		const heldBefore = (messagesRef.current || []).find(m => m.id === tempId)
		const next: ChatMessage[] = (messagesRef.current || []).map(m => {
			if (m.id !== tempId) return m
			if (ok) return { ...m, status: 'sent' as const, sendError: undefined, sendFingerprint: undefined, sentViaUnconfirmedRoute: effective === 'cached' ? true : m.sentViaUnconfirmedRoute }
			return { ...m, status: statusOfUnsentCode(code), sendError: code, sendFingerprint: heldKey?.fingerprint }
		})
		messagesRef.current = next
		setMessages(next)
		chatData.messages = next
		// the state of the message is on disk before the queue lets go of it: a durable write whose outcome is known
		const heldPersisted = await persistOutgoing().then(() => true, () => false)
		if (heldBefore?.sendId) {
			const heldSendId = heldBefore.sendId
			// the decision is one pure function (sendResultMapping.ts heldSettleOf, table-tested): a failure maps as before; an accepted answer (bound receipt or empty 200) is sent; it releases only with the sender's copy safe
			void heldSettleOf({ ok, code, receipt: heldReceipt, persisted: heldPersisted, ackCopy: (p) => senderCopyPersisted(heldSendId, p) }).then((result) => sendQueueRef.current?.settle(heldSendId, result))
		} // route_unconfirmed is retryable (failed), only the trust holds stay held (sendResultMapping.ts)
		if (ok) {
			// the held message settled as sent: mirror it to the history and the local library exactly like deliverText does
			// (it was never mirrored before, so a refresh in library mode lost it). Never twice: only on the transition into sent.
			mirrorVerifiedHeldSend(chatData.address, next.find(m => m.id === tempId), heldBefore?.status)
			heldSendsRef.current.delete(tempId)
			return
		}
		if (code === 'route_unconfirmed') {
			held.attempt += 1
			held.pinned = undefined
			scheduleHeldSend(tempId)
		} else if (isHeldRouteCode(code)) {
			// Held again on the key read now: the user acts on that key (the one shown next).
			held.pinned = heldKey
			// A first contact read without a key in memory: the verify panel shows that key for comparison, and only its confirmation writes trust.
			if (wantsPinned && !pinned && code === 'first_fetch_pending' && heldKey) setVerifyPrompt(heldKey)
		} else {
			heldSendsRef.current.delete(tempId)
		}
	}

	// Open thread owns this peer's online + native-shell wake queries (every 6s).
	// Protocol: green dot = online only; call button = online || nativeWakeable
	// (iOS/Android native shell can be dialed while listen SSE is offline).
	// No queries while offline; failed rounds back off to 60 s (chatNetworkGate.ts).
	useEffect(() => {
		const addr = (chatData.address || '').trim().toLowerCase()
		const route = chatData.chatData?.routersArmoreds?.trim() || ''
		// Signer of the signed probes below. The page key comes from index.tsx through the pure getter; no self-fallback to the stored slot here.
		const key = (privateKey || '').trim()
		// (a), a shell has no page key; its probe goes through mailboxProbeSign, not the page.
		if (!addr || !route || !probeHasSigner(isShellContext(), key)) return
		const shellNow = isShellContext()
		const ownerAccount = resolvePresenceOwnerAccount(profiles, key, shellNow)
		if (!ownerAccount) return
		if (!shellNow && isBrowserInfraNodeSessionRevoked()) return

		claimChatOnlineQuery(addr)
		setPeerOnlineConfirmed(false)
		setPeerNativeWakeableConfirmed(false)

		const instanceSeq = ++presenceInstanceSeqRef.current
		let effectDisposed = false
		let sessionStopped = false
		let roundSeq = 0
		let activeRoundAbort: AbortController | null = null
		let stopLoop: (() => void) | null = null
		const PRESENCE_MS = 6_000

		const isOwnerStillValid = (): boolean => {
			if (effectDisposed || sessionStopped) return false
			if (presenceInstanceSeqRef.current !== instanceSeq) return false
			if (livePresenceOwnerRef.current !== ownerAccount) return false
			if (activePresencePeerRef.current !== addr) return false
			if ((CoNET_Data?.profiles?.[0]?.keyID || '').trim().toLowerCase() !== ownerAccount) return false
			if (!shellNow && isBrowserInfraNodeSessionRevoked()) return false
			return true
		}

		const isRoundCurrent = (seq: number, controller: AbortController): boolean => {
			if (controller.signal.aborted || roundSeq !== seq) return false
			if (!isOwnerStillValid()) return false
			if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
			return true
		}

		const stopPresenceLoop = () => {
			roundSeq += 1
			activeRoundAbort?.abort()
			activeRoundAbort = null
			if (stopLoop) {
				const stop = stopLoop
				stopLoop = null
				stop()
			}
		}

		const persistPresence = (
			seq: number,
			controller: AbortController,
			patch: { online?: boolean; nativeWakeable?: boolean },
		) => {
			if (!isRoundCurrent(seq, controller)) return
			const apply = (chats: chatData[]): { next: chatData[]; changed: boolean } => {
				let changed = false
				const next = chats.map(row => {
					if (String(row?.address || '').toLowerCase() !== addr) return row
					let rowChanged = false
					const nextChat = { ...row.chatData }
					if (typeof patch.online === 'boolean' && (row.chatData?.online ?? false) !== patch.online) {
						nextChat.online = patch.online
						rowChanged = true
					}
					if (
						typeof patch.nativeWakeable === 'boolean' &&
						(row.chatData?.nativeWakeable ?? false) !== patch.nativeWakeable
					) {
						nextChat.nativeWakeable = patch.nativeWakeable
						rowChanged = true
					}
					if (!rowChanged) return row
					changed = true
					return { ...row, chatData: nextChat }
				})
				return { next, changed }
			}
			setProfiles(prev => {
				if (!prev?.length) return prev
				const cur = prev[0]
				if ((cur?.keyID || '').trim().toLowerCase() !== ownerAccount) return prev
				const chats = Array.isArray(cur?.chats) ? cur.chats : []
				const { next, changed } = apply(chats)
				if (!changed) return prev
				const nextProfiles = [...prev]
				nextProfiles[0] = { ...cur, chats: next }
				return nextProfiles
			})
			if (!isRoundCurrent(seq, controller)) return
			const stored = CoNET_Data
			if (!stored?.profiles?.length) return
			const cur = stored.profiles[0]
			if ((cur?.keyID || '').trim().toLowerCase() !== ownerAccount) return
			const chats = Array.isArray(cur?.chats) ? cur.chats : []
			const { next, changed } = apply(chats)
			if (!changed) return
			const nextProfiles = [...stored.profiles]
			nextProfiles[0] = { ...cur, chats: next }
			stored.profiles = nextProfiles
			setCoNET_Data(stored)
			void storeSystemData()
		}

		// True when at least one trusted reply came back.
		const tick = async (): Promise<boolean> => {
			if (!isOwnerStillValid()) return false
			const seq = ++roundSeq
			activeRoundAbort?.abort()
			const controller = new AbortController()
			activeRoundAbort = controller
			const roundOk = () => isRoundCurrent(seq, controller)
			let gotReply = false
			try {
				const tableOutcome = await loadPresenceNodeTable({
					signal: controller.signal,
					isRoundCurrent: roundOk,
				})
				if (!roundOk()) return false
				if (tableOutcome.status !== 'ok') {
					// the presence could not be read: unknown (null), never written as offline
					setPeerOnline(null)
					setPeerNativeWakeable(null)
					setPeerOnlineConfirmed(false)
					setPeerNativeWakeableConfirmed(false)
					return false
				}
				const roundOptions: PresenceProbeOptions = {
					roundNodes: tableOutcome.roundNodes,
					signal: controller.signal,
				}
				const onlineByAddr = await refreshChatMailboxPresence(
					[{ address: addr, chatData: { ...chatData.chatData, routersArmoreds: route } } as chatData],
					key,
					roundOptions,
				)
				if (!roundOk() || !tableOutcome.roundNodes.isValid()) return false
				if (onlineByAddr.has(addr)) {
					gotReply = true
					const online = onlineByAddr.get(addr)!
					setPeerOnline(current => (current === online ? current : online))
					setPeerOnlineConfirmed(true)
					persistPresence(seq, controller, { online })
					if (roundOk()) void rememberPeerOnline(addr, online)
				} else {
					// no trusted reply: unknown (null), not offline
					setPeerOnline(null)
					setPeerOnlineConfirmed(false)
				}
				// After online (or if online failed): still probe native wake with the same round node table
				// so offline iOS/Android shells keep the call button enabled.
				if (!roundOk() || !tableOutcome.roundNodes.isValid()) return false
				const wake = await refreshPeerNativeWakeable(addr, route, key, roundOptions)
				if (!roundOk() || !tableOutcome.roundNodes.isValid()) return false
				if (wake?.ok) {
					gotReply = true
					setPeerNativeWakeable(current =>
						current === wake.nativeWakeable ? current : wake.nativeWakeable,
					)
					setPeerNativeWakeableConfirmed(true)
					persistPresence(seq, controller, { nativeWakeable: wake.nativeWakeable })
					if (roundOk()) void rememberPeerNativeWakeable(addr, wake.nativeWakeable)
				} else {
					setPeerNativeWakeable(null)
					setPeerNativeWakeableConfirmed(false)
				}
			} catch {
				// Counted as a failed round below.
			} finally {
				if (activeRoundAbort === controller) {
					activeRoundAbort = null
				}
			}
			return gotReply
		}

		const startPresenceLoopIfEligible = () => {
			if (stopLoop || effectDisposed || sessionStopped || !isOwnerStillValid()) return
			stopLoop = startNetworkAwareLoop({
				probe: tick,
				intervalMs: PRESENCE_MS,
				maxBackoffMs: 60_000,
				recoveryMinMs: 500,
				recoveryMaxMs: 3_000,
				onPause: () => console.info('[Chat] presence paused: no network'),
				onResume: (ms) => console.info(`[Chat] presence resumes in ${ms} ms`),
			})
		}

		const onSessionStop = () => {
			sessionStopped = true
			setPeerOnlineConfirmed(false)
			setPeerNativeWakeableConfirmed(false)
			stopPresenceLoop()
		}

		const onWalletReady = () => {
			if (effectDisposed || stopLoop !== null) return
			if (!shellNow && isBrowserInfraNodeSessionRevoked()) return
			const currentOwner = resolvePresenceOwnerAccount(presenceProfilesRef.current, key, shellNow)
			if (!currentOwner || currentOwner !== ownerAccount) return
			sessionStopped = false
			startPresenceLoopIfEligible()
		}

		window.addEventListener(VAULT_LOCKED_EVENT, onSessionStop)
		window.addEventListener(SHELL_ENTRY_RESET_EVENT, onSessionStop)
		window.addEventListener('beamio:chat-locked', onSessionStop)
		window.addEventListener(BEAMIO_WALLET_READY_EVENT, onWalletReady)
		startPresenceLoopIfEligible()

		return () => {
			effectDisposed = true
			window.removeEventListener(VAULT_LOCKED_EVENT, onSessionStop)
			window.removeEventListener(SHELL_ENTRY_RESET_EVENT, onSessionStop)
			window.removeEventListener('beamio:chat-locked', onSessionStop)
			window.removeEventListener(BEAMIO_WALLET_READY_EVENT, onWalletReady)
			releaseChatOnlineQuery(addr)
			stopPresenceLoop()
		}
	}, [chatData.address, chatData.chatData?.routersArmoreds, privateKey, activePresenceOwner, setProfiles])

	const canSend = useMemo(() => {
		return !!toAddress && !!hasRoute && (text.trim().length > 0 || !!voiceDraftBlob || fileJobs.some(job => job.status === 'ready'))
	}, [toAddress, hasRoute, text, voiceDraftBlob, fileJobs])

	const voiceMode = voiceComposerMode({
		recording: isRecordingVoice,
		stopping: voiceStopping,
		voiceDraft: Boolean(voiceDraftBlob),
		canSendAll: canSend || (hasRoute && text.trim().length > 0),
	})
	/** the round button's look follows its action (blue send, rose stop, outline record) */
	const voiceButtonSends = voiceMode === 'sendVoice' || voiceMode === 'sendAll'

	/** the composer button acts in the mode it was pressed in (voiceComposerAction.ts); a stop never becomes a send */
	const handleVoiceComposerClick = (rendered: VoiceComposerMode, detail: number): void => {
		const pressed = voicePressRef.current.take(detail)
		if (!clickMatchesPress(pressed, rendered)) return
		if (rendered === 'stop') {
			voiceGate.arm()
			void finishVoiceRecording()
			return
		}
		if (rendered === 'sendVoice') {
			if (!voiceGate.admit()) return
			void sendVoiceDraft()
			return
		}
		if (rendered === 'sendAll') {
			void sendAll()
			return
		}
		void startVoiceRecording()
	}

	const runningRef = useRef(false)

	// The live draft of this page: the account, the peer, and whether the page is still here and unlocked.
	const readShellPickScope = (): ShellPickScope => ({
		key: `${String(CoNET_Data?.profiles?.[0]?.keyID ?? shellPickScopeRef.current.wallet)}|${shellPickScopeRef.current.peer}`,
		live: !pageUnmountedRef.current && !getChatAccessState().locked,
	})
	const addChatFiles = useCallback(async (
		picked: File[],
		dropFolderHint?: string | null,
		source: 'drop' | 'picker' | 'camera' = 'drop',
		directoryEvidence = false,
	) => {
		if (!hasRoute || !picked.length) return
		// A later successful drop must not leave the previous folder-read alert
		// attached to the composer. Failed jobs are also stale for this new
		// user action; keeping them would continue rendering their alert <p>.
		setFileError(null)
		const extraDirectoryNames = extraDirectoryNamesFromHint(dropFolderHint)
		// real directory evidence only (drop folder entry or a folder path); never a stub name or a 0-byte file
		const directory = directoryEvidence || hasFolderPath(picked)
		const shellAtStart = isShellContext()
		// The draft the pick starts in, read before any file header is read.
		const shellScopeAtStart = readShellPickScope()
		// Shell picks: a missing or generic type is confirmed from the file's header, then its name (a declared type is kept).
		const incoming = shellAtStart ? await sniffShellFiles(picked) : picked
		// The account, the peer, the lock or the page changed while the header was read: the pick is dropped, no job is made.
		if (shellAtStart && !sameShellPickScope(shellScopeAtStart, readShellPickScope())) {
			if (source === 'camera') setNativeCameraProcessing(false)
			return
		}
		// Several shell photos, videos or PDFs are taken one job per file, in order; a failure of one does not stop the rest.
		if (shellAtStart && splitsIntoSingleJobs(incoming, directory || Boolean(dropFolderHint))) {
			// Files not yet started are dropped when the account, the peer, the lock or the page changes: they never reach a new session.
			await addShellPickInOrder(
				incoming,
				shellScopeAtStart,
				readShellPickScope,
				async file => { await addChatFilesRef.current?.([file], null, source) },
			)
			return
		}
		const controller = new AbortController()
		const id = crypto.randomUUID()
		let held = false
		const shellSingle = shellAtStart && incoming.length === 1 && !dropFolderHint
			&& !incoming[0].webkitRelativePath?.includes('/')
		// A shell PDF or video is uploaded by the shell (chat.fileUpload.v1), a picture by the shell (chat.imageUpload.v1).
		// The page never signs these inside the shell; the capability is read after the guard binds the session.
		const shellKind = shellSingle ? shellFileKindOf(incoming[0]) : null
		// A single audio file goes to the shell as kind "voice" (chat.voiceUpload.v1); its message stays an ordinary file message.
		const shellAudio = shellSingle && incoming[0].type.startsWith('audio/')
		const imageGuard = shellSingle && (incoming[0].type.startsWith('image/') || shellKind !== null || shellAudio)
			? beginImageUpload(draftWallet, () => String(CoNET_Data?.profiles?.[0]?.keyID ?? ''), controller)
			: null
		if (imageGuard) imageJobs.current.add(controller)
		try {
			if (imageGuard && !imageGuard.valid()) {
				if (source === 'camera') setNativeCameraProcessing(false)
				return
			}
			let readable: { files: File[]; stubNames: string[] }
			try {
				if (source === 'camera') {
					// Native camera already returns a materialized File. Do not send
					// it through the dropped-folder reader, which can classify the
					// camera result as an unreadable directory in WebViews.
					readable = {
						files: incoming,
						stubNames: [],
					}
				} else if (source === 'picker') {
					readable = {
						files: await materializePickedChatFiles(incoming),
						stubNames: [],
					}
				} else {
					readable = await materializeDroppedChatFiles(
						sanitizeDroppedChatFiles(incoming, extraDirectoryNames),
						extraDirectoryNames,
					)
				}
			} catch (error) {
				if (imageGuard && !imageGuard.valid()) return
				setFileError(readFailureText(error, directory))
				return
			}
			if (imageGuard && !imageGuard.valid()) return
			const files = readable.files
			const folderHint = resolveDropFolderHint({
				files,
				stubNames: readable.stubNames,
				directoryNames: extraDirectoryNames,
				singleItemManyFiles: incoming.length > 1 || Boolean(dropFolderHint),
				firstDirectName: dropFolderHint || incoming[0]?.name,
			}) || dropFolderHint || null
			if (!files.length) {
				setFileError(directory
					? FOLDER_READ_FAILED_TEXT
					: (incoming.length === 1 && incoming[0].size === 0 ? FILE_EMPTY_TEXT : FILE_READ_FAILED_TEXT))
				return
			}
			setFileJobs(previous => previous.filter(job => job.status !== 'failed'))
			const isPdfFile = files[0].type === 'application/pdf' || files[0].name.toLowerCase().endsWith('.pdf')
			const isFolderSelection = Boolean(folderHint) || files.some(file => Boolean(file.webkitRelativePath && file.webkitRelativePath.includes('/')))
			const bundleName = chatFileBundleDisplayName(files, folderHint)
			const mediaFile = files.length === 1 && !isFolderSelection && (
				files[0].type.startsWith('video/')
				|| files[0].type.startsWith('image/')
				|| isPdfFile
			) ? files[0] : null
			const previewMediaFile = mediaFile && (mediaFile.type.startsWith('video/') || mediaFile.type.startsWith('image/')) ? mediaFile : null
			const videoFile = mediaFile?.type.startsWith('video/') ? mediaFile : null
			// Fail closed if a selection unexpectedly materializes as a shell image.
			if (!imageGuard && mediaFile?.type.startsWith('image/') && (shellAtStart || isShellContext())) return
			holdUploadController(id, controller)
			held = true
			setFileJobs(previous => [
				...previous,
				{
					id,
					files,
					name: bundleName,
					progress: 0,
					status: 'uploading',
				},
			])
			if (source === 'camera') setNativeCameraProcessing(false)
			let thumbnail: Blob | undefined
			let mediaDimensions: { width: number; height: number } | undefined
			try {
				if (previewMediaFile && source !== 'camera') {
					mediaDimensions = await readMediaDimensions(previewMediaFile)
					if (imageGuard && !imageGuard.valid()) return
				}
				if (videoFile && source !== 'camera') {
					setFileJobs(previous => previous.map(item => item.id === id ? { ...item, progress: 0.03 } : item))
					thumbnail = await createVideoThumbnail(videoFile)
					setFileJobs(previous => previous.map(item => item.id === id ? { ...item, progress: 0.08 } : item))
				} else if (previewMediaFile) {
					thumbnail = previewMediaFile
					setFileJobs(previous => previous.map(item => item.id === id ? { ...item, progress: 0.08 } : item))
				}
			} catch (error) {
				if (imageGuard && !imageGuard.valid()) return
				if (source === 'camera') setNativeCameraProcessing(false)
				if (!isNotFoundReadError(error)) {
					const text = thumbnailErrorText(error, directory, Boolean(videoFile))
					if (text) setFileError(text)
				}
				// Keep the job alive and continue uploading; the receiver can still
				// render the decrypted media when no local thumbnail is available.
			}
			if (controller.signal.aborted) return
			let thumbnailUrl: string | undefined
			try {
				thumbnailUrl = thumbnail ? URL.createObjectURL(thumbnail) : undefined
			} catch (error) {
				if (!isNotFoundReadError(error)) {
					// the URL of a thumbnail: a single file shows nothing (the upload goes on); a folder keeps its text
					const text = thumbnailErrorText(error, directory, false)
					if (text) setFileError(text)
				}
				thumbnail = undefined
			}
			if (thumbnailUrl) {
				setFileJobs(previous => previous.map(item => item.id === id ? { ...item, thumbnailUrl } : item))
			}
			try {
				const encrypted = await encryptChatFiles(
					files,
					files.length > 1 || Boolean(folderHint)
						? bundleName
						: undefined,
					thumbnail,
					mediaDimensions,
				)
				const progressUpdate = (progress: number) => {
					if (imageGuard && !imageGuard.valid()) return
					setFileJobs(previous => previous.map(item => item.id === id ? { ...item, progress } : item))
				}
				let fragmentHash: string
				// The shell's hello is waited for inside its window; an account change, a lock or a removal ends the wait.
				const shellHello = imageGuard ? await waitShellHello(controller.signal) : null
				if (imageGuard && !imageGuard.valid()) return
				if (imageGuard) {
					if (!shellHello) throw new Error('upload_failed')
					if (shellKind || shellAudio) {
						// chat.fileUpload.v1: the kind comes from the plaintext type (audio is "voice", which the shell must also announce);
						// the page reads no signing key.
						const fileKind = shellAudio
							? 'voice'
							: files.length === 1 && !isFolderSelection && encrypted.manifest.count === 1 ? shellFileKindOf(files[0]) : null
						const capable = shellHello.capabilities.includes('chat.fileUpload.v1')
							&& (fileKind !== 'voice' || shellHello.capabilities.includes('chat.voiceUpload.v1'))
						if (!fileKind || !capable) throw new Error('upload_failed')
						fragmentHash = await uploadShellFile(draftWallet, draftPeer, fileKind, encrypted.dataUrl, imageGuard.valid, controller.signal, progressUpdate)
					} else {
						if (!shellHello.capabilities.includes('chat.imageUpload.v1')) throw new Error('upload_failed')
						if (encrypted.manifest.count !== 1 || encrypted.manifest.mediaKind !== 'image') throw new Error('invalid image')
						fragmentHash = await uploadShellImage(draftWallet, draftPeer, encrypted.dataUrl, imageGuard.valid, controller.signal, progressUpdate)
					}
				} else {
					// A shell never signs with the page key: a shell file that is not a picture, PDF, video or audio file fails here.
					if (shellAtStart) throw new Error('upload_failed')
					const fileKey = getSigningPrivateKeyArmor(profiles[0])
					if (!fileKey) throw new Error('upload_failed')
					fragmentHash = await uploadEncryptedChatFileDataUrl(fileKey, encrypted.dataUrl, progressUpdate, controller.signal)
				}
				if (imageGuard && !imageGuard.valid()) return
				setFileJobs(previous => previous.map(item => item.id === id
					? { ...item, status: 'ready', progress: 1, manifest: { ...encrypted.manifest, fragmentHash } }
					: item))
			} catch (error) {
				if (imageGuard && !imageGuard.valid()) return
				if (error instanceof DOMException && error.name === 'AbortError') {
					setFileJobs(previous => previous.filter(item => item.id !== id))
				} else {
					const failedText = imageGuard
						? shellMediaFailureText(error)
						: (error instanceof Error && error.message === 'upload_failed' ? tu('upload_failed') : readFailureText(error, directory))
					setFileJobs(previous => previous.map(item => item.id === id ? { ...item, status: 'failed', error: failedText } : item))
				}
			}
		} finally {
			imageJobs.current.delete(controller)
			imageGuard?.dispose()
			if (held) {
				forgetUploadController(id)
				if (imageGuard && controller.signal.aborted) {
					setFileJobs(previous => previous.filter(item => item.id !== id))
				}
			}
		}
	}, [hasRoute, profiles, draftWallet, draftPeer, setFileJobs])
	addChatFilesRef.current = addChatFiles

	const handleChatFileDragEnter = useCallback((event: React.DragEvent) => {
		event.preventDefault()
		event.stopPropagation()
		if (!hasRoute) return
		if (!Array.from(event.dataTransfer.types).includes('Files')) return
		fileDragDepthRef.current += 1
		setFileDropActive(true)
	}, [hasRoute])

	const handleChatFileDragOver = useCallback((event: React.DragEvent) => {
		event.preventDefault()
		event.stopPropagation()
		if (!hasRoute) return
		event.dataTransfer.dropEffect = 'copy'
		if (Array.from(event.dataTransfer.types).includes('Files')) setFileDropActive(true)
	}, [hasRoute])

	const handleChatFileDragLeave = useCallback((event: React.DragEvent) => {
		event.preventDefault()
		event.stopPropagation()
		const next = event.relatedTarget as Node | null
		// Overlay mount often fires leave with relatedTarget=null — do not clear.
		if (!next) return
		if (event.currentTarget.contains(next)) return
		fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1)
		if (fileDragDepthRef.current === 0) setFileDropActive(false)
	}, [])

	const handleChatFileDrop = useCallback((event: React.DragEvent) => {
		event.preventDefault()
		event.stopPropagation()
		// Snapshot FileList BEFORE any React state update — some engines clear
		// dataTransfer after the drop handler yields / re-renders.
		const directFiles = Array.from(event.dataTransfer.files || [])
		const dataTransfer = event.dataTransfer
		if (!hasRoute) {
			fileDragDepthRef.current = 0
			setFileDropActive(false)
			return
		}
		setFileError(null)
		// Directory flag taken synchronously in this event turn, before any await: an early read failure keeps it.
		const droppedDirectory = dropItemsAreDirectory(dataTransfer.items)
		// Start the FileSystem walk + FileList arrayBuffer() before React
		// state updates yield; Chrome otherwise invalidates the drop Files.
		const dropWork = filesFromDropTransfer(dataTransfer, directFiles)
		fileDragDepthRef.current = 0
		setFileDropActive(false)
		void dropWork.then(({ files, folderHint, directory }) => {
			const folder = directory || droppedDirectory
			if (files.length) {
				void addChatFiles(files, folderHint, 'drop', folder)
				return
			}
			// the folder text only with real directory evidence; a single file that vanished or is empty gets the file text
			setFileError(folder
				? FOLDER_READ_FAILED_TEXT
				: (directFiles.length === 1 && directFiles[0].size === 0 ? FILE_EMPTY_TEXT : FILE_READ_FAILED_TEXT))
		}).catch(error => {
			setFileError(readFailureText(error, droppedDirectory))
		})
	}, [addChatFiles, hasRoute])

	useEffect(() => {
		const clearFileDropUi = () => {
			fileDragDepthRef.current = 0
			setFileDropActive(false)
		}
		window.addEventListener('dragend', clearFileDropUi)
		return () => window.removeEventListener('dragend', clearFileDropUi)
	}, [])

	const openChatCamera = useCallback(() => {
		setFileError(null)
		if (!hasRoute) {
			setFileError('Camera attachments require an active Chat route.')
			return
		}
		const requestId = crypto.randomUUID()
		cameraRequestIdRef.current = requestId
		if (requestNativeCameraCapture({ requestId, mediaType: 'video' })) {
			setNativeCameraProcessing(true)
			return
		}
		const getUserMedia = navigator.mediaDevices?.getUserMedia
		if (typeof getUserMedia === 'function') {
			void getUserMedia.call(navigator.mediaDevices, { video: true, audio: true })
				.then(stream => {
					cameraRequestIdRef.current = null
					setFileError(null)
					setCameraStream(stream)
				})
				.catch(() => {
					cameraRequestIdRef.current = null
					cameraInputRef.current?.click()
				})
			return
		}
		cameraRequestIdRef.current = null
		cameraInputRef.current?.click()
	}, [hasRoute])

	const closeChatCamera = useCallback(() => {
		try { cameraRecorderRef.current?.stop() } catch {}
		cameraRecorderRef.current = null
		cameraChunksRef.current = []
		cameraStream?.getTracks().forEach(track => track.stop())
		setCameraStream(null)
		setCameraRecording(false)
	}, [cameraStream])

	const startChatCameraRecording = useCallback((video: HTMLVideoElement) => {
		if (!cameraStream || cameraRecording) return
		const mimeType = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
			.find(type => MediaRecorder.isTypeSupported(type)) || ''
		const recorder = mimeType ? new MediaRecorder(cameraStream, { mimeType }) : new MediaRecorder(cameraStream)
		cameraChunksRef.current = []
		recorder.ondataavailable = event => {
			if (event.data.size > 0) cameraChunksRef.current.push(event.data)
		}
		recorder.onstop = () => {
			const blob = new Blob(cameraChunksRef.current, { type: recorder.mimeType || 'video/webm' })
			cameraChunksRef.current = []
			cameraRecorderRef.current = null
			cameraStream.getTracks().forEach(track => track.stop())
			setCameraStream(null)
			setCameraRecording(false)
			if (blob.size > 0) {
				const file = new File([blob], `camera-${Date.now()}.webm`, { type: blob.type || 'video/webm' })
				void addChatFiles([file], null, 'picker')
			} else {
				// an empty recording is not silent
				setFileError(FILE_EMPTY_TEXT)
			}
		}
		cameraRecorderRef.current = recorder
		recorder.start(250)
		setCameraRecording(true)
		video.play().catch(() => {})
	}, [addChatFiles, cameraRecording, cameraStream])

	const stopChatCameraRecording = useCallback(() => {
		if (cameraRecorderRef.current?.state !== 'inactive') cameraRecorderRef.current?.stop()
	}, [])

	useEffect(() => {
		const video = cameraPreviewRef.current
		if (!video || !cameraStream) return
		video.srcObject = cameraStream
		void video.play().catch(() => {})
		return () => {
			video.srcObject = null
		}
	}, [cameraStream])

	const cancelChatFileJob = useCallback((id: string) => {
		abortUpload(id)
		setFileJobs(previous => {
			const removed = previous.find(item => item.id === id)
			if (removed?.thumbnailUrl) URL.revokeObjectURL(removed.thumbnailUrl)
			return previous.filter(item => item.id !== id)
		})
	}, [setFileJobs])

	const stopVoiceDurationTimer = useCallback(() => {
		if (recordingTimerRef.current !== null) {
			window.clearTimeout(recordingTimerRef.current)
			recordingTimerRef.current = null
		}
	}, [])

	const stopVoiceLevelMeter = useCallback(() => {
		if (voiceLevelRafRef.current !== null) {
			window.cancelAnimationFrame(voiceLevelRafRef.current)
			voiceLevelRafRef.current = null
		}
		voiceAnalyserRef.current = null
		const context = voiceAudioContextRef.current
		voiceAudioContextRef.current = null
		if (context) void context.close().catch(() => {})
	}, [])

	const sampleVoiceLevel = useCallback(() => {
		if (!voiceCallLiveRef.current) {
			voiceLevelRafRef.current = null
			return
		}
		const readLevel = (analyser: AnalyserNode | null) => {
			if (!analyser) return null
			const values = new Uint8Array(analyser.fftSize)
			analyser.getByteTimeDomainData(values)
			let sum = 0
			for (const value of values) {
				const normalized = (value - 128) / 128
				sum += normalized * normalized
			}
			return Math.min(1, Math.sqrt(sum / values.length) * 3.5)
		}
		const local = readLevel(voiceAnalyserRef.current)
		if (local !== null) setVoiceLevelSamples(previous => [...previous.slice(-119), local])
		voiceLevelRafRef.current = window.requestAnimationFrame(sampleVoiceLevel)
	}, [])

	useEffect(() => {
		voiceCallLiveRef.current = voiceCallState === 'outgoing'
		if (voiceCallState !== 'outgoing') return
		void remoteVoiceAudioContextRef.current?.resume().catch(() => {})
		void voicePlaybackRef.current?.resume()
		if (voiceLevelRafRef.current === null) {
			voiceLevelRafRef.current = window.requestAnimationFrame(sampleVoiceLevel)
		}
	}, [sampleVoiceLevel, voiceCallState])

	const scheduleVoiceDurationTimer = useCallback(() => {
		stopVoiceDurationTimer()
		if (!recordingStartedAtRef.current) return
		recordingTimerRef.current = window.setTimeout(() => {
			setVoiceDurationMs(Date.now() - recordingStartedAtRef.current)
			scheduleVoiceDurationTimer()
		}, 250)
	}, [stopVoiceDurationTimer])

	// Unmount ends a recording through its session (the last chunk is kept under the account it started in) and aborts a shell upload.
	useEffect(() => () => {
		stopVoiceDurationTimer()
		void voiceSessionRef.current?.stop('unmount')
		voiceUploadAbortRef.current?.abort()
	}, [stopVoiceDurationTimer])

	// The page's view of the call state, read by the recording guard inside a session (no render needed).
	voiceLatestRef.current = { call: voiceCallState, incoming: Boolean(incomingVoiceOffer) }

	/** a recording may not start (or continue) while the account is locked, a call is up or ringing, or the page is in background */
	const voiceBlockedReason = useCallback((): string | null => {
		if (getChatAccessState().locked) return 'locked'
		const latest = voiceLatestRef.current
		if (latest.call === 'outgoing' || latest.incoming || voiceCallLiveRef.current || voiceCallStartingRef.current) return 'call'
		if (nativeLiveRef.current) return 'call'
		if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return 'background'
		if (getCashTreesAppLifecyclePhase() === 'background') return 'background'
		return null
	}, [])

	/** the level meter of a recording: it shares the page's analyser refs; stopping it releases them */
	const startVoiceMeter = useCallback((stream: MediaStream): { stop: () => void } | null => {
		const AudioContextCtor =
			window.AudioContext ||
			(window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
		if (!AudioContextCtor) return null
		const audioContext = new AudioContextCtor()
		const source = audioContext.createMediaStreamSource(stream)
		const analyser = audioContext.createAnalyser()
		analyser.fftSize = 256
		source.connect(analyser)
		voiceAudioContextRef.current = audioContext
		voiceAnalyserRef.current = analyser
		voiceLevelRafRef.current = window.requestAnimationFrame(sampleVoiceLevel)
		return { stop: stopVoiceLevelMeter }
	}, [sampleVoiceLevel, stopVoiceLevelMeter])

	/** the session ended for any reason: the page shows no recording */
	const endVoiceUi = useCallback(() => {
		voiceSessionRef.current = null
		stopVoiceDurationTimer()
		setIsRecordingVoice(false)
	}, [stopVoiceDurationTimer])

	/** a finished recording is kept under the account and conversation it started in; a kept draft makes the silent window */
	const keepVoiceRecording = useCallback((owner: RecordingOwner, input: { recording: Blob; durationMs: number }): boolean => {
		const kept = holdRecording(owner.wallet, owner.peer, input)
		if (kept) voiceGate.arm()
		return kept
	}, [voiceGate])

	const startVoiceRecording = useCallback(async () => {
		if (!hasRoute || isRecordingVoice || voiceSending || voiceStartLockRef.current || voiceSessionRef.current) return
		if (heldVoice(draftWallet, draftPeer)) return
		setVoiceError(null)
		if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
			setVoiceError('Voice recording is not supported by this browser.')
			return
		}
		// the in-flight lock is a ref: a second click before the stream arrives takes no second stream
		voiceStartLockRef.current = true
		const session = beginRecordingSession({
			owner: { wallet: draftWallet, peer: draftPeer },
			getStream: () => navigator.mediaDevices.getUserMedia({ audio: true }) as unknown as Promise<StreamLike>,
			createRecorder: (stream) => {
				const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm']
					.find(type => MediaRecorder.isTypeSupported(type)) || ''
				const recorder = mimeType
					? new MediaRecorder(stream as unknown as MediaStream, { mimeType })
					: new MediaRecorder(stream as unknown as MediaStream)
				return recorder as unknown as RecorderLike
			},
			startMeter: (stream) => startVoiceMeter(stream as unknown as MediaStream),
			blockedReason: voiceBlockedReason,
			keep: keepVoiceRecording,
			now: () => Date.now(),
			onEnded: () => endVoiceUi(),
			onBytes: (bytes) => setVoiceRecordedBytes(prev => prev + bytes),
			onRecorderError: () => setVoiceError('Voice recording failed. Please try again.'),
		})
		voiceSessionRef.current = session
		const result = await session.started
		voiceStartLockRef.current = false
		if (!result.ok) {
			if (voiceSessionRef.current === session) voiceSessionRef.current = null
			// a call or ringing refuses the recording with the existing text; other ends (lock, background, a stop while the stream came) are silent
			if (result.reason === 'call' || result.reason === 'start_failed') {
				setVoiceError('Microphone access was denied or unavailable.')
			}
			return
		}
		if (!session.active()) return
		recordingStartedAtRef.current = Date.now()
		setVoiceDurationMs(0)
		setVoiceRecordedBytes(0)
		setVoiceLevelSamples([])
		setIsRecordingVoice(true)
		scheduleVoiceDurationTimer()
	}, [draftPeer, draftWallet, endVoiceUi, hasRoute, isRecordingVoice, keepVoiceRecording, scheduleVoiceDurationTimer, startVoiceMeter, voiceBlockedReason, voiceSending])

	/** the one stop: the panel's Stop and the composer's button both come here; a second stop while one is running does nothing */
	const finishVoiceRecording = useCallback(async () => {
		const session = voiceSessionRef.current
		if (!session || voiceStoppingRef.current || !session.active()) return
		voiceStoppingRef.current = true
		setVoiceStopping(true)
		stopVoiceDurationTimer()
		setIsRecordingVoice(false)
		voiceGate.arm()
		const result = await session.stop('stopped')
		voiceStoppingRef.current = false
		setVoiceStopping(false)
		if (result.empty) {
			setVoiceError('No audio was recorded. Please try again.')
			return
		}
		if (!result.kept) {
			setVoiceError(tu('chat.send.not_saved'))
			return
		}
		setVoiceRecordedBytes(result.bytes)
		setVoiceError(null)
	}, [stopVoiceDurationTimer, voiceGate])

	// Any end of a recording is one path: the session stops its recorder, waits for the last chunk and releases every track.
	// The native call-live event (live true) and the incoming offer end it at once, from the event itself.
	useEffect(() => {
		const endNow = (reason: string): void => {
			const session = voiceSessionRef.current
			if (session) void session.stop(reason)
		}
		const onVisibility = (): void => {
			if (document.visibilityState === 'hidden') endNow('background')
		}
		const onNative = (event: Event): void => {
			const detail = (event as CustomEvent<{ action?: string; phase?: string; live?: unknown }>).detail
			const live = nativeCallLiveFromEvent(detail)
			if (live !== null) nativeLiveRef.current = live
			if (live === true) {
				endNow('native_call')
				return
			}
			if (detail?.action === 'appLifecycle' && String(detail.phase || '').toLowerCase() === 'background') endNow('background')
		}
		const onIncoming = (): void => endNow('incoming')
		const unsubscribeAccess = subscribeChatAccess(() => {
			if (getChatAccessState().locked) endNow('locked')
		})
		document.addEventListener('visibilitychange', onVisibility)
		window.addEventListener('cashtreesios', onNative)
		window.addEventListener('cashtreesandroid', onNative)
		window.addEventListener(INCOMING_VOICE_OFFER_AVAILABLE, onIncoming)
		return () => {
			document.removeEventListener('visibilitychange', onVisibility)
			window.removeEventListener('cashtreesios', onNative)
			window.removeEventListener('cashtreesandroid', onNative)
			window.removeEventListener(INCOMING_VOICE_OFFER_AVAILABLE, onIncoming)
			unsubscribeAccess()
		}
	}, [])

	// A session belongs to one account and conversation: changing either ends it into the draft of its start.
	useEffect(() => () => {
		void voiceSessionRef.current?.stop('session_changed')
	}, [draftWallet, draftPeer])

	// A change of account or conversation clears a voice send error; a send's failure is shown only on the session it was made on.
	useEffect(() => {
		voiceSessionKeyRef.current = `${draftWallet}|${draftPeer}`
		// a voice upload of the previous conversation, queued or in flight, ends at once: it sends no begin and keeps its recording
		voiceUploadAbortRef.current?.abort()
		setVoiceError(null)
	}, [draftWallet, draftPeer])

	const cancelVoiceDraft = useCallback(() => {
		// the user discards the recording: nothing is unsent any more on its account. While it is being sent nothing happens.
		if (!discardVoice(draftWallet, draftPeer)) return
		setVoiceDurationMs(0)
		setVoiceRecordedBytes(0)
		setVoiceError(null)
	}, [draftWallet, draftPeer])

	const sendVoiceDraft = useCallback(async () => {
		// a second tap while this draft is sending does nothing: the first send owns the upload controller
		if (heldVoice(draftWallet, draftPeer)?.sending) return
		const sessionKey = `${draftWallet}|${draftPeer}`
		// In a shell the voice draft is uploaded by the shell (chat.fileUpload.v1, kind "voice") and signed inside the SDK:
		// the page reads no key there, even when it holds one. In a browser the key is chosen at the click; without one the
		// draft stays and nothing enters the sending state.
		const shell = isShellContext()
		let key = ''
		if (!shell) {
			key = pickVoiceSigningArmor({
				wallet: draftWallet,
				locked: getChatAccessState().locked,
				shellKey: shellSessionPrivateKeyFor,
				memoryProfile: CoNET_Data?.profiles?.[0],
				pageProfile: profiles?.[0],
				eoaOf: accountEoaFor,
			})
			if (!key) {
				setVoiceError(VOICE_SEND_FAILED_TEXT)
				return
			}
		}
		setVoiceError(null)
		// the account, the lock and the session are bound at the click (beginImageUpload), and an abort ends the shell upload
		const controller = new AbortController()
		const guard = shell
			? beginImageUpload(draftWallet, () => String(CoNET_Data?.profiles?.[0]?.keyID ?? ''), controller)
			: null
		voiceUploadAbortRef.current = controller
		const endedCode = (): string => (getChatAccessState().locked ? 'locked' : 'session_changed')
		const upload = async (sealed: { dataUrl: string }): Promise<string> => {
			if (!guard) return uploadEncryptedVoiceDataUrl(key, sealed.dataUrl)
			if (!guard.valid()) throw new Error(endedCode())
			const hello = await waitShellHello(controller.signal)
			if (!guard.valid()) throw new Error(endedCode())
			if (!hello) throw new Error('not_ready')
			if (!hello.capabilities.includes('chat.fileUpload.v1') || !hello.capabilities.includes('chat.voiceUpload.v1')) {
				throw new Error('unsupported')
			}
			// the queued upload is also cancelled when the conversation of this draft is no longer the one on screen
			const stillThisSession = () => guard.valid() && voiceSessionKeyRef.current === sessionKey
			return uploadShellFile(draftWallet, draftPeer, 'voice', sealed.dataUrl, stillThisSession, controller.signal, () => undefined)
		}
		// counted as unsent from the click until accepted or discarded; the recording stays in the holder until then
		let result: Awaited<ReturnType<typeof sendHeldVoice<Awaited<ReturnType<typeof encryptVoiceBlob>>, ChatMessage>>>
		try {
			result = await sendHeldVoice<Awaited<ReturnType<typeof encryptVoiceBlob>>, ChatMessage>(draftWallet, draftPeer, {
				newSendId: () => crypto.randomUUID(),
				now: () => Date.now(),
				seal: (recording, durationMs) => encryptVoiceBlob(recording, durationMs),
				upload,
				job: ({ sendId, createdAt: now, sealed, fragmentHash }) => {
					const payload: ChatMessage = {
						id: `tmp_${now}_${Math.random().toString(16).slice(2)}`,
						sendId,
						from: 'me',
						text: '',
						createdAt: now,
						status: 'sending',
						voiceMessage: { ...sealed.manifest, fragmentHash },
					}
					const wirePayload = {
						sendId,
						from: 'me' as const,
						text: '',
						createdAt: now,
						voiceMessage: payload.voiceMessage,
					}
					return { jobId: `voice:${sendId}`, sendId, createdAt: now, wire: JSON.stringify(wirePayload), message: payload }
				},
				// the conversation of the click: encryption and upload take time, and the page may show another one by the end
				context: () => mediaSendContext(() => {
					setVoiceDurationMs(0)
					setVoiceRecordedBytes(0)
				}),
			})
		} finally {
			guard?.dispose()
			if (voiceUploadAbortRef.current === controller) voiceUploadAbortRef.current = null
		}
		// shown only while the draft's account and conversation are the current ones
		const stillHere = voiceSessionKeyRef.current === sessionKey
		if (result.kind === 'not_saved') {
			if (stillHere) setVoiceError(tu('chat.send.not_saved'))
		} else if (result.kind === 'failed') {
			const text = voiceSendFailureText(result.error, shell)
			if (stillHere) setVoiceError(text)
		}
	}, [allNodes, chatData, privateKey, profiles, draftWallet, draftPeer])

	const reflashdata = async () => {
		if (!profiles?.length) return
		// a read of the stored copy that began before a write must not replace what that write stored (chatWriteLock.ts)
		const readVersion = chatWriteVersion()

		const p0: profile = profiles[0]
		const chats = Array.isArray(p0?.chats) ? p0.chats : []
		if (!chats.length) return

		const addr = String(chatData.address || "").toLowerCase()
		if (!addr) return

		const myChat = chats.find(n => String(n.address || "").toLowerCase() === addr)
		if (!myChat) return

		// Profile updates are frequent while the gossip/history daemons are
		// active. Capture the viewport before the async decrypt work starts:
		// rehydrating the same conversation must never force a native WebView
		// back to the bottom and produce a visible periodic jump.
		const currentScroller = scrollRef.current
		const wasAtBottom = !didInitialScrollRef.current || !!(
			currentScroller &&
			currentScroller.scrollHeight - currentScroller.scrollTop - currentScroller.clientHeight <= 24
		)

		// profiles/落盘的消息（“远端”）
		const remoteStored = Array.isArray(myChat.messages) ? myChat.messages : []
		const remote = settleStaleSending(await Promise.all(remoteStored.map(async message => {
			if (message.fileMessage || !message.fileMessageCipher || !privateKey) return message
			if (!chatCryptoDecryptGate.enabled) return message // no local manifest decrypt while the chat crypto is not available
			const fileMessage = await decryptLocalFileManifest(message.fileMessageCipher, privateKey)
			return fileMessage ? { ...message, fileMessage } : message
		})), CHAT_PAGE_START_MS)

		// Local UI rows may include tmp_ / a more advanced status. Outbound file
		// sends put the same optimistic bubble in both messagesRef and
		// liveFileMessagesRef — concatenate without sendId/id dedupe used to
		// stack 2→3 identical photo bubbles until remote caught up.
		const localKeyOf = (m: ChatMessage | undefined): string =>
			(m?.sendId && String(m.sendId)) || (m?.id && String(m.id)) || ''
		const localByKey = new Map<string, ChatMessage>()
		const rememberLocal = (m: ChatMessage | undefined) => {
			const key = localKeyOf(m)
			if (!m || !key) return
			const prev = localByKey.get(key)
			if (!prev || statusRank(m.status) >= statusRank(prev.status)) {
				localByKey.set(key, m)
			}
		}
		for (const m of Array.isArray(messagesRef.current) ? messagesRef.current : []) rememberLocal(m)
		for (const m of liveFileMessagesRef.current.values()) rememberLocal(m)
		const local = Array.from(localByKey.values())

		// Index local by id and sendId (remote may match on either).
		const localById = new Map<string, ChatMessage>()
		for (const m of local) {
			if (m?.id) localById.set(m.id, m)
			if (m?.sendId) localById.set(m.sendId, m)
		}

		// ✅ 1) 先以 remote 为基础，逐条 merge：取双方更高 status；local tmp_ 字段补齐
		const merged: ChatMessage[] = remote.map(rm => {
			const lm =
				localById.get(rm.sendId ?? '') ||
				localById.get(rm.id ?? '') ||
				null
			if (!lm) return rm

			const remoteRank = statusRank(rm.status)
			const localRank = statusRank(lm.status)
			if (localRank > remoteRank) {
				return { ...rm, ...lm, status: lm.status }
			}
			if (remoteRank > localRank) {
				return {
					...rm,
					...(lm.fileMessage && !rm.fileMessage ? { fileMessage: lm.fileMessage } : {}),
					status: rm.status,
				}
			}
			// equal rank: remote text/payload wins; keep local status if set
			if (lm.status && lm.status !== rm.status) {
				return {
					...rm,
					...(lm.fileMessage && !rm.fileMessage ? { fileMessage: lm.fileMessage } : {}),
					status: lm.status,
				}
			}
			return {
				...rm,
				...(lm.fileMessage && !rm.fileMessage ? { fileMessage: lm.fileMessage } : {}),
			}
		})

		// Remote absorbed an optimistic file send — drop the live-file safety copy.
		for (const m of merged) {
			if (m?.sendId) liveFileMessagesRef.current.delete(m.sendId)
		}

		// ✅ 2) 把 local 里仍然存在但 remote 里没有的 tmp_ 消息追加回去（防止被冲掉）
		const remoteIdSet = new Set<string>()
		for (const m of remote) {
			if (m?.id) remoteIdSet.add(String(m.id))
			if (m?.sendId) remoteIdSet.add(String(m.sendId))
		}
		const localTempExtras = local.filter(m => {
			if (!m?.id || !isTempId(m.id)) return false
			if (remoteIdSet.has(m.id)) return false
			if (m.sendId && remoteIdSet.has(String(m.sendId))) return false
			return true
		})

		const nextCandidates = [...merged, ...localTempExtras]
			.slice()
			.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
		const next: ChatMessage[] = []
		const seenNext = new Set<string>()
		for (const m of nextCandidates) {
			const key = localKeyOf(m)
			if (key) {
				if (seenNext.has(key)) continue
				seenNext.add(key)
			}
			next.push(m)
		}

		const messageViewportSignature = (message: ChatMessage) => JSON.stringify({
			id: message.id,
			sendId: message.sendId,
			createdAt: message.createdAt,
			status: message.status,
			text: message.text,
			fileHash: message.fileMessage?.fragmentHash || message.fileMessage?.archiveName,
			voiceHash: message.voiceMessage?.fragmentHash,
		})
		const previous = messagesRef.current || []
		const previousSignatures = previous.map(messageViewportSignature)
		const nextSignatures = next.map(messageViewportSignature)
		const changed =
			previousSignatures.length !== nextSignatures.length ||
			previousSignatures.some((signature, index) => signature !== nextSignatures[index])
		if (!changed) return

		// Repair only bubbles that were not already on screen. Re-mirroring the
		// whole thread on every profile refresh re-fetched the encrypted index
		// once per historical call status (`phone:<session>:ringing|cancelled`).
		const previousSendIds = new Set(previous.map((message) => message.sendId).filter(Boolean))
		const fresh = next.filter((message) => message.sendId && !previousSendIds.has(message.sendId))
		if (fresh.length) backfillChatMessagesToHistory(chatData.address, fresh)

		// ✅ 3) 刷 UI
		// a write began while this read was running (or is running now): the read is older than the write and is dropped; it is asked again once the writers are done
		if (readIsStale(readVersion) || isChatWriting()) {
			deferWhileWriting('chat-reflash', () => setReflashTick((t) => t + 1))
			if (!isChatWriting()) setReflashTick((t) => t + 1)
			return
		}
		// Only pin after a real message change, and only when the user was
		// already at the bottom (or this is the first hydration). A profile
		// refresh must preserve a user's reading position.
		pendingInitialScrollRef.current = wasAtBottom
		messagesRef.current = next
		setMessages(next)
	}

	// ✅ 放在 Chat 组件内部，refs 声明处附近
	const didInitialScrollRef = useRef(false)     // 只允许“首次到底”执行一次
	const pendingInitialScrollRef = useRef(true)  // 用于 reflashdata 异步回来后也能触发一次

	const scrollToBottom = (mode: "auto" | "smooth" = "auto") => {
	const el = scrollRef.current
	
	if (!el) return
	// 直接到底（不依赖 scrollHeight - clientHeight）
	el.scrollTo({ top: el.scrollHeight, behavior: mode })
	// A scroll the page makes itself must not hide the header (back + call buttons).
	showCapsuleNow()
	}

	/**
	 * After the local user sends, the newest bubble must stay fully visible.
	 * A single smooth scroll is not enough: the composer changes height (file
	 * chip -> sent), image/video bubbles settle, and status rows appear after
	 * the first scroll, which pushed the last bubble under the input bar.
	 * While this hold is active, any layout change re-pins the scroller to the
	 * bottom. A real user scroll gesture (wheel / touchmove) releases it.
	 */
	const stickToBottomRef = useRef(false)
	const stickReleaseTimerRef = useRef<number | null>(null)
	/**
	 * Follow mode: a conversation opens pinned to its newest bubble and keeps following it
	 * while the content grows underneath (history restore after a cold start, media settling,
	 * new messages) until the user deliberately scrolls away. Without it the single initial
	 * pin ran against the short pre-hydration list, the thread then grew to thousands of px
	 * and the viewport stayed near the old offset. Released by a user gesture, re-armed when
	 * the user scrolls back to the very bottom (or sends).
	 */
	const followBottomRef = useRef(true)
	const releaseBottomPin = useCallback(() => {
		stickToBottomRef.current = false
		if (stickReleaseTimerRef.current !== null) {
			window.clearTimeout(stickReleaseTimerRef.current)
			stickReleaseTimerRef.current = null
		}
	}, [])
	const holdBottomPin = useCallback((ms = 6000) => {
		stickToBottomRef.current = true
		followBottomRef.current = true
		if (stickReleaseTimerRef.current !== null) window.clearTimeout(stickReleaseTimerRef.current)
		stickReleaseTimerRef.current = window.setTimeout(() => {
			stickToBottomRef.current = false
			stickReleaseTimerRef.current = null
		}, ms)
		const sc = scrollRef.current
		if (sc) sc.scrollTop = sc.scrollHeight
		showCapsuleNow()
	}, [showCapsuleNow])
	const [composerEl, setComposerEl] = useState<HTMLDivElement | null>(null)
	const [chatContentEl, setChatContentEl] = useState<HTMLDivElement | null>(null)
	// iOS keyboard: keep the header on screen; only the list and composer move.
	const [chatRootEl, setChatRootEl] = useState<HTMLDivElement | null>(null)
	const keyboardCovers = useVisualViewportFrame(chatRootEl)
	// The list got shorter under the keyboard: keep the newest bubble above the composer.
	useEffect(() => {
		const scroller = scrollRef.current
		if (!scroller || !followBottomRef.current) return
		const frame = requestAnimationFrame(() => {
			scroller.scrollTop = scroller.scrollHeight
			showCapsuleNow()
		})
		return () => cancelAnimationFrame(frame)
	}, [keyboardCovers, showCapsuleNow])

	useEffect(() => {
		const scroller = scrollRef.current
		if (!scroller || typeof ResizeObserver === 'undefined') return
		const frameHost = scroller.parentElement
		// Following the newest bubble is the page's own scroll, not the user's:
		// keep the header (back + call buttons) on screen. Without this, a new
		// message while pinned to the bottom slid the whole header away.
		const pinNow = () => {
			scroller.scrollTop = scroller.scrollHeight
			showCapsuleNow()
		}
		const observers: ResizeObserver[] = []
		if (composerEl) {
			let lastHeight = -1
			const composerObserver = new ResizeObserver(() => {
				const height = Math.ceil(composerEl.getBoundingClientRect().height)
				if (height === lastHeight) return
				// Measure against the old layout before the spacer follows the
				// new composer height: were we pinned to the newest bubble?
				// Opening a conversation can leave the viewport a few px short of the
				// very end (fractional heights, spacer settling) — be tolerant so
				// attaching a file chip still lifts the newest bubble above the bar.
				const wasAtBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 48
				lastHeight = height
				frameHost?.style.setProperty('--chat-composer-h', `${height}px`)
				if (stickToBottomRef.current || wasAtBottom) pinNow()
			})
			composerObserver.observe(composerEl)
			observers.push(composerObserver)
		}
		if (chatContentEl) {
			const contentObserver = new ResizeObserver(() => {
				if (stickToBottomRef.current || followBottomRef.current) pinNow()
			})
			contentObserver.observe(chatContentEl)
			observers.push(contentObserver)
		}
		// Only a truly-at-the-bottom viewport re-arms follow mode; a user gesture disarms it.
		const settleFollow = () => {
			if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 8) {
				followBottomRef.current = true
			}
		}
		let wheelSettleTimer: number | null = null
		const onUserGesture = () => {
			releaseBottomPin()
			followBottomRef.current = false
		}
		const onWheel = () => {
			onUserGesture()
			if (wheelSettleTimer !== null) window.clearTimeout(wheelSettleTimer)
			wheelSettleTimer = window.setTimeout(settleFollow, 160)
		}
		const onTouchEnd = () => { requestAnimationFrame(settleFollow) }
		scroller.addEventListener('wheel', onWheel, { passive: true })
		scroller.addEventListener('touchmove', onUserGesture, { passive: true })
		scroller.addEventListener('touchend', onTouchEnd, { passive: true })
		scroller.addEventListener('scroll', settleFollow, { passive: true })
		return () => {
			for (const observer of observers) observer.disconnect()
			if (wheelSettleTimer !== null) window.clearTimeout(wheelSettleTimer)
			scroller.removeEventListener('wheel', onWheel)
			scroller.removeEventListener('touchmove', onUserGesture)
			scroller.removeEventListener('touchend', onTouchEnd)
			scroller.removeEventListener('scroll', settleFollow)
		}
	}, [composerEl, chatContentEl, releaseBottomPin, showCapsuleNow])

	useEffect(() => () => {
		if (stickReleaseTimerRef.current !== null) window.clearTimeout(stickReleaseTimerRef.current)
	}, [])

	// ✅ 1) 首次进入：用 useLayoutEffect，避免初次渲染闪烁
	useLayoutEffect(() => {
		if (didInitialScrollRef.current) return

		requestAnimationFrame(() => {
			scrollToBottom("auto")
			showCapsuleNow()
			didInitialScrollRef.current = true
			// 这里不要 pendingInitialScrollRef.current = false
			// 让 pending 那个 effect 负责“最终一次的清 unread”
		})
	}, [showCapsuleNow])

	/** 菜单与定位相关常量：菜单估算高度、间距、底部输入栏预留 */
	const MENU_EST_H = 150
	const MENU_GAP = 8
	const BOTTOM_RESERVED = 132

	function commitReactionUI(m: ChatMessage, el: HTMLElement, isMe: boolean) {
		const r = el.getBoundingClientRect()
		// iOS 风格：菜单宽度适中，可横向滚动显示更多
		const menuWidth = Math.min(280, window.innerWidth - 24)
		const x = clamp(r.left + r.width / 2 - menuWidth / 2, 12, window.innerWidth - menuWidth - 12)
		// 放在气泡上方，留出小间隙
		const y = clamp(r.top - 48, 12, window.innerHeight - 120)
		setReactionUI({
			open: true,
			messageId: m.sendId ?? m.id ?? '',
			x,
			y,
			placement: "top",
			rect: { top: r.top, left: r.left, width: r.width, height: r.height, bottom: r.bottom },
			isMe,
			text: m.text || '',
			hasCard: !!m.paymentCard,
			createdAt: m.createdAt,
		})
	}

	function openReactionBarForElement(m: ChatMessage, el: HTMLElement, isMe: boolean) {
		// The menu deliberately scrolls the thread; follow mode must not yank it back down.
		releaseBottomPin()
		followBottomRef.current = false
		const scroller = scrollRef.current
		const vh = typeof window !== 'undefined' ? window.innerHeight : 667
		const safeBottom = vh - BOTTOM_RESERVED
		const r0 = el.getBoundingClientRect()
		// 菜单显示在气泡下方，需要的底部边界
		const menuBottom = r0.bottom + MENU_GAP + MENU_EST_H
		const overflow = menuBottom - safeBottom

		// 不会被遮挡：直接显示
		if (overflow <= 0 || !scroller) {
			commitReactionUI(m, el, isMe)
			return
		}

		const maxScroll = scroller.scrollHeight - scroller.clientHeight
		const canScrollMore = Math.max(0, maxScroll - scroller.scrollTop)

		if (overflow <= canScrollMore) {
			// 还能继续向上滚动：滚动到位后再显示
			scroller.scrollTop = scroller.scrollTop + overflow
			requestAnimationFrame(() => commitReactionUI(m, el, isMe))
			return
		}

		// 无法继续滚动（如最新一条）：增加底部额外空间，再滚动上提
		const extra = overflow - canScrollMore + 24
		setMenuBottomSpacer(prev => Math.max(prev, extra))
		requestAnimationFrame(() => {
			const sc = scrollRef.current
			if (sc) {
				const newMax = sc.scrollHeight - sc.clientHeight
				sc.scrollTop = Math.min(newMax, sc.scrollTop + overflow)
			}
			requestAnimationFrame(() => commitReactionUI(m, el, isMe))
		})
	}

		function closeReactionBar() {
		setReactionUI(prev => ({ ...prev, open: false, messageId: undefined }))
		setMenuBottomSpacer(0)
	}

	/** Copy Text：复制被长按消息的文本 */
	function handleCopyMessageText() {
		const t = reactionUI.text || ''
		if (t) {
			try { navigator.clipboard.writeText(t) } catch { /* ignore */ }
		}
		closeReactionBar()
	}

	/** Reply：以被长按消息为引用，聚焦输入框 */
	function handleReplyToMessage() {
		const id = reactionUI.messageId
		const t = reactionUI.text || ''
		if (id) {
			setReplyTo({ id, text: t, from: reactionUI.isMe ? 'me' : 'them' })
			requestAnimationFrame(() => inputRef.current?.focus())
		}
		closeReactionBar()
	}

	/** Delete：本地删除该消息（及其 reaction 引用），并落盘 */
	async function handleDeleteMessage() {
		const id = reactionUI.messageId
		closeReactionBar()
		if (!id) return
		const next: ChatMessage[] = (messagesRef.current || []).filter(m => {
			const mid = m.sendId ?? m.id ?? ''
			if (mid === id) return false
			// 同时删除指向该消息的 reaction / reply
			if (m.reply?.messageId === id) return false
			return true
		})
		messagesRef.current = next
		setMessages(next)
		chatData.messages = next
		await storageData()
	}

		/** the recipient's PGP armor for a send. The chat copy may lack it (the shell read-back strips it), so it is taken from AddressPGP here.
	 * A missing or invalid key is logged with a fixed code and shown as an error; the send then fails. Nothing is dropped silently. */
	async function recipientArmorForSend(): Promise<string> {
		const keyed = await resolveRecipientForSend(chatData, lookupRecipientRecord)
		if (keyed.ok) return keyed.publicArmored
		console.warn(`[chat] send blocked: ${keyed.code}`)
		setChatError(chatHeldBannerText(keyed.code))
		return ''
	}

/** 发送 reaction：带 reply 指针的消息，对方可根据 messageId 找到原消息并显示 icon */
	async function sendReaction(targetMessageId: string, reactionKey: string) {
		closeReactionBar()
		if (!profiles?.length) return
		const tempId = `tmp_reaction_${Date.now()}_${Math.random().toString(16).slice(2)}`
		const now = Date.now()
		const payload: ChatMessage = {
			id: tempId,
			from: 'me',
			text: '',
			createdAt: now,
			status: 'sending',
			reply: { messageId: targetMessageId, reactionKey },
		}
		{
			const next: ChatMessage[] = [...(messagesRef.current || []), payload]
			messagesRef.current = next
			setMessages(next)
		}
		if (!(await waitNodesForAction(SEND_ACTION_WAIT_MS))) {
			const next = (messagesRef.current || []).map(m =>
				m.id === tempId ? { ...m, status: 'failed' as const, sendError: 'identity_not_ready' } : m
			)
			messagesRef.current = next
			setMessages(next)
			chatData.messages = next
			await storageData()
			return
		}
		let ok = false
		try {
			ok = await sendChatToRecipient(JSON.stringify(payload), { onNotDelivered: () => undefined })
		} catch {
			ok = false
		}
		const next: ChatMessage[] = (messagesRef.current || []).map(m =>
			m.id === tempId ? { ...m, status: settleSendStatus(tempId, JSON.stringify(payload), ok), sendError: ok ? undefined : lastSendCodeRef.current, sendFingerprint: lastSendHeldRef.current?.fingerprint } : m
		)
		messagesRef.current = next
		setMessages(next)
		chatData.messages = next
		await storageData()
	}

	/** 发送方取消 Payment Request：发送一条 reply 指向该卡片的 paymentRequestCancel 消息；完成后才把消息加入列表并显示 decline 信息 */
	async function sendPaymentRequestCancel(targetSendId: string) {
		if (!profiles?.length) return
		setDeclineLoadingForSendId(targetSendId)
		const now = Date.now()
		const payload: ChatMessage = {
			id: `tmp_cancel_pr_${now}_${Math.random().toString(16).slice(2)}`,
			from: 'me',
			text: '',
			createdAt: now,
			status: 'sent',
			reply: { messageId: targetSendId, replyType: 'paymentRequestCancel' },
		}
		try {
			// not queued (the user may have left, or the other side may have accepted meanwhile): wait for the start, then ask to try again
			if (!(await waitNodesForAction(SEND_ACTION_WAIT_MS))) {
				setChatError('Not sent yet. Please try again shortly.')
				return
			}
			// a held cancel stays on the chat as a message with the held status and its retry, not a banner only.
			const cancelWire = JSON.stringify(payload)
			const ok = await sendChatToRecipient(cancelWire, { onNotDelivered: (code) => { if (!isHeldRouteCode(code)) setChatError(chatHeldBannerText(code)) } }) // a held cancel is a message bubble; any other refusal has no bubble
			const cancelStatus = settleSendStatus(String(payload.id), cancelWire, ok)
			if (ok || isHeldRouteCode(lastSendCodeRef.current)) {
				const held: ChatMessage = { ...payload, status: cancelStatus, sendError: ok ? undefined : lastSendCodeRef.current, sendFingerprint: lastSendHeldRef.current?.fingerprint }
				const next: ChatMessage[] = [...(messagesRef.current || []), held]
				messagesRef.current = next
				setMessages(next)
				chatData.messages = next
				await storageData()
			}
		} finally {
			setDeclineLoadingForSendId(null)
		}
	}

	/** 执行 Payment Request 的 USDC 转账（与 PayScreen BeamioTransfer workflow 一致）。使用显式参数 currency/currencyAmount/usdcAmount。 */
	async function executePaymentRequestTransfer(
		prSendId: string,
		usdcAmountNum: number,
		toAddress: string,
		originalCurrency: ICurrency,
		originalCurrencyAmount: string
	) {
		if (!profiles?.length || !toAddress) {
			setPayTransferError('Missing profile or chat')
			return
		}
		const paidReceiptArmor = await recipientArmorForSend()
		if (!paidReceiptArmor) {
			setPayTransferError(chatHeldBannerText('recipient_key_unavailable'))
			return
		}
		setPayTransferLoading(prSendId)
		setPayTransferError(null)
		const usdcAmountStr = usdcAmountNum > 0 ? usdcAmountNum.toFixed(6) : '0'
		const params = new URLSearchParams({
			amount: usdcAmountStr,
			usdcAmount: usdcAmountStr,
			currency: originalCurrency,
			currencyAmount: originalCurrencyAmount,
			toAddress,
			note: '',
		}).toString()
		const requestEndpoint = `${aptEndpoint}/api/BeamioTransfer?${params}`
		try {
			const response = await fetch(requestEndpoint, { method: 'GET' })
			if (response.status !== 402) {
				setPayTransferError('Transfer request failed')
				setPayTransferLoading(null)
				return
			}
			const { accepts } = await response.json().catch(() => ({}))
			const message = Array.isArray(accepts) ? accepts[0] : null
			if (!message?.payTo || message.maxAmountRequired == null) {
				setPayTransferError('Invalid payment challenge')
				setPayTransferLoading(null)
				return
			}
			const pay = BigInt(Number(message.maxAmountRequired).toFixed(0))
			const paymentHeader = await AuthorizationSign(pay, message.payTo).catch(() => '')
			if (!paymentHeader) {
				setPayTransferError(tu('sign_failed'))
				setPayTransferLoading(null)
				return
			}
			const secondResponse = await fetch(message.data?.reqUrl ?? requestEndpoint, {
				method: 'GET',
				headers: { 'X-PAYMENT': paymentHeader, 'Access-Control-Expose-Headers': 'X-PAYMENT-RESPONSE' },
				// @ts-ignore
				__is402Retry: true,
			})
			const body = await secondResponse.json().catch(() => ({}))
			if (!secondResponse.ok || !body?.USDC_tx) {
				setPayTransferError(body?.error || 'Transfer failed')
				setPayTransferLoading(null)
				return
			}
			const txHash = body.USDC_tx
			const now = Date.now()
			const tempId = `tmp_paid_pr_${now}_${Math.random().toString(16).slice(2)}`
			const payload: ChatMessage = {
				id: tempId,
				from: 'me',
				text: '',
				createdAt: now,
				status: 'sent',
				reply: { messageId: prSendId, replyType: 'paymentRequestPaid', paymentHash: txHash },
			}
			const next: ChatMessage[] = [...(messagesRef.current || []), payload]
			messagesRef.current = next
			setMessages(next)
			chatData.messages = next
			if (allNodes?.length) {
				// the receipt is sent under the trust rule; a held receipt keeps its message with the held status and its retry.
				const paidWire = JSON.stringify(payload)
				let paidOk = false
				try {
					paidOk = await sendChatToRecipient(paidWire, { onNotDelivered: (code) => { if (!isHeldRouteCode(code)) setChatError(chatHeldBannerText(code)) } }) // a held receipt is a message bubble; any other refusal has no bubble
				} catch (_) {}
				const paidStatus = settleSendStatus(tempId, paidWire, paidOk)
				const withPaid = (messagesRef.current || []).map(m => (m.id === tempId ? { ...m, status: paidStatus, sendError: paidOk ? undefined : lastSendCodeRef.current, sendFingerprint: lastSendHeldRef.current?.fingerprint } : m))
				messagesRef.current = withPaid
				setMessages(withPaid)
				chatData.messages = withPaid
			}
			await storageData()
			setPayConfirmForSendId(null)
		} catch (e) {
			setPayTransferError((e as Error)?.message || 'Transfer failed')
		} finally {
			setPayTransferLoading(null)
		}
	}

	type paymentCard = {
		amount: number
		token: ICurrency
		approx: string
		title: string
		timeStamp: number
	}

	useEffect(() => {
		messagesRef.current = messages
	}, [messages])

	useLayoutEffect(() => {
		if (!chatRouteVisible) return
		setShowFooter(voiceCallState === 'outgoing' && voiceCallMinimized)
		return () => setShowFooter(true)
	}, [chatRouteVisible, setShowFooter, voiceCallMinimized, voiceCallState])

	const statusRank = (s?: ChatMessage["status"]) => {
	if (s === "delivered") return 4
	if (s === "sent") return 3
	if (s === "failed") return 3
	if (s === "sending") return 2
	return 1 // undefined / 其它
	}

	const isTempId = (id: string) => /^tmp_/i.test(id || "")


	useEffect(() => {
		// ✅ 如果这次 profiles 变化来自本组件 storageData()，跳过一次 reflashdata
		if (skipNextReflashdataRef.current) {
			skipNextReflashdataRef.current = false
			return
		}

		// no re-read of the stored copy while a chat write is in progress; the requests are merged and one runs when the last writer has released
		if (isChatWriting()) {
			deferWhileWriting('chat-reflash', () => setReflashTick((t) => t + 1))
			return
		}

		if (runningRef.current) return
		runningRef.current = true

		;(async () => {
			try {
			await reflashdata()
			} finally {
			runningRef.current = false
			}
		})()
	}, [profiles, reflashTick])



	// textarea 自适应高度
	useEffect(() => {
		const el = inputRef.current
		if (!el) return
		el.style.height = "0px"
		const next = Math.min(140, Math.max(44, el.scrollHeight))
		el.style.height = `${next}px`
	}, [text])

	const forceClearUnread = () => {
		// A hidden instance (another thread is on screen) never clears unread, even on a late scroll or message.
		if (hiddenInstanceRef.current) return
		const ps = Array.isArray(profiles) ? profiles : []
		if (ps.length === 0 || !chatData?.address) return

		const addr = chatData.address.toLowerCase()
		const now = Date.now()

		// ✅ 先判断：当前 unread 是否真的 > 0，不需要清就直接退出
		const p0 = ps[0]
		const chats0: chatData[] = Array.isArray(p0?.chats) ? p0.chats : []
		const idx0 = chats0.findIndex(c => c.address?.toLowerCase() === addr)
		const cur = idx0 >= 0 ? chats0[idx0] : null
		if (!cur || Number(cur.unreadCount || 0) <= 0) return

		// ✅ 1) React state
		setProfiles(prev => {
			if (!prev?.length) return prev
			const p = prev[0]
			const chats = Array.isArray(p.chats) ? p.chats : []
			const idx = chats.findIndex(c => c.address?.toLowerCase() === addr)
			if (idx < 0) return prev

			const nextChats = chats.slice()
			const old = nextChats[idx]
			nextChats[idx] = {
			...old,
			unreadCount: 0,
			lastReadTs: Math.max(Number(old?.lastReadTs || 0), now)
			}

			const next = prev.slice()
			next[0] = { ...p, chats: nextChats }
			return next
		})

		// ✅ 2) CoNET_Data snapshot（让 storeSystemData 写到最新）
		const temp = CoNET_Data
		if (temp) {
			const nextChats = chats0.slice()
			const old = nextChats[idx0]
			nextChats[idx0] = {
			...old,
			unreadCount: 0,
			lastReadTs: Math.max(Number(old?.lastReadTs || 0), now)
			}
			const nextProfiles = ps.slice()
			nextProfiles[0] = { ...p0, chats: nextChats }
			temp.profiles = nextProfiles
			setCoNET_Data(temp)
		}

		void storeSystemData()
	}

	type UrlKind = "cashcode" | "paymentlink" | "beamio" | "url"

	const isUrl = (input: string): UrlKind | undefined => {
		if (!input || typeof input !== "string") return
	  
		let searchParams: URLSearchParams
	  
		try {
		  // 尝试作为完整 URL 解析
		  const u = new URL(input)
		  searchParams = u.searchParams
		} catch {
		  // 再尝试作为 query string 解析
		  try {
			searchParams = new URLSearchParams(input)
		  } catch {
			// 两种都失败 → 非 URL
			return
		  }
		}
	  
		const code = searchParams.get("code") || ""
		const secureCode =
		  searchParams.get("secureCode") ||""
		const cashcode = searchParams.get("cashcode") || ""
		const beamio = searchParams.get("beamio") || ""
	  
		if (beamio) return "beamio"
		if (secureCode || cashcode) return "cashcode"
		if (code) return "paymentlink"
	  
		// 是 URL，但不属于你关心的类型
		return "url"
	  }

	 


	const clearChatInput = () => {
		suppressImeEchoRef.current = true
		imeComposingRef.current = false
		if (suppressImeEchoTimerRef.current != null) {
			window.clearTimeout(suppressImeEchoTimerRef.current)
			suppressImeEchoTimerRef.current = null
		}
		const el = inputRef.current
		if (el) {
			try {
				el.blur()
			} catch {
				/* ignore */
			}
			el.value = ""
		}
		flushSync(() => setText(""))
		// Destroy the composing IME session: controlled value="" alone cannot undo DOM writes from compositionend.
		flushSync(() => setInputSession(s => s + 1))
		queueMicrotask(() => {
			flushSync(() => setText(""))
			if (inputRef.current) inputRef.current.value = ""
		})
		// CJK IME on iOS/Android WebView often emits late input/compositionend (100–300ms).
		suppressImeEchoTimerRef.current = window.setTimeout(() => {
			flushSync(() => setText(""))
			if (inputRef.current) inputRef.current.value = ""
			suppressImeEchoRef.current = false
			suppressImeEchoTimerRef.current = null
		}, 400)
	}

	/** the page's pieces for chatMediaSend.ts, fixed to the conversation of the click */
	const mediaSendContext = (releaseDraft: (jobId: string) => void): MediaSendContext<ChatMessage> => conversationMediaContext<ChatMessage>({
		wallet: String(profiles?.[0]?.keyID || ''),
		peer: String(chatData?.address || ''),
		queueRef: sendQueueRef,
		shownPeer: () => String(chatDataRef.current?.address || ''),
		messagesRef,
		applyMessages: (next) => {
			messagesRef.current = next
			setMessages(next)
			chatData.messages = next
		},
		persistOutgoing: (id) => persistOutgoing(id),
		markSendPersistFailed: (id) => markSendPersistFailed(id),
		deliverTextRef,
		releaseDraft,
	})

	// the file-draft send gate (chatFileDraftSend.ts): one send at a time, waits for the shell nodes up to SEND_ACTION_WAIT_MS with a visible waiting flag,
	// and is abandoned when the account or the peer changes or the screen unmounts. The callbacks read the latest render through refs.
	const fileJobsRef = useRef(fileJobs)
	fileJobsRef.current = fileJobs
	const fileDraftDispatchRef = useRef<(drafts: ChatFileJob[]) => Promise<void>>(async () => {})
	const fileDraftGateRef = useRef<FileDraftSendGate<ChatFileJob> | null>(null)
	if (!fileDraftGateRef.current) {
		fileDraftGateRef.current = createFileDraftSendGate<ChatFileJob>({
			readReadyDrafts: () => fileJobsRef.current.filter(job => job.status === 'ready' && !!job.manifest),
			onTimeout: () => setFileError('Not sent yet. Please try again shortly.'),
			dispatch: drafts => fileDraftDispatchRef.current(drafts),
		})
	}
	// a session switch, an account switch or leaving the screen abandons a send that is still waiting: its result is discarded, the drafts stay ready
	useEffect(() => {
		fileDraftGateRef.current?.invalidate()
	}, [draftWallet, draftPeer, toAddress, walletEoa])
	useEffect(() => () => {
		fileDraftGateRef.current?.invalidate()
	}, [])
	// the chat's crypto actions switched off (the send button is disabled): a send that still waits is abandoned, its drafts stay ready.
	// Switching back on does not send anything.
	useEffect(() => {
		if (!chatCryptoActionsOn) fileDraftGateRef.current?.invalidate()
	}, [chatCryptoActionsOn])
	fileDraftDispatchRef.current = async (ready: ChatFileJob[]) => {
		// built and handed over with no await in between: every ready job is claimed in this same step (a second tap finds nothing left)
		const jobs = ready.map((job, index) => {
			const now = Date.now() + index
			const sendId = crypto.randomUUID()
			const message: ChatMessage = {
				id: `tmp_${now}_${Math.random().toString(16).slice(2)}`,
				sendId,
				from: 'me',
				text: '',
				createdAt: now,
				status: 'sending',
				fileMessage: job.manifest,
			}
			// a held file keeps its message with the held status and its retry, not a banner only.
			const fileWire = JSON.stringify({
				sendId, from: 'me', text: '', createdAt: now, fileMessage: job.manifest,
			})
			return { jobId: job.id, sendId, createdAt: now, wire: fileWire, message }
		})
		const outcome = await sendMediaJobs(jobs, mediaSendContext((jobId) => {
			const message = jobs.find((j) => j.jobId === jobId)?.message
			if (message?.sendId) liveFileMessagesRef.current.set(message.sendId, message)
			// the message holds the file from here on (shown, stored, retried under this sendId): its draft job is released
			setFileJobs(previous => {
				const removed = previous.find(item => item.id === jobId)
				if (removed?.thumbnailUrl) URL.revokeObjectURL(removed.thumbnailUrl)
				return previous.filter(item => item.id !== jobId)
			})
		}))
		if (outcome.notAccepted.length) setFileError(tu('chat.send.not_saved'))
		for (const job of jobs) {
			const settled = (messagesRef.current || []).find(message => message.id === job.message.id)
			if (settled?.sendId) liveFileMessagesRef.current.set(settled.sendId, settled)
		}
	}
	const sendFileDrafts = useCallback(async () => {
		if (!privateKey && !isShellContext()) return
		// the waiting flag is written to this conversation's drafts (setFileJobs is bound to them), so it is cleared here even after a switch
		const setWaiting = (ids: string[], waiting: boolean) => setFileJobs(previous => previous.map(job => ids.includes(job.id) ? { ...job, sendWaiting: waiting } : job))
		await fileDraftGateRef.current?.send(() => waitNodesForAction(SEND_ACTION_WAIT_MS), setWaiting)
	}, [privateKey, setFileJobs])

	async function send() {
		const temp = CoNET_Data
		if (!temp || !profiles?.length) return
		if (!toAddress || !hasRoute) return

		// Prefer DOM value so in-progress IME composition is included when user taps Send.
		const t = (inputRef.current?.value ?? text).trim()
		if (!t) {
			await sendFileDrafts()
			return
		}

		const nowGuard = Date.now()
		const prev = lastSentGuardRef.current
		if (prev.text === t && nowGuard - prev.at < 900) return
		lastSentGuardRef.current = { text: t, at: nowGuard }

		// the text becomes a queue item (its own document per sendId) and is written at once; the input is cleared, and the send accepted, only after it has landed, and nothing is sent when
		// it did not. The sendId was made when the draft was created and stays the same. Without a queue (account or key not ready) nothing is accepted: the input keeps its text (acceptOutgoingText).
		const sendQueue = sendQueueRef.current
		const begun = await acceptOutgoingText({
			autosaver: draftAutosaverRef.current,
			queueReady: !!sendQueue,
			currentText: t,
			clearInput: () => {
				// what was typed while the message was being written stays in the input
				const rest = inputAfterAccept(inputRef.current?.value ?? t, t)
				if (rest === '') clearChatInput()
				else if (rest !== null) { if (inputRef.current) inputRef.current.value = rest; setText(rest); draftAutosaverRef.current?.onInput(rest) }
			},
			onNotSaved: () => { lastSentGuardRef.current = { text: '', at: 0 }; setChatError(tu('chat.send.not_saved')) },
		})
		if (!begun.ok) return
		const sendId: string = begun.sendId // the queue item's sendId (a plain string)
		// a tap is a user event: the wall-clock limits of earlier sends that are due run now, and the queue is kicked once (wallClockLimit.ts)
		wakeWallClockLimitsNow(() => sendQueueRef.current?.kick('manual'))

		const mode = isUrl(t)
		void mode


		const tempId = `tmp_${Date.now()}_${Math.random().toString(16).slice(2)}`
		const now = Date.now()

		// 引用回复：发送方视角 from 取反（我引用对方=them，引用自己=me）；接收方解析时同样取反还原
		const quoteForSend = replyTo
			? { id: replyTo.id, text: (replyTo.text || '').slice(0, 240), from: (replyTo.from === 'me' ? 'me' : 'them') as 'me' | 'them' }
			: undefined

		// ✅ 1) 先插入 sending（同步构造 next），带 sendId 供对方 reply 时引用
		const pendingMsg: ChatMessage = {
			id: tempId,
			sendId,
			from: "me",
			text: t,
			createdAt: now,
			sendAttemptAt: now,
			status: "sending",
			...(quoteForSend ? { quote: quoteForSend } : {}),
		}

		{
			const next: ChatMessage[] = [...(messagesRef.current || []), pendingMsg]
			messagesRef.current = next
			setMessages(next)
			// the message is stored in the `sending` state BEFORE it goes out (local first, then the network): the write starts at once and the send below waits for it
			chatData.messages = next
			storedSendingRef.current = persistOutgoing(tempId)
		}

		// ✅ 3) 发送：统一发 JSON 包，带 sendId，对方据此可 reply
		const payload = { sendId, from: 'me' as const, text: t, createdAt: now, ...(quoteForSend ? { quote: quoteForSend } : {}) }
		// the `sending` record must be on disk before anything leaves the device (outgoingSend.ts). A write that failed: no network request at all, the message becomes
		// failed (persist_failed) with Retry, and the lock is already released.
		const firstAttempt = async (_queueItem?: QueueItem): Promise<AttemptResult> => {
			let result: AttemptResult = { kind: 'failed' }
			const outcome = await sendWithRecord({
				record: storedSendingRef.current,
				inFlightId: tempId,
				onPersistFailed: () => {
					setReplyTo(null)
					markSendPersistFailed(tempId)
				},
				deliver: async () => {
					// ✅ 2) entry pool（sendMessage 内部挑选健康节点并重试）
					if (!allNodes?.length) {
						if (isShellContext()) {
							setReplyTo(null) // the send is accepted (it waits for the chat start): the quote draft is cleared
							// send re-check: no nodes means the shell chat start has not finished (identityPublic was not ready when it ran).
							// Never a local refusal: the message stays "sending", one start is asked for (single flight), and it goes out by itself once the nodes
							// arrive (effect on allNodes). Only after the 180 s window is it shown as not sent with a tap to retry; the text is kept.
							waitSendForNodes(tempId, JSON.stringify(payload), now)
							result = { kind: 'waiting' } // the wait owns this message now (the nodes arriving deliver it, its end settles the queue item); the queue ticks it like a failure and every tick finds the wait still live
							return
						}
						const next: ChatMessage[] = (messagesRef.current || []).map(m =>
						m.id === tempId ? { ...m, status: "failed" as const, sendError: failureCodeOf(lastSendCodeRef.current) } : m
						)
						messagesRef.current = next
						setMessages(next)

						chatData.messages = next
						await storageData()
						return
					}
					// 发送后清除引用草稿（只在发送真正开始之后，和原来一样）
					setReplyTo(null)
					result = await deliverText(tempId, JSON.stringify(payload), now)
				},
			})
			return outcome === 'persist_failed' ? { kind: 'failed' } : result
		}
		// the `sending` record must be on disk before anything leaves the device (outgoingSend.ts). A write that failed: no network request at all, the message becomes
		// failed (persist_failed) with Retry, and the lock is already released.
		// the first attempt runs as the item's inline attempt in the queue: the item stays queued until the receipt for it was seen and the sent state is on disk.
		if (sendQueue) await sendQueue.run(sendId, firstAttempt, { inline: true })
		else await firstAttempt()
	}

	/**
	 * "Failed · Tap to retry": a failed text message is sent again from its original text through the full new-send path (deliverText: a new recipient lookup, chain id
	 * check and encryption); it keeps its sendId and time, so a copy that did get through is not doubled on the other side. Anything that cannot be sent again as it is (a reply, a payment card)
	 * stays as it is: a failed bubble is never removed or turned back into input text.
	 */
	/** The attempt that sends a failed text message again (null for what cannot be rebuilt as a text wire). The retry button and the automatic resume run this same attempt. */
	function retryAttemptFor(m: ChatMessage, opts?: { automatic?: boolean }): ((item?: QueueItem) => Promise<AttemptResult>) | null {
		const id = m.id as string
		// a file or voice message is sent again from the payload stored with its queue item (same sendId, same stored armor)
		const plan = bubbleRetryPlan(m, m.sendId ? sendQueueRef.current?.wireOf(m.sendId) : undefined)
		if (plan.kind !== 'resend') return null
		const t0 = Date.now()
		return async (_queueItem?: QueueItem): Promise<AttemptResult> => {
			let result: AttemptResult = { kind: 'failed' }
			// the same rule as a first send: the `sending` record is on disk before the request goes out; a failed write sends nothing and leaves the message failed with Retry
			const outcome = await retryWithRecord({
				// Retry rule: only the manual Retry tap shows `sending` again; an automatic retry keeps the red failed state until its record is on disk
				markSending: opts?.automatic ? undefined : () => {
					const sending = markSendingById(messagesRef.current, id, t0)
					messagesRef.current = sending
					setMessages(sending)
					chatData.messages = sending
				},
				persist: () => persistOutgoing(id),
				inFlightId: id,
				onPersistFailed: () => markSendPersistFailed(id),
				deliver: async () => {
					if (!allNodesRef.current?.length) {
						if (isShellContext()) {
							// the shell chat start has not finished: the message waits for the nodes exactly like a first send (180 s, then failed again)
							waitSendForNodes(id, plan.wire, t0)
							result = { kind: 'waiting' }
							return
						}
						const failed: ChatMessage[] = (messagesRef.current || []).map(x => (x.id === id ? { ...x, status: 'failed' as const, sendError: failureCodeOf(lastSendCodeRef.current) } : x))
						messagesRef.current = failed
						setMessages(failed)
						chatData.messages = failed
						await storageData()
						return
					}
					result = await deliverText(id, plan.wire, t0)
				},
			})
			return outcome === 'persist_failed' ? { kind: 'failed' } : result
		}
	}

	async function retryFailedSend(m: ChatMessage): Promise<AttemptResult | 'skipped' | void> {
		wakeWallClockLimitsNow(() => sendQueueRef.current?.kick('manual')) // a Retry tap is a user event (wallClockLimit.ts)
		return tapFailedBubble({
			sendId: m.sendId,
			attempt: retryAttemptFor(m),
			queue: sendQueueRef.current,
			tellKept: () => noteOnBubble(m.id as string, tu(m.fileMessage || m.voiceMessage ? 'chat.send.queue_unreadable' : 'chat.send.cannot_resend')),
		})
	}

	/** messages waiting for the entry nodes (shell, the native chat start not finished): nodeWait.ts. Memory only; a kill leaves none and the stored message is retried by the resume. */
	const deliverTextRef = useRef<(tempId: string, wire: string, t0: number) => Promise<AttemptResult>>(async () => ({ kind: 'failed' }))
	const nodeWaiterRef = useRef<NodeWaiter | null>(null)
	if (nodeWaiterRef.current === null) {
		nodeWaiterRef.current = createNodeWaiter({
			windowMs: SEND_NODE_WAIT_WINDOW_MS,
			reaskMs: SEND_NODE_WAIT_REASK_MS,
			setTimer: (fn, ms) => window.setTimeout(fn, ms),
			clearTimer: (h) => window.clearTimeout(h as number),
			nodesReady: () => !!allNodesRef.current?.length,
			askStart: () => askShellChatStartForSend(),
			// the send goes through the queue's claim for a queued item: a heartbeat or back-off attempt for the same sendId cannot run at the same moment (single flight), so no double POST
			deliver: (id, wire, t0) => {
				const sid = (messagesRef.current || []).find((x) => x.id === id)?.sendId
				const q = sendQueueRef.current
				if (sid && q?.has(sid)) return q.run(sid, () => deliverTextRef.current(id, wire, t0))
				return deliverTextRef.current(id, wire, t0)
			},
			onExpire: (tempId, t0) => {
				// the window is used up: not sent, tap to retry, the content stays (a retryable state, not a final failure)
				const next: ChatMessage[] = (messagesRef.current || []).map(m =>
					m.id === tempId ? { ...m, status: 'failed' as const, sendError: 'identity_not_ready' } : m)
				messagesRef.current = next
				setMessages(next)
				chatData.messages = next
				void storageData()
				{ const sid = next.find(x => x.id === tempId)?.sendId; if (sid) void sendQueueRef.current?.settle(sid, { kind: 'failed' }) } // the wait is over: the queue item is retried (back-off, heartbeat)
			},
		})
	}
	function waitSendForNodes(tempId: string, wire: string, t0: number) {
		nodeWaiterRef.current?.wait(tempId, wire, t0)
	}
	useEffect(() => () => {
		nodeWaiterRef.current?.dispose()
		nodeWaiterRef.current = null
	}, [])
	// the nodes arrived (the chat start finished): the waiting sends go out, no second tap
	useEffect(() => {
		if (!allNodes?.length) return
		nodeWaiterRef.current?.nodesArrived()
	}, [allNodes])

	async function deliverText(tempId: string, wire: string, t0: number): Promise<AttemptResult> {
		const result = await deliverTextInner(tempId, wire, t0)
		// the queue item of this message follows the outcome (idempotent: the attempt that called this settles it again with the same result)
		const sid = (messagesRef.current || []).find(x => x.id === tempId)?.sendId
		if (sid) void sendQueueRef.current?.settle(sid, result)
		// an accepted send (sendStatus rule): the notice under this bubble is cleared
		if (result.kind === 'sent') clearBubbleNote(tempId)
		return result
	}

	async function deliverTextInner(tempId: string, wire: string, t0: number): Promise<AttemptResult> {
		let ok = false
		let receipt: SendReceipt | null = null
		// the POST may have reached a node with no clear answer: the attempt is UNKNOWN (red, Retry only; the queue never posts it automatically)
		// the armor of this sendId: stored by the first attempt before the request leaves, posted again by every retry (never encrypted a second time)
		// the sendId comes from the message row and, when the row is not found by this temp id (the list was rebuilt meanwhile), from the wire itself; the armor context reads the item's own document when it has no slot
		// (sendArmorContext.ts). A document that cannot be read holds the attempt back: it is counted, nothing is sent (a send without the context would be a second ciphertext).
		let sendIdOfThis: string | null = null
		let armorCtx: SendArmorContext | undefined
		let armorUnreadable = false
		try {
			const got = await armorContextFor({ rowSendId: (messagesRef.current || []).find(x => x.id === tempId)?.sendId, wire, queue: sendQueueRef.current })
			sendIdOfThis = got.sendId
			armorCtx = got.ctx
		} catch {
			armorUnreadable = true
			noteArmorContextUnreadable()
		}
		try {
			if (armorUnreadable) { lastSendCodeRef.current = 'send_failed'; ok = false } else ok = await sendChatToRecipient(wire, { armor: armorCtx, onNotDelivered: () => undefined, onReceipt: (r) => { receipt = r } })
		} catch {
			ok = false
		}

		if (!ok) {
			const failCode = lastSendCodeRef.current
			const held = failCode === 'route_unconfirmed' || failCode === 'fingerprint_changed' || failCode === 'first_fetch_pending'
			if (held) heldSendsRef.current.set(tempId, { text: wire, attempt: 0, pinned: lastSendHeldRef.current })
			const next: ChatMessage[] = (messagesRef.current || []).map(m =>
			m.id === tempId ? { ...m, status: statusOfUnsentCode(failCode), sendError: failureCodeOf(lastSendCodeRef.current), sendFingerprint: lastSendHeldRef.current?.fingerprint } : m
			)
			if (failCode === 'route_unconfirmed') scheduleHeldSend(tempId)
			messagesRef.current = next
			setMessages(next)

			chatData.messages = next
			await persistOutgoingAfterSend(tempId)
			// route_unconfirmed is a retryable failure (the queue tries again, re-reading the route); only the trust holds wait for the user
			if (armorCtx && unknownSendAttempts.current.delete(armorCtx)) return { kind: 'unknown' }
			return mapDeliverFailure(failCode)
		}

		// the node's answer to THIS POST is stored with the queue item (the leave lock reads it; release and re-posting follow their own rules). A write that fails only leaves the item counted as unsent.
		{
			const answered = receipt as SendReceipt | null
			if (sendIdOfThis && answered) {
				// Receipt-timeout rule: the node answered the POST; only this local receipt write hit the stage limit. The message is still Sent (below) and an alarm is raised.
				await sendQueueRef.current?.recordReceipt(sendIdOfThis, answered.kind).catch((e: unknown) => {
					if (isStageTimeout(e)) publishNativePwaLog('warn', JSON.stringify(receiptStageAlarm(sendIdOfThis as string, 'receipt_write')))
				})
			}
		}
		// intentional: preserves one microtask tick (same timing as the removed receipt hold); not dead code
		await undefined

		// ✅ 4) 标记 sent（同步构造 next），并用同一份 next 去落盘
		{
			// the status never goes back: a delivery receipt that arrived before this answer keeps the message delivered (and is the positive proof for the queue)
			const prevStatusBeforeAnswer = (messagesRef.current || []).find(m => m.id === tempId)?.status
			const statusChangedByAnswer = prevStatusBeforeAnswer !== 'sent' && prevStatusBeforeAnswer !== 'delivered'
			const next: ChatMessage[] = (messagesRef.current || []).map(m =>
			m.id === tempId ? { ...m, status: statusAfterPostAnswered(m.status), sendError: undefined } : m
			)
			messagesRef.current = next
			setMessages(next)

			chatData.messages = next
			// the message went out: a held record (and its ladder timer) from an earlier route failure must not send it a second time
			{ const h = heldSendsRef.current.get(tempId); if (h?.timer !== undefined) window.clearTimeout(h.timer); heldSendsRef.current.delete(tempId) }
			// a message already written as sent / delivered by this page is not written again with the same state (a repeated POST changes nothing in the account record)
			// The write happens when the state is new or the earlier write did not land.
			const sidForWrite = (messagesRef.current || []).find(m => m.id === tempId)?.sendId
			const alreadyWritten = !!sidForWrite && sentStateWrittenRef.current.has(sidForWrite) && !statusChangedByAnswer
			const persisted = alreadyWritten ? true : await persistOutgoingAfterSend(tempId)
			if (sidForWrite) { if (persisted) sentStateWrittenRef.current.add(sidForWrite); else sentStateWrittenRef.current.delete(sidForWrite) }
			// the entry's answer decides whether the queue lets go of the item (sendReceiptPolicy.ts): a bound receipt does; an empty 200 never does
			const proofSid = (messagesRef.current || []).find(m => m.id === tempId)?.sendId
			const decision = await releaseDecisionOf({ sendId: proofSid, peer: String(chatData.address || ''), receipt, evidence: receiptStoreRef.current })

			// Mirror the settled outbound message into encrypted history (fresh-device recovery).
			const sentMsg = next.find(m => m.id === tempId)
			// with the local library switched on, the library (not the record write) holds the sender's copy: the item may only go once history.append has ACKed (senderCopy.ts). That call is
			// network bound (~12 s): with proof in hand (bound receipt) it is awaited, otherwise it runs in the background and the later receipt / resume re-checks it (the append is idempotent per sendId).
			if (sidForWrite && (await libraryHoldsNow())) {
				if (decision === 'confirmed') return { kind: 'sent', persisted: await senderCopyPersisted(sidForWrite, persisted) }
				void senderCopyPersisted(sidForWrite, persisted)
				return { kind: 'awaiting', persisted }
			}
			mirrorChatMessageToHistory(chatData.address, sentMsg, 'out')
			return decision === 'confirmed' ? { kind: 'sent', persisted } : { kind: 'awaiting', persisted }
		}
	}
	deliverTextRef.current = deliverText

	const sendAll = useCallback(async () => {
		const value = (inputRef.current?.value ?? text).trim()
		if (value) {
			await send()
			await sendFileDrafts()
		} else {
			await send()
		}
	}, [sendFileDrafts, text])

	useEffect(() => {
		if (chatData.unreadCount > 0) {
			clearedRef.current = false
		}
	}, [chatData.unreadCount])

	// 首次装载 / rehydrate 后贴底一次。媒体消息现在在 manifest 中携带
	// intrinsic width/height，外层先占位固定 aspect-ratio，不再用 ResizeObserver
	// 追踪异步 Blob 加载；反复 pin 会造成图片解密完成时页面抖动。
	useEffect(() => {
		if (!pendingInitialScrollRef.current) return
		if (!messages?.length) return

		const scroller = scrollRef.current
		if (!scroller) return
		const finishPinning = () => {
			pendingInitialScrollRef.current = false
			didInitialScrollRef.current = true
			showCapsuleNow()
			forceClearUnread()
		}
		let finishTimer: number | null = null
		const frame = requestAnimationFrame(() => {
			scrollToBottom("auto")
			finishTimer = window.setTimeout(finishPinning, 250)
		})

		return () => {
			cancelAnimationFrame(frame)
			if (finishTimer !== null) window.clearTimeout(finishTimer)
		}
	}, [messages.length, showCapsuleNow])

	// 当用户发送新消息后，视图自动滚动到最底部
	const prevMessagesLengthRef = useRef(messages.length)
	useEffect(() => {
		if (messages.length > prevMessagesLengthRef.current) {
			const last = messages[messages.length - 1]
			if (last?.from === 'me') {
				// Pin (not smooth-scroll): a smooth scroll aims at the height measured
				// now and ends short once the bubble / composer settle. holdBottomPin
				// re-pins on every layout change until the user scrolls away.
				holdBottomPin(6000)
				requestAnimationFrame(() => scrollToBottom('auto'))
			}
			prevMessagesLengthRef.current = messages.length
		} else {
			prevMessagesLengthRef.current = messages.length
		}
	}, [messages])

	const peerProfile = useMemo((): searchResult | undefined => {
		const address = String(chatData.address || '').trim()
		const fromDb = address ? resolvePeerSearchResult(address) : null
		if (fromDb?.address) return fromDb
		const stored = chatData.beamio
		const storedName = (stored?.username || '').trim()
		if (stored && storedName && storedName !== '未知') {
			return { ...stored, address: stored.address || address }
		}
		const tag = (peerTag?.username || peerTag?.accountName || '').replace(/^@+/, '').trim()
		if (peerTag && (tag || address)) {
			return {
				address,
				username: tag || '未知',
				first_name: peerTag.first_name || peerTag.firstName || '',
				last_name: peerTag.last_name || peerTag.lastName || '',
				image: peerTag.image || '',
				created_at: 0,
				follow_count: '',
				follower_count: '',
			}
		}
		if (address) return unknowAcc(address)
		return stored
	}, [chatData.address, chatData.beamio, peerTag, resolvePeerSearchResult])

	const peerAvatar = useMemo(() => {
		const img = (peerProfile?.image || '').trim()
		if (img) return img
		return avatarImgUrl(peerProfile?.username, peerProfile?.address || chatData.address)
	}, [avatarImgUrl, chatData.address, peerProfile])

	useEffect(() => {
		const address = String(chatData.address || '').trim()
		if (!address) return
		const known = resolvePeerSearchResult(address)
		if (known?.username && known.username !== '未知') return
		void ensureProfilesForAddresses([address]).catch(() => {})
	}, [chatData.address, ensureProfilesForAddresses, resolvePeerSearchResult])

	const clearedRef = useRef(false)
	// 距离底部多少 px 视为“已到最底”
	const BOTTOM_EPS = 24

	const isAtBottom = () => {
		const el = scrollRef.current
		if (!el) return false
		const distance = el.scrollHeight - el.scrollTop - el.clientHeight
		return distance <= BOTTOM_EPS
	}

	const clearUnreadIfNeeded = () => {
		// a hidden instance returns before it marks the one-shot flag: when this thread is shown again, its own scroll can still clear unread
		if (hiddenInstanceRef.current) return
		if (!chatData?.unreadCount || chatData.unreadCount <= 0) return
		if (!isAtBottom()) return

		// 避免在一次到底滚动中重复触发多次
		if (clearedRef.current) return
		clearedRef.current = true

		forceClearUnread()
	}

	const storageData = async (immediate = false) => {
		const temp = CoNET_Data
		// the CURRENT record, not this component's `profiles` state (an older snapshot: the inbound batch and other writers may have changed the rows since). CoNET_Data is mutated by every writer.
		const snapshotPs = Array.isArray(profiles) ? profiles : []
		const ps = pickCurrentProfiles(temp, snapshotPs).profiles
		// an immediate write that has nothing to write to is NOT a written record: it throws (storage_no_account / storage_no_contact), so the send path keeps the message failed (persist_failed)
		// with Retry and sends nothing. The deferred write (immediate = false) returns quietly: it has no caller that treats it as a commit.
		if (!temp || ps.length === 0) {
			if (immediate) throw new Error('storage_no_account')
			return
		}

		const p0: profile = ps[0]
		const chats: chatData[] = Array.isArray(p0?.chats) ? p0.chats : []

		const addr = String(chatData?.address || "").toLowerCase()
		if (!addr) {
			if (immediate) throw new Error('storage_no_contact')
			return
		}

		const idx = chats.findIndex(c => String(c?.address || "").toLowerCase() === addr)

		const persistableMessages = await Promise.all((chatData.messages || []).map(async message => {
			if (!message.fileMessage) return message
			const fileMessageCipher = privateKey
				? await encryptLocalFileManifest(message.fileMessage, privateKey)
				: undefined
			const { fileMessage: _fileMessage, ...safeMessage } = message
			return fileMessageCipher ? { ...safeMessage, fileMessageCipher } : safeMessage
		}))
		const persistableChat = { ...chatData, messages: persistableMessages, ...(removedSendIdsRef.current.size ? { removedSendIds: tombstonesOf({ removedSendIds: [...(chatData.removedSendIds ?? []), ...removedSendIdsRef.current] }) } : {}) }
		// the record is read AGAIN here, after the awaits above (file manifests are sealed asynchronously): what the other writers did meanwhile is in it
		const livePs = pickCurrentProfiles(CoNET_Data, ps).profiles
		const liveP0: profile = livePs[0] ?? p0
		const liveChats: chatData[] = Array.isArray(liveP0?.chats) ? liveP0.chats : chats
		const liveIdx = liveChats.findIndex(c => String(c?.address || "").toLowerCase() === addr)
		void idx
		// the row is merged into the current row: its messages are kept (an inbound message added meanwhile is not dropped) and the higher status of each message stays (a stale copy cannot take it back)
		const persistableChats = liveIdx >= 0
			? liveChats.map((c, i) => i === liveIdx ? (mergeOwnRowIntoCurrent(c, persistableChat as unknown as Record<string, unknown>) as unknown as chatData) : c)
			: [...liveChats, persistableChat]
		const nextProfile = { ...liveP0, chats: persistableChats }
		const nextProfiles = livePs.slice()
		nextProfiles[0] = nextProfile

		// ✅ 关键：告诉 useEffect([profiles]) 这次更新是我自己触发的，不要 reflashdata 覆盖 messages
		skipNextReflashdataRef.current = true

		setProfiles(nextProfiles)

		const nextTemp = temp
		nextTemp.profiles = nextProfiles
		setCoNET_Data(nextTemp)

		// storeSystemData only schedules the write (a 200 ms debounce that every later call restarts: a received message, a receipt, a presence update). A message that
		// the user just sent is written at once (flushStoreSystemData resolves when it has landed), so a refresh right after the send cannot drop it.
		if (immediate) {
			// a write that did not land is an error here (the gate refused it, or it failed): the caller keeps the message recoverable and shows Retry
			const failure = durableCommitError(await commitForChat())
			if (failure) throw failure
		} else await storeSystemData()
	}
	storageDataRef.current = storageData
	/** The message the user just sent (and its state changes) are written at once and in order. */
	const outgoingPersisterRef = useRef<((messageId?: string) => Promise<void>) | null>(null)
	if (!outgoingPersisterRef.current) outgoingPersisterRef.current = createOutgoingPersister(() => (storageDataRef.current ? storageDataRef.current(true) : Promise.reject(new Error('persist_no_writer'))))
	// the chat write lock is taken in the same turn as the caller's change of the message list and released when this write has committed or failed (outgoingSend.ts): no refresh of the
	// page's own copy, no history overlay and no controlled reload runs in between, and a failed write never leaves the lock held
	const persistOutgoing = (messageId?: string): Promise<void> => (outgoingPersisterRef.current as (messageId?: string) => Promise<void>)(messageId)

	/**
	 * one automatic attempt for a queued message (a reload, the network back, the page visible again, the retry timer). It is the retry button's attempt, run by the queue with the
	 * same sendId, so the recipient never sees a second message and nobody has to tap Retry. A message that is held for the user (key not verified) is never sent here.
	 */
	// 0.53.104: the bottom warning bar is gone; the state is still written by readConversationQueue and the records stay on disk
	const [, setQueueProblem] = useState<null | 'load_failed' | 'unreadable'>(null)
	const [queueReadAttempt] = useState(0)
	const resumeSendRef = useRef<(item: QueueItem) => Promise<AttemptResult>>(async () => ({ kind: 'failed' }))
	/** The recipient's delivery receipt for a queued sendId: the message turns delivered, is written, and only then does the queue let the item go. Returns whether the delivered state is on disk. */
	const applyDeliveryReceiptRef = useRef<(sendId: string) => Promise<boolean>>(async () => false)
	/** the durable receipt evidence of this conversation's queue (receiptEvidence.ts); read from disk on every resume entry, so a second tab and a restart see it */
	const receiptStoreRef = useRef<ReceiptStore | null>(null)
	/** the sendIds of this conversation that were delivered (deliveredMarks.ts): kept in the page's own small documents in library mode, applied as a one-way upgrade sent -> delivered when the list is built from the library */
	const deliveredStoreRef = useRef<DeliveredStore | null>(null)
	const deliveredMarksRef = useRef<Set<string>>(new Set())
	const [deliveredTick, setDeliveredTick] = useState(0)
	useEffect(() => {
		if (deliveredMarksRef.current.size === 0) return
		const next = applyDeliveredMarks(messages, deliveredMarksRef.current)
		if (next !== messages) setMessages(next)
	}, [messages, deliveredTick])
	resumeSendRef.current = async (item: QueueItem): Promise<AttemptResult> => {
		// the recipient's receipt arrived (while this conversation was closed, or before this tick): positive proof for the sendId, applied and written first
		// the receipt in memory (this page load) or on disk (an earlier page, another tab, a conversation that was closed): read from the disk on EVERY entry; the document is checked (sendId, contact, key)
		// BEFORE the two early returns below. The proof needs neither the chat crypto nor a send; releasing the item needs only two things, both inside applyDeliveryReceipt: the message is in the list, and its delivered state persisted.
		const evidenceInMemory = hasDeliveryReceipt(item.sendId, item.peer)
		const evidenceOnDisk = evidenceInMemory ? false : (await receiptStoreRef.current?.has(item.peer, item.sendId).catch(() => false)) === true
		// only a row of the user's own is this item's message: a received row that carries the same sendId is not
		const m = (messagesRef.current || []).find(x => x.sendId === item.sendId && x.from === 'me')
		// the first decision is one pure function (sendResultMapping.ts resumeEntryOf, table-tested): evidence first, then the chat-crypto guard, then "not in the list yet (the restore adds it)"
		const entry = resumeEntryOf({ evidenceInMemory, evidenceOnDisk, chatReady: !!chatActionsRef.current, messageInList: !!m })
		if (entry === 'apply_evidence') return { kind: 'sent', persisted: await applyDeliveryReceiptRef.current(item.sendId) }
		if (entry === 'chat_not_ready' || entry === 'message_not_in_list' || !m) return { kind: 'failed' } // the next trigger tries again
		// the row is already sent or delivered and this item carries an accepted answer on record (a bound receipt or an empty 200; sendStatus rule): the entry accepted that post, so the item is
		// settled and never posted again; its sent state is written by persistConfirmed. Without a recorded answer the row status is no evidence and the same armor is posted again below.
		if ((m.status === 'sent' || m.status === 'delivered') && item.receipt !== undefined) return { kind: 'sent', persisted: false }
		if (m.status === 'sent' || m.status === 'delivered') {
			const wire = item.wire ?? heldWireFromMessage(m)
			if (wire === null || !allNodesRef.current?.length) return { kind: 'awaiting', persisted: true }
			return deliverText(m.id as string, wire, Date.now())
		}
		// a trust hold (key not verified / changed) waits for the user; route_unconfirmed is retried here, and every attempt reads the route again through the trust gate
		// the class of a stored message is decided by one pure function (sendResultMapping.ts resumeClassOf): trust hold -> held (the user decides), a wait for the entry nodes that THIS page started -> held
		// (that wait settles the item; a wait does not survive a restart, so a stored message is never in it), everything else is retried
		const resumeClass = resumeClassOf(m, { waitingForNodes: !!nodeWaiterRef.current?.has(m.id as string) })
		if (resumeClass === 'trust_hold' || resumeClass === 'live_node_wait') return resumeResultOf(resumeClass)
		const attempt = retryAttemptFor(m, { automatic: true })
		if (!attempt) {
			// a message of this page load that is still `sending` after its wait for the nodes ended (the nodes arrived, the wait entry was taken out, and a tick found it before the delivery finished or after it
			// was skipped): send it again with the same sendId. A first attempt that is really in flight is `busy` in the queue, so this tick never reaches here for it.
			if (m.status === 'sending') {
				const wireOfSending = heldWireFromMessage(m)
				if (wireOfSending !== null) return deliverText(m.id as string, wireOfSending, Date.now())
			}
			return { kind: 'held' } // cannot be rebuilt as a text wire (a reply): the user decides on the failed bubble
		}
		return attempt(item)
	}

	// the draft and the send queue of this conversation. Two kinds of small documents in the account database (not the account record `init`): `chat-draft-v1:<eoa>` (the text being typed,
	// one per contact, throttled autosave) and `chat-queue-v1:<eoa>:<sendId>` (a message the user clicked send on, one document per sendId, written at once at the click; sendQueue.ts). In the
	// browser the content is sealed with AES-GCM under keccak256(private key) (the scheme of fileMessageCipher); the shells have no page private key, so the documents get the same protection as the
	// messages already sent (base64 JSON, NOT encryption). No localStorage.
	useEffect(() => {
		const peer = String(chatData?.address || '').trim().toLowerCase()
		const eoa = String(profiles?.[0]?.keyID || '').trim().toLowerCase()
		if (!peer || !eoa) {
			draftAutosaverRef.current = null
			sendQueueRef.current = null
			return
		}
		// a browser page without its key armor (its first mount, before the key state is set) creates NO store and writes NO document (chatDocStores.ts): with no key the codec is base64 JSON, and a
		// draft, a queue item or a receipt written then would be plaintext that the keyed page can never read again. The effect runs again when the key arrives. A native shell has no key by design and goes on.
		const stores = createChatDocStores({ eoa, privateKey, nativeShell: isShellContext(), doc: chatDraftDocAdapter, draftQueue: draftWriteQueue })
		if (!stores) {
			draftAutosaverRef.current = null
			sendQueueRef.current = null
			receiptStoreRef.current = null
			deliveredStoreRef.current = null
			return
		}
		const { tags, queueStore, receiptStore, deliveredStore } = stores // the stores share one codec (sendQueueCodec.ts); the tags are the keyed tags of the receipt and delivered ids
		let cancelled = false
		const depthKey = `${eoa}:${peer}`
		receiptStoreRef.current = receiptStore
		deliveredStoreRef.current = deliveredStore
		deliveredMarksRef.current = new Set()
		const queue = createSendQueue({
			store: queueStore,
			peer,
			resume: (item) => resumeSendRef.current(item),
			persistConfirmed: async (item) => {
				// the receipt was seen, the sent state was not on disk: write the list again (the message is sent already; nothing is sent)
				const m = (messagesRef.current || []).find(x => x.sendId === item.sendId && x.from === 'me')
				if (!m) return false
				if (m.status !== 'sent' && m.status !== 'delivered') {
					const next: ChatMessage[] = (messagesRef.current || []).map(x => (x.sendId === item.sendId && x.from === 'me' ? { ...x, status: 'sent' as const, sendError: undefined } : x))
					messagesRef.current = next
					setMessages(next)
					chatData.messages = next
				}
				return senderCopyPersisted(item.sendId, await persistOutgoing().then(() => true, () => false))
			},
			claim: webLocksClaim(eoa),
			isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
			onHold: (h) => setQueueHold(depthKey, h),
			onAttemptStart: () => undefined,
			onAttemptEnd: () => undefined,
			onKick: () => undefined,
		})
		sendQueueRef.current = queue
		// the backup notice is re-evaluated on a slow clock from the queue's own timestamps (libraryBackupNotice.ts)
		const backupTimer = window.setInterval(() => {
			const ids = backupPendingSendIds(queue.snapshot(), Date.now())
			setBackupPendingIds((prev) => (prev.size === ids.length && ids.every((i) => prev.has(i)) ? prev : new Set(ids)))
		}, LIBRARY_BACKUP_NOTICE_CHECK_MS)
		const applyDeliveryReceipt = async (sendId: string): Promise<boolean> => {
			if (cancelled) return false
			// sendStatus rule (2026-12-02): an accepted send leaves the queue at once, so the receipt is applied to THE OWN message of this sendId whether or not the queue still holds its item
			const m = (messagesRef.current || []).find(x => x.sendId === sendId && x.from === 'me')
			if (!m) { return false } // the message is not in the list (yet): nothing to mark; the restore / next tick finds the receipt in the bus
			if (m.status !== 'delivered') {
				const next: ChatMessage[] = (messagesRef.current || []).map(x => (x.sendId === sendId && x.from === 'me' ? { ...x, status: 'delivered' as const, sendError: undefined } : x))
				messagesRef.current = next
				setMessages(next)
				chatData.messages = next
			}
			// in library mode the delivered state is written to its own small document in THIS step, before the queue item is released and before the receipt document is deleted; a failed write keeps both (the evidence stays)
			if (!(await markDeliveredDurable(sendId))) { return false }
			const persisted = await senderCopyPersisted(sendId, await persistOutgoing().then(() => true, () => false))
			await queue.settle(sendId, { kind: 'sent', persisted })
			// release order (receiptEvidence.ts): the queue document is gone first (settle), only then the receipt document; a kill in between leaves at most one orphan receipt document, never an item without its proof
			if (persisted && !queue.has(sendId)) await receiptStore.remove(peer, sendId).catch(() => undefined)
			// the message is delivered and durable: the failure banner of an earlier failed send (sendStatus rule) is cleared, and only that banner
			clearBubbleNote(m.id as string) // delivered: the notice under its bubble goes
			return persisted
		}
		applyDeliveryReceiptRef.current = applyDeliveryReceipt
		// only a receipt from THIS conversation's contact counts (the bus carries the sender of the receipt)
		const offReceipt = onDeliveryReceipt((sendId, from) => { if (from === peer) { void applyDeliveryReceipt(sendId) } })
		const store = stores.draftStore
		const autosaver = createDraftAutosaver({
			store,
			peer,
			enqueue: async (rec) => {
				const intended = queueItemFromDraft(rec, peer, Date.now())
				const result = await queue.enqueue(intended, { inline: true })
				return result
			},
			onDirty: () => noteDraftDirty(peer),
			onSaved: () => noteDraftSaved(peer),
		})
		draftAutosaverRef.current = autosaver
		// online / visible also ask the shell chat start at once when a send waits for the nodes (nodeWait.ts nudge), not at the next 5 s tick
		const onOnline = () => { nodeWaiterRef.current?.nudge(); queue.kick('online') }
		const onVisible = () => { if (document.visibilityState === 'visible') { nodeWaiterRef.current?.nudge(); queue.kick('visible') } }
		window.addEventListener('online', onOnline)
		document.addEventListener('visibilitychange', onVisible)
		// page events (pageshow, focus, online, visible, pointer down) wake the due wall-clock limits of a paused send and kick the queue once
		const disposeWallWake = installWallClockWake(() => queue.kick('manual'))
		void (async () => {
			// a queue that cannot be read, or a record that cannot be opened, is not an empty queue: it is shown, with a retry (the records stay on disk)
			const items: QueueItem[] = await readConversationQueue(queue, queueStore, setQueueProblem, () => !cancelled)
			// lazily, at load: the receipt documents without a queue document (older than 7 days, or beyond 2000, oldest first); a receipt whose queue document exists is never removed
			// the delivered marks of this contact are read now (they raise `sent` to `delivered` when the list is built from the library); the newest 500 per contact / 5000 in all are kept, cleaned lazily here
			void deliveredStore.loadFor(peer).then((marks) => { if (!cancelled) { deliveredMarksRef.current = marks; setDeliveredTick((t) => t + 1) } }).catch(() => undefined)
			// the cleaners run only with the right key (sendQueueCodec.ts mayCleanChatDocs): a browser page that has no key armor yet sees every sealed document as unreadable and every keyed id as foreign
			if (mayCleanChatDocs(tags, isShellContext())) {
				void deliveredStore.prune().catch(() => 0)
				void receiptStore.pruneOrphans({ queueSendIds: () => queueStore.rawSendIds() }).catch(() => 0) // the RAW queue records decide: a queue record that cannot be read still protects its receipt
			}
			if (cancelled) return
			const restored = await restoreOnMount({ store, peer, queueItems: items, stored: messagesRef.current || [] })
			if (cancelled) return
			if (restored.seed) autosaver.seed(restored.seed)
			// a draft is put back into the input and is NEVER sent by itself
			if (restored.inputText && !(inputRef.current?.value ?? '').trim()) {
				if (inputRef.current) inputRef.current.value = restored.inputText
				setText(restored.inputText)
			}
			if (restored.dropDraftSendId) await store.removeSlot(peer, 'draft', restored.dropDraftSendId).catch(() => undefined)
			// a queued message whose list record did not land before the page died: it comes back into the list at once (state: being resumed), then the resume sends it with the same sendId
			const unlisted = messagesForUnlisted(items, messagesRef.current || [])
			if (unlisted.length) {
				const next = [...(messagesRef.current || []), ...(unlisted as unknown as ChatMessage[])]
				messagesRef.current = next
				setMessages(next)
				chatData.messages = next
				try {
					await persistOutgoing(unlisted[0].id)
				} catch {
					setChatError(tu('chat.send.not_saved'))
				}
			}
			if (cancelled) return
			// a receipt that came while this conversation was closed, or in an earlier page (on disk). An accepted send has left the queue (sendStatus rule, 2026-12-02), so the own sent messages are looked at too
			const receiptCandidates = new Set<string>([...items.map(it => it.sendId), ...(messagesRef.current || []).filter(x => x.from === 'me' && x.status === 'sent' && !!x.sendId).map(x => x.sendId as string)])
			for (const sid of receiptCandidates) if (hasDeliveryReceipt(sid, peer) || (await receiptStore.has(peer, sid).catch(() => false))) await applyDeliveryReceipt(sid)
			if (cancelled) return
			queue.kick('load')
		})()
		return () => {
			cancelled = true
			offReceipt()
			window.clearInterval(backupTimer)
			window.removeEventListener('online', onOnline)
			document.removeEventListener('visibilitychange', onVisible)
			disposeWallWake()
			void autosaver.flushNow()
			noteDraftSaved(peer)
			queue.dispose()
			if (draftAutosaverRef.current === autosaver) draftAutosaverRef.current = null
			if (sendQueueRef.current === queue) sendQueueRef.current = null
			if (receiptStoreRef.current === receiptStore) receiptStoreRef.current = null
			if (deliveredStoreRef.current === deliveredStore) deliveredStoreRef.current = null
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [chatData?.address, profiles?.[0]?.keyID, privateKey, queueReadAttempt, draftWriteQueue])

	// the text of the input is the draft (not while an IME composition is open: the composed text arrives with compositionend)
	useEffect(() => {
		if (imeComposingRef.current) return
		draftAutosaverRef.current?.onInput(inputRef.current?.value ?? text)
	}, [text])

	// leaving the page or hiding it writes the latest version at once
	useEffect(() => {
		const flush = () => { void draftAutosaverRef.current?.flushNow() }
		const onVisibility = () => { if (document.visibilityState === 'hidden') flush() }
		document.addEventListener('visibilitychange', onVisibility)
		window.addEventListener('pagehide', flush)
		return () => {
			document.removeEventListener('visibilitychange', onVisibility)
			window.removeEventListener('pagehide', flush)
		}
	}, [])
	/** Does the next page load read the sender's copy from the local library (or can that not be told)? senderCopy.ts */
	const libraryHoldsNow = async (): Promise<boolean> => {
		const eoa = String(profiles?.[0]?.keyID || '').toLowerCase()
		const libState = await readLibraryStateBounded(localChatMigrationState)
		const capableNow = localChatLibraryCapable()
		noteLibraryEvidence({ eoa, capable: capableNow, state: libState }) // the persistence rule (chatLocalPurge.ts) follows what this decision just read
		if (capableNow && libState === null) ensureLibraryEvidenceRetry(eoa) // an unknown read is asked again in 10 s, like the migration start does
		// the sender's copy is judged by the SAME rule as the persisted record (libraryPersistModeFor): a client without a library (a native shell) is record-based, an unknown read keeps the last known state
		// a native shell without a library is never library mode (senderCopy.ts libraryHoldsForClient)
		const holds = libraryHoldsForClient({ mode: libraryPersistModeFor(eoa), capable: capableNow, nativeShell: isShellContext() })
		return holds
	}
	/** The library ACK of one message (one append in flight per sendId; the append is idempotent). */
	const ackSenderCopyToLibrary = (sendId: string): Promise<boolean> => {
		const running = libraryAckInFlightRef.current.get(sendId)
		if (running) return running
		const p = (async () => {
			const m = (messagesRef.current || []).find(x => x.sendId === sendId && x.from === 'me')
			if (!m) return false
			// the settled copy: status `sent` (the mirror skips a tmp_ message in any other status); the body is the message as the library shows it
			const ok = await mirrorChatMessageToHistoryAck(chatData.address, { ...m, status: 'sent' as const }, 'out')
			if (ok) libraryAckedRef.current.add(sendId)
			return ok
		})().finally(() => { libraryAckInFlightRef.current.delete(sendId) })
		libraryAckInFlightRef.current.set(sendId, p)
		return p
	}
	/** Is the sender's copy of this message durable where the next load reads it? Record write outside library mode, library ACK in it. */
	/**
	 * record that this message was delivered where the next load reads it. Library mode only (the sender's copy is judged by the library): outside it the account record holds `delivered` already and nothing is
	 * written. A failed write is `false`: the caller releases nothing and deletes no receipt document. The mark is in memory at once, so the bubble does not wait for the next load.
	 */
	const markDeliveredDurable = async (sendId: string): Promise<boolean> => {
		const store = deliveredStoreRef.current
		if (!store || (!localChatLibraryCapable() && isShellContext())) return true // a shell has no library: its record holds `delivered`, no document is written
		if (!(await libraryHoldsNow())) return true
		try {
			await store.put(chatData.address, sendId)
		} catch {
			return false
		}
		deliveredMarksRef.current = new Set([...deliveredMarksRef.current, sendId])
		setDeliveredTick((t) => t + 1)
		return true
	}
	const senderCopyPersisted = async (sendId: string, recordPersisted: boolean): Promise<boolean> =>
		senderCopyDurable({ recordPersisted, libraryHolds: await libraryHoldsNow(), alreadyAcked: libraryAckedRef.current.has(sendId), ackLibrary: () => ackSenderCopyToLibrary(sendId) })

	/** A write after the send already left (the sent / failed state): it cannot undo the send. A failure is shown, and the stored copy keeps `sending`, which the next load turns into failed + Retry (same sendId, the receiver de-duplicates). */
	const persistOutgoingAfterSend = async (tempId?: string): Promise<boolean> => {
		try {
			await persistOutgoing()
			return true
		} catch {
			// the message is in the list: its notice is under its bubble; without a message the banner is the only place
			const text = 'This message could not be saved on this device. It stays in the list and can be sent again.'
			if (tempId) noteOnBubble(tempId, text)
			else setChatError(text)
			return false
		}
	}
	/** The `sending` record could not be written: nothing goes out. The message stays in the list as failed (persist_failed) with Retry. */
	const markSendPersistFailed = (tempId: string): void => {
		const next: ChatMessage[] = (messagesRef.current || []).map(m => (m.id === tempId ? { ...m, status: 'failed' as const, sendError: 'persist_failed' } : m))
		messagesRef.current = next
		setMessages(next)
		chatData.messages = next
		// the bubble shows the persist_failed text (sendFailedDetailText); no banner
	}

	function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
		// keyCode 229 = IME processing (Android WebView / legacy); isComposing = modern browsers
		const ne = e.nativeEvent
		if (ne.isComposing || ne.keyCode === 229 || imeComposingRef.current) return
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault()
			void send()
		}
	}

	function onCompositionStart() {
		imeComposingRef.current = true
	}

	function onCompositionEnd(e: React.CompositionEvent<HTMLTextAreaElement>) {
		imeComposingRef.current = false
		if (suppressImeEchoRef.current) {
			e.currentTarget.value = ""
			flushSync(() => setText(""))
			return
		}
		if (hasRoute) setText(e.currentTarget.value)
	}

	function onBeforeInput(e: React.FormEvent<HTMLTextAreaElement>) {
		if (!suppressImeEchoRef.current) return
		e.preventDefault()
		const t = e.currentTarget
		t.value = ""
		if (text !== "") flushSync(() => setText(""))
	}

  // textarea 自适应高度（1~3行），超过3行时只显示最后3行
	useEffect(() => {
		const el = inputRef.current
		if (!el) return

		// 你现在的 textarea 是 leading-[20px]
		const lineH = 20
		const maxLines = 3
		const maxH = lineH * maxLines

		// reset -> measure
		el.style.height = "0px"
		const next = Math.min(maxH, Math.max(lineH, el.scrollHeight))
		el.style.height = `${next}px`

		// 超过3行：保持滚动在底部（只显示最后3行）
		// 注意：需要 textarea overflow-y-auto 才能内部滚动
		el.scrollTop = el.scrollHeight
	}, [text])

	const activeVoiceSessionId = voiceCallOfferRef.current?.sessionId || voiceCallSessionRef.current || ''
	const activeVoiceCallRecord = (Array.isArray(profiles?.[0]?.phoneCalls) ? profiles[0].phoneCalls : [])
		.find((item: PhoneCallRecord) => sameCallId(item.sessionId, activeVoiceSessionId))
	const activeVoicePeerTag = (
		peerProfile?.username ||
		chatData.beamio?.username ||
		(activeVoiceCallRecord?.peerAddress || toAddress)
	).trim()
	const activeVoicePeerLabel = activeVoicePeerTag
		? activeVoicePeerTag.startsWith('@') ? activeVoicePeerTag : `@${activeVoicePeerTag}`
		: shortAddressLabel(activeVoiceCallRecord?.peerAddress || toAddress)
	const voicePeerProfile = peerProfile || chatData.beamio
	const voicePeerLastRaw = String(voicePeerProfile?.last_name || '').split('\r\n')[0] || ''
	const voicePeerLastName = voicePeerLastRaw.trim().startsWith('{') ? '' : voicePeerLastRaw.trim()
	const voicePeerFirstName = String(voicePeerProfile?.first_name || '').trim()
	const activeVoicePeerName = `${voicePeerFirstName} ${voicePeerLastName}`.trim() || activeVoicePeerLabel
	const voiceRelayOpenFailed = voiceError === VOICE_RELAY_OPEN_ERROR
	const voiceCallStatusLabel = voiceRelayOpenFailed || voiceDialFailed
		? 'Call failed'
		: voiceReconnecting && (voiceCallAnswered || activeVoiceCallRecord?.status === 'answered')
		? 'Reconnecting…'
		: voiceCallConnecting
		? 'Connecting'
		: (activeVoiceCallRecord?.status === 'answered' || voiceCallAnswered)
			? 'Voice call'
			: activeVoiceCallRecord?.status === 'timed_out'
				? 'Timed out'
				: activeVoiceCallRecord?.status === 'unreachable'
					? 'Unreachable'
					: activeVoiceCallRecord?.status === 'busy'
						? 'On another call'
						: 'Ringing'
	// Browser dialer: ringback from the moment the offer is out (record 'ringing')
	// until Accept, decline, timeout, hang-up or failure changes any of these.
	const voiceRingbackActive = !isCashTreesNativeWebView()
		&& voiceCallState === 'outgoing'
		&& !voiceCallConnecting
		&& !voiceCallAnswered
		&& !voiceRelayOpenFailed
		&& !voiceDialFailed
		&& activeVoiceCallRecord?.direction === 'outgoing'
		&& activeVoiceCallRecord?.status === 'ringing'

	useEffect(() => {
		if (!voiceRingbackActive) {
			callTonesRef.current?.stopRingback()
			return
		}
		ensureCallTones().startRingback()
	}, [ensureCallTones, voiceRingbackActive])

	useEffect(() => {
		const call = browserCallRef.current
		if (!call) return
		const minimized = voiceCallState === 'outgoing' && (voiceCallMinimized || !chatRouteVisible)
		setBrowserVoiceWindow(call, minimized ? {
			peerName: activeVoicePeerName,
			avatarSrc: peerAvatar || '',
			statusLabel: voiceCallStatusLabel,
			onRestore: () => {
				onShowThread?.()
				setVoiceCallMinimized(false)
				navigate('/chat')
			},
		} : null)
	}, [activeVoicePeerName, chatRouteVisible, navigate, onShowThread, peerAvatar, voiceCallMinimized, voiceCallState, voiceCallStatusLabel])

	useEffect(() => {
		if (voiceCallState !== 'outgoing') {
			setVoiceInCallToolsExpanded(true)
			setVoiceInCallElapsedMs(0)
			return
		}
		const answeredAt = Number(activeVoiceCallRecord?.answeredAt || 0)
		if (!(voiceCallAnswered || activeVoiceCallRecord?.status === 'answered') || !answeredAt) {
			setVoiceInCallElapsedMs(0)
			return
		}
		let cancelled = false
		let timer: number | undefined
		const tick = () => setVoiceInCallElapsedMs(Math.max(0, Date.now() - answeredAt))
		const schedule = () => {
			timer = window.setTimeout(() => {
				if (cancelled) return
				tick()
				schedule()
			}, 1000) as unknown as number
		}
		tick()
		schedule()
		return () => {
			cancelled = true
			if (timer !== undefined) clearTimeout(timer)
		}
	}, [activeVoiceCallRecord?.answeredAt, activeVoiceCallRecord?.status, voiceCallAnswered, voiceCallState])

	const voiceInCallClockLabel = (() => {
		const total = Math.max(0, Math.floor(voiceInCallElapsedMs / 1000))
		const mm = String(Math.floor(total / 60)).padStart(2, '0')
		const ss = String(total % 60).padStart(2, '0')
		return `${mm}:${ss}`
	})()
	// Peer video replaces the audio-call background only once a frame is on screen.
	// After the peer turns the camera (back) on, the gradient stays until the first
	// frame arrives, the same as the iOS and Android call screens.
	const hasPeerVideoBackground = Boolean(remoteVoiceVideoUrl)
	const voicePeerAddress = String(activeVoiceCallRecord?.peerAddress || toAddress || '').trim()
	const voicePeerAddressShort = voicePeerAddress
		? `${voicePeerAddress.slice(0, 6)}…${voicePeerAddress.slice(-4)}`
		: ''


  // Call capability (the decision / v141 §161): an old shell shows the banner; calls are refused in the controller.
  const callCapState = useSyncExternalStore(subscribeCallCapabilityState, getCallCapabilityState, getCallCapabilityState)
	// Entering /chat re-probes the shell (decision 2026-11-21): a fresh hello decides.
	useEffect(() => { void probeCallCapabilityNow() }, [])
  return (
		<div
			ref={setChatRootEl}
			className="fixed inset-0 bg-[#F1F8ED]"
			onDragEnter={handleChatFileDragEnter}
			onDragOver={handleChatFileDragOver}
			onDragLeave={handleChatFileDragLeave}
			onDrop={handleChatFileDrop}
		>
			{voiceCallState === 'idle' && !voiceCallConnecting && callCapState === 'loading' ? (
				<div role="status" aria-busy="true" className="absolute inset-x-0 top-0 z-[70] bg-slate-100 px-4 pb-2 pt-[max(0.5rem,env(safe-area-inset-top,0px))] text-center text-sm font-semibold text-slate-600">
					{tu('call.checking')}
				</div>
			) : null}
			{showCallUpgrade ? <CallUpgradeDialog onClose={() => setShowCallUpgrade(false)} /> : null}
			<ChatHeaderIOS
				layerRef={setHeaderLayerRef}
				beamioer={peerProfile}
				onBack={onBack}
				onCenterClick={() => {
					if (peerProfile?.address) setShowContactProfile(true)
				}}
				online={peerOnline}
				nativeWakeable={peerNativeWakeable}
				onlineConfirmed={peerOnlineConfirmed}
				nativeWakeableConfirmed={peerNativeWakeableConfirmed}
				avatarSrc={peerAvatar}
				onCall={voiceCallState === 'outgoing' ? endOrDismissVoiceCall : startVoiceCall}
				onPhoneHistory={() => navigate('/phone')}
				// While the capability probe runs the call button is disabled (decision 2026-11-21).
				oldShell={callCapState === 'old_shell'}
				callBusy={voiceCallState === 'outgoing' || callCapState === 'loading' || dialPendingToken !== null}
				nativeCallLive={nativeCallLive}
				callLoading={(voiceCallConnecting && voiceCallState === 'outgoing') || callCapState === 'loading' || dialPendingToken !== null}
			/>
			{showContactProfile && peerProfile?.address ? (
				<div className="fixed inset-0 z-[9999] flex flex-col overflow-hidden bg-white dark:bg-slate-900">
					<div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
						<BeamioContactProfilePreview
							item={peerProfile}
							close={() => setShowContactProfile(false)}
						/>
					</div>
				</div>
			) : null}
			{/* Browser PWA only: inside the native shell the native call screen is used
			    (same design: Beamio Audio header, Mute / Video / Speaker, End). */}
			{voiceCallState === 'outgoing' && !voiceCallMinimized && !isCashTreesNativeWebView() && !(
				incomingVoiceOffer?.sessionId &&
				!sameCallId(incomingVoiceOffer.sessionId, liveVoiceSessionId)
			) ? (
				<div
					className="fixed inset-0 z-[170] flex flex-col overflow-hidden text-white"
					style={{
						background: hasPeerVideoBackground
							? '#000'
							: 'linear-gradient(180deg, #2C3A4D 0%, #161E2A 52%, #0A0E15 100%)',
					}}
					role="dialog"
					aria-label="Voice call"
					data-peer-video={peerVoiceVideoEnabled ? 'on' : 'off'}
				>
					{hasPeerVideoBackground ? (
						<div className="absolute inset-0" aria-label="Remote video">
							<img
								ref={attachRemoteVideoImg}
								alt=""
								className="h-full w-full object-cover"
								draggable={false}
							/>
							<div className="absolute inset-0 bg-black/40" aria-hidden />
						</div>
					) : null}

					{/* Top chrome: minimize + optional local FaceTime preview (native InCall). */}
					<div
						className="relative z-20 flex items-start justify-between px-5"
						style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))' }}
					>
						<button
							type="button"
							onClick={() => setVoiceCallMinimized(true)}
							className="grid h-11 w-11 place-items-center rounded-full border border-white/20 bg-white/15 text-white/85 backdrop-blur-md"
							aria-label="Minimize call"
							tabIndex={-1}
						>
							<ChevronDown className="h-5 w-5" strokeWidth={2.5} aria-hidden />
						</button>
						<div className="pointer-events-none absolute left-1/2 top-[max(0.75rem,env(safe-area-inset-top,0px))] flex h-11 -translate-x-1/2 items-center gap-[7px]">
							<img
								src={`${process.env.PUBLIC_URL}/beamio-call-mark.png`}
								alt=""
								className="h-5 w-5 rounded-full"
								draggable={false}
							/>
							<span className="text-[15px] text-[#EBEBF5]/60">Beamio Audio</span>
						</div>
						{softLocalVideoOn ? (
							<video
								ref={softLocalVideoElRef}
								className="h-[7.4rem] w-[5.5rem] rounded-2xl border border-white/35 bg-black object-cover shadow-lg"
								muted
								playsInline
								autoPlay
								aria-label="Your camera preview"
							/>
						) : (
							<span className="h-11 w-11" aria-hidden />
						)}
					</div>

					<div className="relative z-10 flex min-h-0 flex-1 flex-col px-5">
						<div className="min-h-0 flex-1" aria-hidden />

						{voiceError ? (
							<div role="alert" className="mb-3 rounded-2xl border border-rose-200/40 bg-rose-500/25 px-4 py-3 text-sm text-white">
								<div className="flex items-start gap-2">
									<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
									<p>{voiceError}</p>
								</div>
							</div>
						) : null}
						{voiceVideoNote ? (
							<div role="alert" className="mb-3 rounded-2xl border border-white/30 bg-white/15 px-4 py-3 text-sm text-white">
								{voiceVideoNote}
							</div>
						) : null}

						{hasPeerVideoBackground && !voiceInCallToolsExpanded ? (
							<button
								type="button"
								onClick={() => setVoiceInCallToolsExpanded(true)}
								className="mb-[max(1.75rem,env(safe-area-inset-bottom))] flex w-full flex-col items-center rounded-[1.75rem] bg-black/50 px-5 py-3.5 backdrop-blur-md"
								aria-label="Show call controls"
							>
								<span className="mb-2 h-1.5 w-10 rounded-full bg-white/35" aria-hidden />
								<span className="flex items-center gap-2.5">
									<span className="max-w-[10rem] truncate text-[17px] font-bold">{activeVoicePeerLabel}</span>
									<span className="font-mono text-[15px] font-bold text-white/75">
										{voiceCallAnswered || activeVoiceCallRecord?.status === 'answered'
											? (voiceReconnecting ? 'Reconnecting…' : voiceInCallClockLabel)
											: voiceCallStatusLabel}
									</span>
									<ChevronUp className="h-4 w-4 text-white/80" aria-hidden />
								</span>
							</button>
						) : (
							<div
								className={`mb-[max(0.75rem,env(safe-area-inset-bottom))] w-full ${
									hasPeerVideoBackground
										? 'rounded-[1.75rem] bg-black/50 px-2 pb-3 pt-4 backdrop-blur-md'
										: 'pb-3 pt-4'
								}`}
								data-testid="call-tools-panel"
								onClick={event => {
									// Over peer video, a tap on the panel outside its buttons
									// collapses it, the same as the grabber.
									if (!hasPeerVideoBackground) return
									if (!isCallToolsPanelBackgroundTap(event.target, event.currentTarget)) return
									setVoiceInCallToolsExpanded(false)
								}}
							>
								{hasPeerVideoBackground ? (
									<button
										type="button"
										onClick={() => setVoiceInCallToolsExpanded(false)}
										className="mx-auto mb-3 block h-1.5 w-10 rounded-full bg-white/35"
										aria-label="Hide call controls"
									/>
								) : null}

								<div className="flex flex-col items-center pb-5">
									<p className="text-[28px] font-bold tracking-tight">{activeVoicePeerLabel}</p>
									<p className="mt-1.5 font-mono text-[18px] tracking-wide text-white/70">
										{voiceCallAnswered || activeVoiceCallRecord?.status === 'answered'
											? (voiceReconnecting ? 'Reconnecting…' : voiceInCallClockLabel)
											: voiceCallStatusLabel === 'Ringing' && voicePeerWake === 'ringing'
												? 'Ringing…'
												: voiceCallStatusLabel === 'Ringing' && voicePeerWake === 'restricted'
													? 'Their phone may be restricting Beamio'
													: voiceCallStatusLabel === 'Connecting' || voiceCallStatusLabel === 'Ringing'
														? 'Calling…'
														: voiceCallStatusLabel}
									</p>
									{voiceCallStatusLabel === 'Ringing' && voicePeerWake === 'restricted' ? (
										<p className="mt-1 max-w-[18rem] text-center text-[13px] text-white/60">
											They'll see a missed call when they open Beamio.
										</p>
									) : null}
									{voicePeerAddressShort ? (
										<div
											className="mt-1.5 inline-flex items-center gap-1.5 rounded-full border border-[#dce2f7] bg-[#e9edff] px-3 py-1.5 text-[13px] font-medium text-[#424655]"
											title={voicePeerAddress}
										>
											<Wallet className="h-3.5 w-3.5 text-[#0051d1]" aria-hidden />
											<span className="font-mono">{voicePeerAddressShort}</span>
										</div>
									) : null}
								</div>

								{/* Mute | Video | Speaker (same as the native call screens). */}
								<div className="flex items-start justify-center gap-7">
									<button
										type="button"
										onClick={toggleVoiceCallMute}
										className="flex w-[4.75rem] flex-col items-center gap-2"
										aria-pressed={voiceCallMuted}
										aria-label="Mute"
									>
										<span
											className={`grid h-[4.75rem] w-[4.75rem] place-items-center rounded-full ${
												voiceCallMuted ? 'bg-white text-[#161E2A]' : 'bg-white/20 text-white'
											}`}
										>
											{voiceCallMuted ? <MicOff className="h-7 w-7" /> : <Mic className="h-7 w-7" />}
										</span>
										<span className="text-sm">Mute</span>
									</button>
									<button
										type="button"
										onClick={() => void toggleSoftLocalVideo()}
										disabled={!(voiceCallAnswered || activeVoiceCallRecord?.status === 'answered')}
										className="flex w-[4.75rem] flex-col items-center gap-2 disabled:opacity-35"
										aria-pressed={softLocalVideoOn}
										aria-label="Video"
									>
										<span
											className={`grid h-[4.75rem] w-[4.75rem] place-items-center rounded-full ${
												softLocalVideoOn ? 'bg-white text-[#161E2A]' : 'bg-white/20 text-white'
											}`}
										>
											{softLocalVideoOn ? <Video className="h-7 w-7" /> : <VideoOff className="h-7 w-7" />}
										</span>
										<span className="text-sm">Video</span>
									</button>
									<button
										type="button"
										onClick={() => {
											voicePlaybackRef.current?.resume()
											setVoiceSpeakerOn(previous => {
												const next = !previous
												voicePlaybackRef.current?.setOutputGain(next ? 4 : 1)
												return next
											})
										}}
										className="flex w-[4.75rem] flex-col items-center gap-2"
										aria-pressed={voiceSpeakerOn}
										aria-label="Speaker"
									>
										<span
											className={`grid h-[4.75rem] w-[4.75rem] place-items-center rounded-full ${
												voiceSpeakerOn ? 'bg-white text-[#161E2A]' : 'bg-white/20 text-white'
											}`}
										>
											{voiceSpeakerOn ? <Volume2 className="h-7 w-7" /> : <VolumeX className="h-7 w-7" />}
										</span>
										<span className="text-sm">Speaker</span>
									</button>
								</div>

								{/* End, centered (same as the native call screens). */}
								<div className="mt-[1.35rem] flex items-start justify-center">
									<button
										type="button"
										onClick={endOrDismissVoiceCall}
										className="flex w-[4.75rem] flex-col items-center gap-2"
										aria-label="End call"
									>
										<span className="grid h-[4.75rem] w-[4.75rem] place-items-center rounded-full bg-[#FF3B30] text-white">
											<PhoneOff className="h-8 w-8" strokeWidth={2.25} />
										</span>
										<span className="text-sm">End</span>
									</button>
								</div>
							</div>
						)}
					</div>
				</div>
			) : null}
			{incomingVoiceOffer && !isCashTreesNativeWebView() ? (
				<>
				{/* Same banner as the native shells: Beamio Audio + caller, Decline / Answer. */}
				<div
					className="pointer-events-auto fixed isolate left-2 right-2 top-[max(0.5rem,env(safe-area-inset-top))] z-[100] rounded-[14px] bg-[#2C2C2E]/90 px-4 py-4 text-white shadow-[0_12px_30px_rgba(0,0,0,0.25)] backdrop-blur-xl"
					role="dialog"
					aria-label="Incoming voice call"
					style={{ touchAction: 'manipulation' }}
				>
					<div className="flex items-center gap-3">
						{/* Drawn locally from the verified tag; a call never fetches an avatar. */}
						{localCallerAvatarDataUri(incomingCaller?.tag) ? (
							<img
								src={localCallerAvatarDataUri(incomingCaller?.tag)}
								alt=""
								className="h-11 w-11 shrink-0 rounded-full bg-white/10 object-cover"
								draggable={false}
							/>
						) : null}
						<div className="min-w-0 flex-1">
							<div className="flex items-center gap-[7px]">
								<img
									src={`${process.env.PUBLIC_URL}/beamio-call-mark.png`}
									alt=""
									className="h-5 w-5 rounded-full"
									draggable={false}
								/>
								<span className="truncate text-[12.5px] text-[#EBEBF5]/60">Beamio Audio</span>
							</div>
							<p className="mt-[3px] truncate text-[17px] font-bold">
								{incomingCaller?.tag || 'Incoming voice call'}
							</p>
							{incomingCaller?.address ? (
								<div className="mt-1">
									<BeamioAddressCapsule
										address={incomingCaller.address}
										leading={<Wallet className="h-3 w-3 shrink-0 text-[#0051d1]" aria-hidden />}
									/>
								</div>
							) : null}
							{incomingCaller?.identityWarning ? (
								<div className="mt-1">
									<p className="truncate text-xs font-semibold text-[#FF453A]">{incomingCaller.claimedTag || 'Unknown tag'}</p>
									{incomingCaller.claimedAddress ? (
										<div className="mt-1">
											<BeamioAddressCapsule
												address={incomingCaller.claimedAddress}
												className="border-red-200 bg-red-50 text-red-700"
												iconClassName="text-red-400"
											/>
										</div>
									) : null}
									<p className="text-[11px] font-semibold text-[#FF453A]">{incomingCaller.identityWarning}</p>
								</div>
							) : null}
						</div>
						<button
							type="button"
							{...rejectVoiceCallTap}
							disabled={incomingVoiceAction !== 'idle'}
							className={`${RELIABLE_TAP_BUTTON_CLASS} pointer-events-auto relative z-10 grid h-11 w-11 shrink-0 touch-manipulation place-items-center rounded-full bg-[#D81720] text-white disabled:cursor-wait disabled:opacity-60`}
							aria-label="Decline incoming voice call"
							aria-busy={incomingVoiceAction === 'declining'}
						>
							{incomingVoiceAction === 'declining'
								? <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
								: <X className="h-5 w-5" strokeWidth={3} aria-hidden />}
						</button>
						<button
							type="button"
							{...acceptVoiceCallTap}
							disabled={incomingVoiceAction !== 'idle'}
							className={`${RELIABLE_TAP_BUTTON_CLASS} pointer-events-auto relative z-10 grid h-11 w-11 shrink-0 touch-manipulation place-items-center rounded-full bg-[#0754D9] text-white disabled:cursor-wait disabled:opacity-60`}
							aria-label="Accept incoming voice call"
							aria-busy={incomingVoiceAction === 'accepting'}
						>
							{incomingVoiceAction === 'accepting'
								? <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
								: <Check className="h-5 w-5" strokeWidth={3} aria-hidden />}
						</button>
					</div>
				</div>
				</>
			) : null}
			{/* iOS 风格 Message Reaction 菜单：仅对收到的消息显示，在 message 上方，内容可左右滚动；一点展开/收缩动画 */}
			<AnimatePresence>
			{reactionUI.open && (
				<motion.div
					key="reaction-menu-layer"
					className="fixed inset-0 z-[200]"
					initial={{ scale: 0, opacity: 0 }}
					animate={{ scale: 1, opacity: 1 }}
					exit={{ scale: 0, opacity: 0 }}
					transition={{
						duration: 0.28,
						ease: [0.22, 0.61, 0.36, 1],
					}}
					style={{
						transformOrigin: `${reactionUI.x}px ${reactionUI.y}px`,
					}}
				>
					<div
						className="absolute inset-0"
						aria-hidden
						onClick={closeReactionBar}
						onTouchStart={closeReactionBar}
					/>
					<div
						className="fixed z-[201] flex flex-col items-center pointer-events-none ml-4"
						style={{
							left: reactionUI.x,
							top: reactionUI.y,
							width: Math.min(280, typeof window !== 'undefined' ? window.innerWidth - 24 : 280),
						}}
					>
						{/* 主菜单：毛玻璃椭圆（恢复点击以操作内部按钮） */}
						<div
							className="relative flex items-center rounded-full bg-black/5 shadow-lg ring-1 ring-black/5 backdrop-blur-sm py-2 px-3 min-w-0 pointer-events-auto"
							style={{ boxShadow: '0 4px 24px rgba(0,0,0,0.12)' }}
							onClick={e => e.stopPropagation()}
						>
							<div className="flex gap-0.5 overflow-x-auto overflow-y-hidden scrollbar-hide w-full max-w-[280px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
								{REACTIONS.map(({ key, label }) => (
									<button
										key={key}
										type="button"
										className="flex-shrink-0 w-9 h-9 rounded-full grid place-items-center text-xl active:scale-95 transition-transform hover:bg-black/5"
										onClick={() => {
											if (reactionUI.messageId) sendReaction(reactionUI.messageId, key)
										}}
										aria-label={key}
									>
										{label}
									</button>
								))}
							</div>
						</div>
					</div>

					{/* iOS 风格上下文菜单：在被长按气泡下方（位置空间不足时上移），与点赞 bar 并存 */}
					{(() => {
						const rect = reactionUI.rect
						if (!rect) return null
						const vw = typeof window !== 'undefined' ? window.innerWidth : 375
						const vh = typeof window !== 'undefined' ? window.innerHeight : 667
						const menuW = Math.min(244, vw - 24)
						// 以 item 为界：菜单始终在气泡下方、左对齐气泡左缘
						const menuLeft = clamp(rect.left, 12, vw - menuW - 12)
						const menuTop = clamp(rect.bottom + MENU_GAP, 12, vh - MENU_EST_H - 16)
						const hasText = !!(reactionUI.text && reactionUI.text.trim())
						const tsLabel = reactionUI.createdAt ? formatTimeLabel(reactionUI.createdAt) : ''
						return (
							<div
								className="fixed z-[202] pointer-events-auto"
								style={{ left: menuLeft, top: menuTop, width: menuW }}
								onClick={e => e.stopPropagation()}
							>
								<div className="overflow-hidden rounded-2xl bg-white/95 backdrop-blur-xl ring-1 ring-black/5 shadow-[0_12px_40px_rgba(15,23,42,0.18)] text-[15px] text-slate-900">
									<button
										type="button"
										onClick={handleReplyToMessage}
										className="flex w-full items-center justify-between gap-3 px-4 py-3 active:bg-black/5"
									>
										<span className="font-medium">Reply</span>
										<CornerUpLeft className="h-[18px] w-[18px] text-slate-500" strokeWidth={2} />
									</button>
									{hasText && (
										<>
											<div className="h-px bg-black/5" />
											<button
												type="button"
												onClick={handleCopyMessageText}
												className="flex w-full items-center justify-between gap-3 px-4 py-3 active:bg-black/5"
											>
												<span className="font-medium">Copy Text</span>
												<Copy className="h-[18px] w-[18px] text-slate-500" strokeWidth={2} />
											</button>
										</>
									)}
									{tsLabel && (
										<>
											<div className="h-px bg-black/10" />
											<div className="px-4 py-2.5 text-[12px] text-slate-400">{tsLabel}</div>
										</>
									)}
									<div className="h-px bg-black/5" />
									<button
										type="button"
										onClick={handleDeleteMessage}
										className="flex w-full items-center justify-between gap-3 px-4 py-3 active:bg-rose-50"
									>
										<span className="font-medium text-rose-600">Delete</span>
										<Trash2 className="h-[18px] w-[18px] text-rose-500" strokeWidth={2} />
									</button>
								</div>
							</div>
						)
					})()}
				</motion.div>
			)}
			</AnimatePresence>

			{/* 内容区：消息列表 */}
			<div
				className={["absolute inset-0", "bg-[#F1F8ED]"].join(" ")}
				style={{
					// paddingTop: "calc(env(safe-area-inset-top) + 140px)",
					// paddingBottom: "calc(env(safe-area-inset-bottom) + 112px)"
				}}
			>
			{/* 顶部白色渐变蒙版 */}
			<div
				className="absolute left-0 right-0 top-0 h-[10rem] pointer-events-none z-10"
				style={{ background: "linear-gradient(to bottom, rgba(241,248,237,1) 0%, rgba(241,248,237,0) 100%)" }}
				aria-hidden
			/>
			{/* 底部白色渐变蒙版 */}
			{/* The fade only covers the composer area (+1rem): a taller mask washed out the newest bubble. */}
			<div
				className="absolute left-0 right-0 bottom-0 pointer-events-none z-10"
				style={{
					height: "calc(var(--chat-composer-h, 88px) + 1rem)",
					background: "linear-gradient(to top, rgba(241,248,237,1) 0%, rgba(241,248,237,0) 100%)",
				}}
				aria-hidden
			/>
			<div
				ref={setChatScrollRef}
				className="relative h-full overscroll-contain overflow-y-auto px-4 py-4"
				style={{
					// Image/IPFS decoding can change descendants after the first
					// paint. Disable browser scroll anchoring so WebView/browser
					// does not repeatedly compensate the viewport and appear to
					// shake while media messages settle.
					overflowAnchor: 'none',
				}}
				onScroll={() => {
				clearUnreadIfNeeded()
				expandHistoryWindowIfNeeded()
				}}
			>
				{fileDropActive ? (
					<div
						className="fixed inset-0 z-[120] grid place-items-center border-2 border-dashed border-[#1652f0]/70 bg-[#dceaff]/55 backdrop-blur-sm"
						onDragEnter={handleChatFileDragEnter}
						onDragOver={handleChatFileDragOver}
						onDrop={handleChatFileDrop}
					>
						<div className="pointer-events-none rounded-2xl bg-white/85 px-6 py-4 text-center shadow-lg ring-1 ring-white/80">
							<p className="text-base font-semibold text-[#1652f0]">Drop files to attach</p>
							<p className="mt-1 text-xs text-slate-500">Files and folders are encrypted before upload.</p>
						</div>
					</div>
				) : null}
				<div className="min-h-full flex flex-col justify-end">
				<div ref={setChatContentEl} className="mx-auto w-full max-w-[820px]">
					<div aria-hidden className="h-[96px]" />
					{libraryOlderPending ? (
						<div className="py-2 text-center text-xs text-slate-500" role="status">Loading earlier messages…</div>
					) : null}
					<AnimatePresence initial={false}>
							{sections.map(sec => (
									<div key={sec.key}>
									<ChatSectionHeader title={sec.title} />

									{sec.items.map(m => {
										const isMe = m.from === "me"
										const multisigPreview = parseAaMultisigChatPreview(m.text)
										const hasMultisigCard = !!multisigPreview
										const hasCard = !!m.paymentCard
										const hasVoice = !!m.voiceMessage
										const hasCallRecord = !!m.callRecord
										const hasFile = !!m.fileMessage
										const shareUrl =
											!hasMultisigCard && !hasCard && isPrimarilyBeamioShareLinkMessage(m.text)
												? findBeamioShareUrlInText(m.text)
												: null
										const hasShareLinkCard = !!shareUrl
										const genericUrl =
											!hasMultisigCard && !hasCard && !hasShareLinkCard && isPrimarilyHttpUrlMessage(m.text)
												? findHttpUrlInText(m.text)
												: null
										const hasGenericLinkCard = !!genericUrl
										const reactionBadges = (() => {
											const reactions = getReactionsForMessage(m)
											const show = reactions?.slice(-2) ?? []
											if (!show.length) return null
											const hasMyReply = show.some(r => r.from === 'me')
											return (
												<div
													className={`absolute -top-2 -left-2 z-10 flex items-center gap-0.5 rounded-tl-xl rounded-tr-xl rounded-br-xl rounded-bl-[6px] px-1.5 py-1 shadow-lg ring-1 ring-black/5 ${hasMyReply ? 'bg-[#1652f0]/80' : 'bg-slate-100/90'}`}
													aria-hidden
												>
													{show.map((r, i) => (
														<span key={`${r.reactionKey}-${i}`} className="text-base leading-none">
															{REACTIONS.find(x => x.key === r.reactionKey)?.label ?? r.reactionKey}
														</span>
													))}
												</div>
											)
										})()

										return (
										<motion.div
											key={m.id}
											initial={{ opacity: 0, y: 6 }}
											animate={{ opacity: 1, y: 0 }}
											exit={{ opacity: 0, y: 6 }}
											transition={{ type: "spring", stiffness: 520, damping: 40 }}
											className={["w-full flex mb-2", isMe ? "justify-end" : "justify-start"].join(" ")}
										>
											<div className="max-w-[78%] sm:max-w-[62%]">
											{hasCallRecord && m.callRecord ? (
												(() => {
													const liveRecord = findPhoneCallByIds(
														profiles?.[0]?.phoneCalls,
														{
															callId: m.callRecord?.callId,
															sessionId: m.callRecord?.sessionId,
														},
													)
													// Prefer live terminal (declined) over a stale ringing mirror on the message.
													const mergedRecord = mergePhoneCallRecord(m.callRecord, liveRecord) ?? liveRecord ?? m.callRecord
													const startedMs = phoneCallStampMs(mergedRecord.createdAt)
													const ringExpired = mergedRecord.status === 'ringing'
														&& (startedMs === 0 || Date.now() - startedMs > INCOMING_CALL_RING_TIMEOUT_MS + 15_000)
													const record = ringExpired
														? { ...mergedRecord, status: 'timed_out' as const, endedAt: mergedRecord.endedAt || Date.now() }
														: mergedRecord
													const statusText =
														record.status === 'ringing'
															? record.direction === 'outgoing' ? 'Calling…' : 'Incoming call'
															: record.status === 'missed'
																? record.direction === 'incoming' ? 'Missed call' : 'No answer'
																: record.status === 'declined'
																	? record.direction === 'incoming' ? 'Declined' : 'Recipient declined'
																	: record.status === 'busy'
																		? record.direction === 'incoming'
																			? 'Missed call · While on another call'
																			: 'Call failed · On another call'
																	: record.status === 'timed_out'
																		? 'Timed out'
																	: record.status === 'unreachable'
																		? 'Unreachable'
																		: record.status === 'cancelled'
																		? 'Call cancelled'
																		: record.status === 'failed'
																			? 'Call failed'
																			: record.status === 'answered'
																				? record.durationMs ? `Voice call · ${formatVoiceDuration(record.durationMs)}` : 'Voice call'
																				: record.durationMs ? `Call ended · ${formatVoiceDuration(record.durationMs)}` : 'Call ended'
													const statusClass =
														record.status === 'missed' || record.status === 'declined' || record.status === 'busy' || record.status === 'timed_out' || record.status === 'unreachable' || record.status === 'failed'
															? 'text-rose-600'
															: record.status === 'ringing'
																? 'text-[#1652f0]'
																: 'text-slate-600'
													return (
														<div className="flex min-w-[190px] items-center gap-3 rounded-2xl bg-white/90 px-4 py-3 shadow-[0_4px_16px_rgba(15,23,42,0.08)] ring-1 ring-black/5">
															<div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
																record.status === 'missed' || record.status === 'declined' || record.status === 'busy' || record.status === 'timed_out' || record.status === 'unreachable'
																	? 'bg-rose-50'
																	: 'bg-[#e9edff]'
															}`}>
																<Phone className={`h-4.5 w-4.5 ${statusClass}`} strokeWidth={2.25} aria-hidden />
															</div>
															<div className="min-w-0">
																<div className={`text-sm font-semibold ${statusClass}`}>{statusText}</div>
																<div className="mt-0.5 text-[11px] text-slate-400">{formatTimeLabel(record.createdAt)}</div>
															</div>
														</div>
													)
												})()
											) : hasFile && m.fileMessage ? (
												<div
													className="relative"
													onPointerDown={e => {
														if (e.pointerType === "mouse" && e.button !== 0) return
														if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current)
														const target = e.currentTarget as HTMLElement
														pressTimerRef.current = window.setTimeout(() => openReactionBarForElement(m, target, isMe), 450)
													}}
													onPointerUp={() => { if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current); pressTimerRef.current = null }}
													onPointerCancel={() => { if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current); pressTimerRef.current = null }}
													onPointerLeave={() => { if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current); pressTimerRef.current = null }}
													onContextMenu={e => { e.preventDefault(); openReactionBarForElement(m, e.currentTarget as HTMLElement, isMe) }}
												>
													{reactionBadges}
													<ChatFileMessagePlayer manifest={m.fileMessage} isMe={isMe} />
													{isMe ? <div className="absolute -bottom-2 -right-2"><BubbleCornerStatus status={m.status} onRetry={retryTapFor(m, retryFailedSend)} /></div> : null}
												</div>
											) : hasVoice && m.voiceMessage ? (
												<div
													className="relative"
													onPointerDown={e => {
														if (e.pointerType === "mouse" && e.button !== 0) return
														if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current)
														const target = e.currentTarget as HTMLElement
														pressTimerRef.current = window.setTimeout(() => openReactionBarForElement(m, target, isMe), 450)
													}}
													onPointerUp={() => { if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current); pressTimerRef.current = null }}
													onPointerCancel={() => { if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current); pressTimerRef.current = null }}
													onPointerLeave={() => { if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current); pressTimerRef.current = null }}
													onContextMenu={e => { e.preventDefault(); openReactionBarForElement(m, e.currentTarget as HTMLElement, isMe) }}
												>
													{reactionBadges}
													<VoiceMessagePlayer manifest={m.voiceMessage} isMe={isMe} />
													{isMe && (
														<div className="absolute -bottom-2 -right-2">
															<BubbleCornerStatus status={m.status} onRetry={retryTapFor(m, retryFailedSend)} />
														</div>
													)}
												</div>
											) : hasMultisigCard && multisigPreview ? (
												<AaMultisigChatRequestCard
													preview={(() => {
														const stored =
															walletEoa && multisigPreview.taskId
																? getAaMultisigTaskAny(walletEoa, multisigPreview.taskId)
																: null
														if (!stored || !walletEoa) return multisigPreview
														return enrichMultisigChatPreview(
															multisigPreview,
															stored,
															walletEoa
														)
													})()}
													timeLabel={fmtTime(getMsgTs(m))}
													isMe={isMe}
													onOpen={() =>
														openMultisigFromChat(
															m.text,
															isMe,
															multisigPreview.taskId,
															multisigPreview.aaAccount
														)
													}
												/>
											) : hasCard ? (
												<div
													className="relative"
													onPointerDown={e => {
														if (e.pointerType === "mouse" && e.button !== 0) return
														if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current)
														const target = e.currentTarget as HTMLElement
														pressTimerRef.current = window.setTimeout(() => {
															openReactionBarForElement(m, target, isMe)
														}, 450)
													}}
													onPointerUp={() => {
														if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current)
														pressTimerRef.current = null
													}}
													onPointerCancel={() => {
														if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current)
														pressTimerRef.current = null
													}}
													onPointerLeave={() => {
														if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current)
														pressTimerRef.current = null
													}}
													onContextMenu={e => {
														e.preventDefault()
														openReactionBarForElement(m, e.currentTarget as HTMLElement, isMe)
													}}
												>
												{(() => {
													const reactions = getReactionsForMessage(m)
													const show = reactions?.slice(-2) ?? []
													if (!show.length) return null
													const hasMyReply = show.some(r => r.from === 'me')
													return (
														<div
															className={["absolute -top-2 -left-2 z-10 flex items-center gap-0.5 rounded-tl-xl rounded-tr-xl rounded-br-xl rounded-bl-[6px] px-1.5 py-1 shadow-lg ring-1 ring-black/5", hasMyReply ? "bg-[#1652f0]/80" : "bg-slate-100/15"].join(" ")}
															style={{ boxShadow: '0 3px 12px rgba(0,0,0,0.2)' }}
															aria-hidden
														>
															{show.map((r, i) => {
																const label = REACTIONS.find(x => x.key === r.reactionKey)?.label ?? r.reactionKey
																return <span key={`${r.reactionKey}-${i}`} className="text-base leading-none" title={r.reactionKey}>{label}</span>
															})}
														</div>
													)
												})()}
												{m.paymentCard!.cardType === "paymentRequest" ? (
													(() => {
														const prCancelled = m.sendId ? cancelledPaymentRequestSendIds.has(m.sendId) : false
														const prPaid = m.sendId ? paidPaymentRequestMap.has(m.sendId) : false
														const prDeclineLoading = declineLoadingForSendId === (m.sendId ?? m.id ?? '')
														const prPayConfirm = !isMe && !prCancelled && !prPaid && payConfirmForSendId === (m.sendId ?? m.id ?? '')
														const pc = m.paymentCard!
														// USDC amount: for USDC request use stored value; for fiat convert at current rate when receiver clicks Pay
														const usdcForConfirm = pc.currency === 'USDC'
															? Number(pc.usdcAmount || 0)
															: (() => { const rate = fxRateUSDCToCurrency(pc.currency); return rate > 0 ? Number(pc.amount) / rate : 0 })()
														const usdcStr = Number.isFinite(usdcForConfirm) ? usdcForConfirm.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'
														const prLoading = payTransferLoading === (m.sendId ?? m.id ?? '')
														let actionBlock: React.ReactNode
														if (prPaid) {
															const paidInfo = m.sendId ? paidPaymentRequestMap.get(m.sendId) : null
															const hash = paidInfo?.hash ?? ''
															actionBlock = (
																<>
																	<div className="flex items-center justify-center gap-2 rounded-xl bg-emerald-50 border border-emerald-200/80 py-3 px-4">
																		<CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-600" />
																		<span className="text-[13px] font-semibold text-emerald-700">Payment Sent</span>
																	</div>
																	{hash && (
																		<div className="flex items-center gap-1.5 rounded-lg bg-slate-100 px-2 py-1 mt-2">
																			<code className="flex-1 text-[10px] text-slate-600 truncate" title={hash}>{hash.slice(0, 10)}…{hash.slice(-8)}</code>
																			<button type="button" onClick={() => navigator.clipboard.writeText(hash)} className="p-1 text-slate-500 hover:text-slate-700" aria-label={tu('copy')}><Copy className="w-3.5 h-3.5" /></button>
																			<button type="button" onClick={() => openExternalUrl(baseExplorerTxUrl(hash))} className="p-1 text-slate-500 hover:text-slate-700" aria-label="Open explorer"><ExternalLink className="w-3.5 h-3.5" /></button>
																		</div>
																	)}
																</>
															)
														} else if (prCancelled) {
															actionBlock = null
														} else if (prPayConfirm) {
															const insufficientBalance = Number(usdcbalance) < usdcForConfirm
															actionBlock = (
																<div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5 space-y-2">
																	<div className="text-[11px] text-slate-600 leading-tight">
																		Pay with EOA account USDC (converted at current rate): <span className="font-semibold tabular-nums">{usdcStr} USDC</span>
																	</div>
																	{insufficientBalance && (
																		<div className="text-[11px] font-medium text-amber-600 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">{tu('insufficient_balance')}</div>
																	)}
																	{payTransferError && (
																		<div className="text-[11px] font-medium text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1.5">{payTransferError}</div>
																	)}
																	<div className="flex gap-2">
																		<button type="button" onClick={() => { setPayConfirmForSendId(null); setPayTransferError(null); }} disabled={prLoading} className="flex-1 py-2 rounded-lg text-xs font-semibold text-slate-600 bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-50">{tu('cancel')}</button>
																		{!insufficientBalance && (
																		<button type="button" disabled={prLoading} onClick={() => {
																			if (!m.sendId) return
																			const origAmountStr = (pc.currency === 'JPY' || pc.currency === 'TWD') ? String(Math.round(Number(pc.amount))) : Number(pc.amount).toFixed(2)
																			executePaymentRequestTransfer(m.sendId, usdcForConfirm, toAddress, pc.currency, origAmountStr)
																		}} className="flex-1 py-2 rounded-lg text-xs font-semibold text-white bg-[#1652f0] hover:opacity-90 disabled:opacity-70 flex items-center justify-center gap-1.5">
																			{prLoading ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Sending…</> : tu('confirm')}
																		</button>
																		)}
																	</div>
																</div>
															)
														} else {
															// 发送方(请求方)：只显示 Cancel；接收方：只显示 Decline + Pay
															actionBlock = (
																<div className="flex gap-2">
																	{isMe ? (
																		<button
																			type="button"
																			disabled={prDeclineLoading}
																			onClick={() => m.sendId && !prDeclineLoading && sendPaymentRequestCancel(m.sendId)}
																			className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-70 flex items-center justify-center gap-1.5"
																		>
																			{prDeclineLoading ? <><Loader2 className="w-4 h-4 animate-spin shrink-0" /> Cancelling…</> : '取消'}
																		</button>
																	) : (
																		<>
																			<button
																				type="button"
																				disabled={prDeclineLoading}
																				onClick={() => m.sendId && !prDeclineLoading && sendPaymentRequestCancel(m.sendId)}
																				className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-70 flex items-center justify-center gap-1.5"
																			>
																				{prDeclineLoading ? <><Loader2 className="w-4 h-4 animate-spin shrink-0" /> Declining…</> : 'Decline'}
																			</button>
																			{!prDeclineLoading && (
																				<button
																					type="button"
																					onClick={() => setPayConfirmForSendId(m.sendId ?? m.id ?? '')}
																					className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-white bg-[#1652f0] hover:opacity-90"
																				>{tu('pay')}</button>
																			)}
																		</>
																	)}
																</div>
															)
														}
														const timeLabel = prPaid && m.sendId && paidPaymentRequestMap.has(m.sendId)
															? formatTimeLabel(paidPaymentRequestMap.get(m.sendId)!.createdAt)
															: prCancelled && m.sendId && cancelledPaymentRequestMap.has(m.sendId)
																? formatTimeLabel(cancelledPaymentRequestMap.get(m.sendId)!)
																: formatTimeLabel(pc.timeStamp)
														const headerIcon = prPaid ? (
															<div className="w-10 h-10 rounded-full bg-emerald-100 border border-emerald-200 flex items-center justify-center shrink-0">
																<CheckCircle2 className="w-5 h-5 text-emerald-600" strokeWidth={2.2} />
															</div>
														) : prCancelled ? (
															<div className="w-10 h-10 rounded-full bg-red-100 border border-red-200 flex items-center justify-center shrink-0">
																<X className="w-5 h-5 text-red-600" strokeWidth={2.5} />
															</div>
														) : (
															<div className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center shrink-0">
																<DollarSign className="w-5 h-5 text-slate-600" strokeWidth={2.2} />
															</div>
														)
														const headerTitle = prPaid ? 'Paid via Beamio' : prCancelled ? 'Request Declined' : 'Payment Request'
														const amountStr = `${fiatPrefix(pc.currency)}${Number(pc.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
														return (
													<div className={`w-[280px] max-w-full rounded-[22px] bg-white text-slate-900 shadow-[0_6px_18px_rgba(2,6,23,0.10)] ring-1 ring-black/5 overflow-hidden ${isMe ? "ml-auto" : "mr-auto"}`}>
														<div className="p-4">
															<div className="flex items-start justify-between gap-2 mb-3">
																<div className="flex items-center gap-2 min-w-0">
																	{headerIcon}
																	<div className="min-w-0">
																		<div className="font-bold text-[15px] text-slate-900">{headerTitle}</div>
																		<div className="text-[11px] text-slate-500 truncate">
																			{prCancelled && m.sendId && cancelledPaymentRequestMap.has(m.sendId)
																				? formatTimeLabel(cancelledPaymentRequestMap.get(m.sendId)!)
																				: (pc.walletLabel ?? 'Main Wallet • EOA')}
																		</div>
																	</div>
																</div>
																<span className="text-[11px] text-slate-400 shrink-0">{timeLabel}</span>
															</div>
															<div className="text-center mb-1">
																<div className="text-[22px] font-bold text-slate-900">{amountStr}</div>
															</div>
															{(pc.memo ?? pc.title) && (
																<div className="text-center text-[13px] text-slate-500 mb-3">{pc.memo ?? pc.title}</div>
															)}
															{actionBlock}
															<div className="flex items-center justify-between mt-3 pt-3 border-t border-slate-100">
																<span className="text-[10px] font-semibold text-slate-400 tracking-wider uppercase">由 Beamio 安全保护</span>
																<button type="button" className="p-1 text-slate-400 hover:text-slate-600" aria-label="More">
																	<MoreHorizontal className="w-4 h-4" />
																</button>
															</div>
														</div>
													</div>
														)
													})()
												) : m.paymentCard!.cardType === "merchantGift" ? (
													(() => {
														const pc = m.paymentCard!
														const claimUrl = (pc.requestUrl || pc.cashcodeUrl || '').trim()
														const amountStr = `${fiatPrefix(pc.currency)}${Number(pc.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
														const openGiftClaim = () => {
															if (!claimUrl) return
															// Same path as global search paste → App opens MerchantGiftClaimSheet
															setScanData(claimUrl)
														}
														return (
															<button
																type="button"
																onClick={openGiftClaim}
																className={`w-[280px] max-w-full overflow-hidden rounded-[18px] bg-gradient-to-br from-[#2f2b27] via-[#25221e] to-[#1a1816] text-left text-[#faf9fe] shadow-[0_8px_24px_rgba(2,6,23,0.28)] ring-1 ring-white/10 transition active:scale-[0.99] ${isMe ? 'ml-auto' : 'mr-auto'}`}
															>
																<div className="flex items-center justify-between gap-2 px-3.5 pb-2 pt-3">
																	<div className="flex min-w-0 items-center gap-1.5">
																		<Gift className="h-3.5 w-3.5 shrink-0 text-white" aria-hidden />
																		<span className="truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-white/90">
																			Direct asset drop
																		</span>
																	</div>
																	<span className="shrink-0 font-mono text-[10px] tracking-wide text-white/45">
																		{formatTimeLabel(pc.timeStamp)}
																	</span>
																</div>
																{pc.imageUrl ? (
																	<div className="mx-3 mb-3 h-28 overflow-hidden rounded-xl">
																		<IpfsImg src={pc.imageUrl} alt="" className="h-full w-full object-cover" />
																	</div>
																) : null}
																<div className="mx-3 mb-3 overflow-hidden rounded-xl bg-gradient-to-r from-slate-300/25 via-purple-300/20 to-slate-200/15 px-3 py-3">
																	<div className="flex items-start justify-between gap-2">
																		<div className="min-w-0">
																			<span className="inline-flex rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-white/80">
																				Gift
																			</span>
																			<p className="mt-1.5 truncate text-[13px] font-semibold text-white">
																				{pc.title || 'Merchant gift'}
																			</p>
																		</div>
																		<span className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-white/70">
																			Gift voucher
																		</span>
																	</div>
																</div>
																<div className="px-3.5 pb-3.5">
																	<p className="text-[10px] font-semibold uppercase tracking-wider text-[#baa479]">
																		Gift card value
																	</p>
																	<p className="mt-0.5 text-[22px] font-bold tracking-tight text-white">
																		{amountStr}
																	</p>
																	<p className="mt-1 text-[11px] text-white/55">
																		Tap to claim to your vault
																	</p>
																</div>
															</button>
														)
													})()
												) : (
												<MessageSendReceiveCard
													variant={
														m.paymentCard!.cardType === "membershipActivated"
															? "membershipActivated"
															: m.paymentCard!.cashcodeUrl
																? "cashcode"
																: isMe
																	? "sent"
																	: "received"
													}
													status="Completed"
													amount={m.paymentCard!.amount}
													usdcAmount={m.paymentCard!.usdcAmount}
													cashcodeUrl={m.paymentCard!.cashcodeUrl}
													title={m.paymentCard!.title}
													timeLabel={formatTimeLabel(m.paymentCard!.timeStamp)}
													onMenu={() => {}}
													currency={m.paymentCard!.currency}
													className={isMe ? "ml-auto" : "mr-auto"}
													statusLabel={m.paymentCard!.cardType === "membershipActivated" ? m.paymentCard!.statusLabel : undefined}
													onViewInvoice={m.paymentCard!.cardType === "membershipActivated" ? () => { /* TODO: 跳转发票/详情 */ } : undefined}
												/>
												)}

													{isMe && (
														<div className="absolute -bottom-2 -right-2">
														<BubbleCornerStatus
															status={m.status}
															onRetry={() => { if (m.status !== "failed") return; void retryFailedSend(m) }}
														/>
														</div>
													)}
												</div>
											) : hasShareLinkCard && shareUrl ? (
												<div className="relative">
													<ChatShareLinkPreviewCard
														shareUrl={shareUrl}
														timeLabel={fmtTime(getMsgTs(m))}
														isMe={isMe}
														onOpen={() => {
															const nav = resolveBeamioShareInAppNavigation(shareUrl)
															if (nav) {
																navigate({ pathname: nav.pathname, search: nav.search })
																return
															}
															void openExternalUrl(shareUrl)
														}}
													/>
													{isMe && (
														<div className="absolute -bottom-2 -right-2">
															<BubbleCornerStatus
																status={m.status}
																onRetry={() => { if (m.status !== "failed") return; void retryFailedSend(m) }}
															/>
														</div>
													)}
												</div>
											) : hasGenericLinkCard && genericUrl ? (
												<div className="relative">
													<ChatGenericLinkPreviewCard
														url={genericUrl}
														timeLabel={fmtTime(getMsgTs(m))}
														isMe={isMe}
														onOpen={() => {
															void openExternalUrl(genericUrl)
														}}
													/>
													{isMe && (
														<div className="absolute -bottom-2 -right-2">
															<BubbleCornerStatus
																status={m.status}
																onRetry={() => { if (m.status !== "failed") return; void retryFailedSend(m) }}
															/>
														</div>
													)}
												</div>
											) : (
												<div
												className={[
													"relative",
													"px-3.5 py-2.5",
													"rounded-[18px]",
													"shadow-[0_8px_22px_rgba(15,23,42,0.08)]",
													isMe
													? "bg-[#1652f0] text-white rounded-br-[10px]"
													: "bg-white text-slate-900 ring-1 ring-black/5 rounded-bl-[10px]"
												].join(" ")}
												onPointerDown={e => {
													if (e.pointerType === "mouse" && e.button !== 0) return
													if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current)
													const target = e.currentTarget as HTMLElement
													pressTimerRef.current = window.setTimeout(() => {
														openReactionBarForElement(m, target, isMe)
													}, 450)
												}}
												onPointerUp={() => {
													if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current)
													pressTimerRef.current = null
												}}
												onPointerCancel={() => {
													if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current)
													pressTimerRef.current = null
												}}
												onPointerLeave={() => {
													if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current)
													pressTimerRef.current = null
												}}
												onContextMenu={e => {
													e.preventDefault()
													openReactionBarForElement(m, e.currentTarget as HTMLElement, isMe)
												}}
												>
												{(() => {
													const reactions = getReactionsForMessage(m)
													const show = reactions?.slice(-2) ?? []
													if (!show.length) return null
													const hasMyReply = show.some(r => r.from === 'me')
													return (
														<div
															className={["absolute -top-2 -left-2 z-10 flex items-center gap-0.5 rounded-tl-xl rounded-tr-xl rounded-br-xl rounded-bl-[6px] px-1.5 py-1 shadow-lg ring-1 ring-black/5", hasMyReply ? "bg-[#1652f0]/30" : "bg-slate-100/25"].join(" ")}
															style={{ boxShadow: '0 3px 12px rgba(0,0,0,0.2)' }}
															aria-hidden
														>
															{show.map((r, i) => {
																const label = REACTIONS.find(x => x.key === r.reactionKey)?.label ?? r.reactionKey
																return <span key={`${r.reactionKey}-${i}`} className="text-base leading-none" title={r.reactionKey}>{label}</span>
															})}
														</div>
													)
												})()}
												{m.quote?.text && (
													<div
														className={[
															"mb-1.5 rounded-lg border-l-2 pl-2 pr-2 py-1 text-[12px] leading-snug line-clamp-2",
															isMe
																? "border-white/60 bg-white/15 text-white/85"
																: "border-[#1652f0]/50 bg-slate-100 text-slate-500"
														].join(" ")}
													>
														{m.quote.text}
													</div>
												)}
												<div className="whitespace-pre-wrap break-words text-[14px] leading-relaxed">
													{m.text}
												</div>

												{isMe && (
													<BubbleCornerStatus
													status={m.status}
													onRetry={() => { if (m.status !== "failed") return; void retryFailedSend(m) }}
													/>
												)}
												</div>
											)}

											{!isMe && m.claimedFrom ? (
												<div
													role="alert"
													className="mt-1 flex max-w-full items-start gap-1.5 rounded-xl border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-semibold text-red-700"
												>
													<AlertTriangle className="mt-[1px] h-3.5 w-3.5 shrink-0" aria-hidden />
													<span className="min-w-0 break-all">
														Unverified sender claim: this message says it is from {m.claimedFrom}, but it was signed by this contact.
													</span>
												</div>
											) : null}
											<div className={["mt-1 flex items-center gap-2", isMe ? "justify-end" : "justify-start"].join(" ")}>
												<span className="text-[11px] text-slate-400">
												{fmtTime(getMsgTs(m))}
												</span>

												{!isMe && m.sendId && unsavedInboundIds.has(m.sendId) && (
													<span data-testid="inbound-not-saved" className="text-[11px] text-amber-700">{tu('chat.status.not_saved')}</span>
												)}
												{!isMe && m.sendId && remoteUnsentInboundIds.has(m.sendId) && (
													<span data-testid="inbound-remote-pending" className="text-[11px] text-amber-700">{tu('chat.status.remote_pending')}</span>
												)}
												{isMe && (
												<span className="text-[11px]">
													{m.status === "sending" && <span className="text-slate-400">{sendStatusLabel(m.status, !!nodeWaiterRef.current?.has(m.id as string))}</span>}
													{m.status === "sent" && <span className="text-slate-400">Sent</span>}
													{m.status === "delivered" && <span className="text-[#1652f0]">Delivered</span>}
													{(m.status === "sent" || m.status === "delivered") && m.sendId && backupPendingIds.has(m.sendId) && <span className="ml-1 text-amber-700">{tu(LIBRARY_BACKUP_NOTICE_COPY_KEY)}</span>}
													{m.status === "failed" && (
													<button
														type="button"
														onClick={() => void retryFailedSend(m)}
														className="text-rose-600 underline underline-offset-2"
													>
														Failed · Tap to retry</button>
													)}{m.sendError && m.status === "failed" && <span className="ml-1 text-[11px] text-rose-600">{sendFailedDetailText(m.sendError)}</span>}
													{m.status === "first_fetch_pending" && m.id && heldBubbleOf(m) === "trusted_resend" && (
														<span className="ml-1 inline-flex flex-col gap-1 text-[11px]">
															<span className="text-emerald-700">{chatHeldLabelText("trusted_resend")}</span>
															<span className="inline-flex gap-2">
																<button type="button" className="text-[#1652f0] underline" onClick={() => void retryHeldSend(m.id as string, 'fresh')}>{tu("chat.held.action.retry")}</button>
															</span>
														</span>
													)}
													{m.status === "first_fetch_pending" && m.id && heldBubbleOf(m) !== "trusted_resend" && (
														<span className="ml-1 inline-flex flex-col gap-1 text-[11px]">
															<span className="text-amber-700">{chatHeldLabelText("first_fetch_pending")}</span>
															{m.sendFingerprint && (<span className="font-mono break-all text-[10px] text-slate-600">{tu("chat.held.fingerprint.caption")}: {formatFingerprintForCompare(m.sendFingerprint)}</span>)}
															<span className="inline-flex gap-2">
																<button type="button" className="text-[#1652f0] underline" onClick={() => void retryHeldSend(m.id as string, 'verify')}>{tu("chat.held.action.verify")}</button>
															</span>
														</span>
													)}
													{m.status === "fingerprint_changed" && m.id && (
														<span className="ml-1 inline-flex flex-col gap-1 text-[11px]">
															<span className="text-amber-700">{chatHeldLabelText("fingerprint_changed")}</span>
															{m.sendFingerprint && (<span className="font-mono break-all text-[10px] text-slate-600">{tu("chat.held.fingerprint.caption")}: {formatFingerprintForCompare(m.sendFingerprint)}</span>)}
															<span className="inline-flex gap-2">
																<button type="button" className="text-[#1652f0] underline" onClick={() => void retryHeldSend(m.id as string, 'accept')}>{tu("chat.held.action.accept")}</button>
															</span>
														</span>
													)}
													{m.status === "route_unconfirmed" && m.id && (
														<span className="ml-1 inline-flex gap-2 text-[11px]">
															<span className="text-amber-700">{chatHeldLabelText("route_unconfirmed")}</span>
															<button type="button" className="text-[#1652f0] underline" onClick={() => void retryHeldSend(m.id as string, 'fresh')}>{tu("chat.held.action.retry")}</button>
															<button type="button" className="text-rose-600 underline" onClick={() => void retryHeldSend(m.id as string, 'cached')}>{tu("chat.held.action.send_anyway")}</button>
														</span>
													)}
																										{m.status === "sent" && m.sentViaUnconfirmedRoute && <span className="ml-1 text-[11px] text-amber-700">(unconfirmed route)</span>}
													{m.id && bubbleNotes[m.id as string] && <span className="ml-1 text-[11px] text-rose-600">{bubbleNotes[m.id as string]}</span>}
												</span>
												)}
											</div>
											</div>
										</motion.div>
										)
									})}
									</div>
								))}
							</AnimatePresence>

					{/* ✅ 关键：底部 spacer —— 随输入栏实际高度变化（附件 chip / 多行 / 回复条），保证最后一条完整可见 */}
					<div aria-hidden style={{ height: "max(96px, calc(var(--chat-composer-h, 88px) + 1.5rem))" }} />
					{/* 长按底部消息时临时增加的额外空间，确保菜单完整显示 */}
					{menuBottomSpacer > 0 && <div aria-hidden style={{ height: menuBottomSpacer }} />}
				</div>
				</div>
			</div>
			</div>

			{/* 底部：输入栏（iOS 毛玻璃 + pill） */}
			<div
				ref={setComposerEl}
				className={[
					"fixed left-0 right-0 bottom-0 z-50",
					// On the keyboard there is no home indicator to clear.
					keyboardCovers ? "pb-0" : "pb-[env(safe-area-inset-bottom)]"
				].join(" ")}
				onDragEnter={handleChatFileDragEnter}
				onDragOver={handleChatFileDragOver}
				onDrop={handleChatFileDrop}
			>
				<div className={["bg-white/0"].join(" ")}>
					<div className="relative">
						<div className="mx-auto w-full max-w-[820px] px-3 pt-3 pb-4">
						{cameraStream ? (
							<div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 px-4 backdrop-blur-sm">
								<div className="w-full max-w-lg overflow-hidden rounded-3xl bg-white p-3 shadow-2xl">
									<video
										ref={cameraPreviewRef}
										className="aspect-[3/4] w-full rounded-2xl bg-black object-cover"
										autoPlay
										muted
										playsInline
									/>
									<div className="mt-3 flex items-center justify-between gap-3">
										<button
											type="button"
											onClick={closeChatCamera}
											className="rounded-full px-4 py-2 text-sm font-semibold text-slate-600 ring-1 ring-slate-200"
										>
											Cancel
										</button>
										<button
											type="button"
											onClick={() => cameraRecording ? stopChatCameraRecording() : startChatCameraRecording(cameraPreviewRef.current as HTMLVideoElement)}
											className="rounded-full bg-[#1652f0] px-5 py-2 text-sm font-semibold text-white"
										>
											{cameraRecording ? 'Stop' : 'Record video'}
										</button>
									</div>
								</div>
							</div>
						) : null}
						{chatCryptoNotice !== null && (
							<div role={chatCryptoNotice === 'chat_crypto_still_retrying' ? 'alert' : 'status'} className="mb-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
								<p>{tu(chatCryptoNotice)}</p>
							</div>
						)}
						{verifyPrompt && (
							<div role="dialog" aria-label={tu('chat.verify_once.title')} className="mb-2 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-[13px] text-slate-800">
								<p className="font-semibold">{tu('chat.verify_once.title')}</p>
								<p className="mt-1">{tu('chat.verify_once.body')}</p>
								<p className="mt-2 break-all font-mono text-[12px]">{tu('chat.held.fingerprint.caption')}: {formatFingerprintForCompare(verifyPrompt.fingerprint)}</p>
								<p className="mt-1 text-[12px] text-slate-600">{tu('chat.verify_once.hint')}</p>
								<div className="mt-2 flex gap-3">
									<button type="button" className="text-[#1652f0] underline" onClick={confirmVerifyPrompt}>{tu('chat.verify_once.action')}</button>
									<button type="button" className="text-slate-600 underline" onClick={dismissVerifyPrompt}>{tu('chat.verify_once.later')}</button>
								</div>
							</div>
						)}
						{chatError && (
							<div role="alert" className="mb-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-700">
								{chatError}
								<button type="button" className="ml-2 underline" onClick={() => setChatError(null)}>Dismiss</button>
							</div>
						)}
						{voiceError && !voiceRelayOpenFailed && (
							<div role="alert" className="mb-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-700">
								{voiceError}
								<button type="button" className="ml-2 underline" onClick={() => setVoiceError(null)}>Dismiss</button>
							</div>
						)}
						{isRecordingVoice && (
							<div className="mb-2 rounded-xl border border-rose-200 bg-white/85 px-3 py-2 text-[13px] text-rose-700">
								<div className="flex items-center justify-between gap-3">
									<span>
										Recording voice message · {formatVoiceDuration(voiceDurationMs)} ·{' '}
										{formatVoiceBytes(voiceRecordedBytes)}
									</span>
									<button type="button" className="shrink-0 font-semibold underline" onClick={() => void finishVoiceRecording()}>
										Stop
									</button>
								</div>
								<div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-rose-100" aria-hidden>
									<div
										className="h-full rounded-full bg-rose-500 transition-[width] duration-300"
										style={{
											width: `${Math.min(100, Math.max(2, (voiceRecordedBytes / VOICE_MAX_AUDIO_BYTES) * 100))}%`,
										}}
									/>
								</div>
								<div className="mt-1.5 h-8 overflow-hidden rounded-md bg-[#fff4f7]/70" aria-label="Current recording volume">
									<svg
										viewBox="0 0 240 32"
										preserveAspectRatio="none"
										className="h-full w-full"
										role="img"
										aria-label="Live recording waveform"
									>
										<path d={voiceWaveformPath(voiceLevelSamples)} fill="rgba(225,29,72,0.58)" />
										<path d="M 0 16 L 240 16" stroke="rgba(225,29,72,0.28)" strokeWidth="0.5" />
									</svg>
								</div>
							</div>
						)}
						{replyTo && (
							<div className="mb-2 flex items-center gap-2 rounded-2xl bg-white/70 backdrop-blur-xl ring-1 ring-black/5 px-3 py-2 shadow-[0_4px_16px_rgba(15,23,42,0.06)]">
								<CornerUpLeft className="h-4 w-4 shrink-0 text-[#1652f0]" strokeWidth={2.2} />
								<div className="min-w-0 flex-1">
									<div className="text-[11px] font-semibold text-[#1652f0]">
										{replyTo.from === 'me' ? 'Replying to yourself' : 'Replying'}
									</div>
									<div className="truncate text-[12px] text-slate-500">{replyTo.text || '…'}</div>
								</div>
								<button
									type="button"
									tabIndex={-1}
									onClick={() => setReplyTo(null)}
									className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-slate-400 active:scale-95 hover:bg-black/5"
									aria-label="Cancel reply"
								>
									<X className="h-4 w-4" strokeWidth={2.4} />
								</button>
							</div>
						)}
						{nativeCameraProcessing ? (
							<div role="status" aria-live="polite" className="mb-2 flex items-center gap-2 rounded-xl bg-blue-50 px-3 py-2 text-[12px] text-blue-700">
								<Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
								<span>Processing your camera video… Please wait.</span>
							</div>
						) : null}
						{fileError ? <div role="alert" className="mb-2 rounded-xl bg-rose-50 px-3 py-2 text-[12px] text-rose-700">{fileError}</div> : null}
						<div>
						<input ref={fileInputRef} type="file" multiple hidden onChange={event => { void addChatFiles(Array.from(event.target.files || []), null, 'picker'); event.currentTarget.value = '' }} />
						<input ref={photoInputRef} type="file" accept="image/*,video/*" multiple hidden onChange={event => { void addChatFiles(Array.from(event.target.files || []), null, 'picker'); event.currentTarget.value = '' }} />
						<input ref={cameraInputRef} type="file" accept="video/*" capture="environment" hidden onChange={event => { void addChatFiles(Array.from(event.target.files || []), null, 'picker'); event.currentTarget.value = '' }} />
						<div className="flex items-center gap-2">
							<PlusActionMenu
								open={plusOpen}
								onClose={() => setPlusOpen(false)}
								anchorRef={plusBtnRef}
								onAttachFiles={() => fileInputRef.current?.click()}
								onSelectPhotos={() => {
									// an earlier error must not stay on screen over the result of this pick
									setFileError(null)
									const requestId = `photo-${Date.now()}`
									if (!requestNativePhotoPicker({ requestId })) photoInputRef.current?.click()
								}}
								onCaptureCamera={openChatCamera}
								
							/>
								{/* ✅ 输入框：内部放 send 按钮 */}
								<div
									className={[
									"relative flex-1 min-w-0",
									"rounded-[22px]",
									"bg-white/60 backdrop-blur-xl",
									"ring-1 ring-black/5",
									"shadow-[inset_0_1px_0_rgba(255,255,255,0.9)]"
									].join(" ")}
								>
									{fileJobs.length || (voiceDraftBlob && !isRecordingVoice) ? (
										<div className="relative mx-2 flex flex-wrap items-center justify-start gap-1.5 pt-2">
											{voiceDraftBlob && !isRecordingVoice ? (
												<div className="inline-flex h-11 max-w-[min(100%,22rem)] items-center gap-2 rounded-2xl bg-white/75 px-3 ring-1 ring-black/5 backdrop-blur-xl">
													<span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#dceaff] text-[#1652f0]" aria-hidden>
														<Mic className="h-4 w-4" strokeWidth={2.3} />
													</span>
													<div className="min-w-0">
														<p className="truncate text-[13px] font-semibold text-slate-700">Voice message</p>
														<p className="text-[11px] text-slate-500">{formatVoiceDuration(voiceHeld?.durationMs ?? 0)} · {formatVoiceBytes(voiceHeld?.recording.size ?? 0)}</p>
													</div>
													<button type="button" tabIndex={-1} disabled={voiceSending} onClick={cancelVoiceDraft} aria-label="Delete voice message" className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50">
														<X className="h-4 w-4" strokeWidth={2.4} />
													</button>
												</div>
											) : null}
											{fileJobs.map(job => (
												<div key={job.id} className="inline-flex h-11 max-w-[min(100%,22rem)] items-center gap-2 rounded-2xl bg-white/75 px-3 ring-1 ring-black/5 backdrop-blur-xl">
													{job.thumbnailUrl ? (
														<div className="relative h-8 w-10 shrink-0 overflow-hidden rounded-lg bg-slate-100">
															<img src={job.thumbnailUrl} alt={job.name} className="h-full w-full object-cover" />
															{job.files.length === 1 && job.files[0].type.startsWith('video/') ? (
																<span className="absolute inset-0 grid place-items-center">
																	<span className="grid h-6 w-6 place-items-center rounded-full bg-black/60 text-white">
																		<Play className="ml-0.5 h-3 w-3 fill-current" />
																	</span>
																</span>
															) : null}
														</div>
													) : null}
													<div className="min-w-0 flex-1">
														<p className="flex min-w-0 items-center gap-1.5 truncate text-[13px] font-semibold text-slate-700">
															<span className="truncate">{folderDisplayName(job.name) || job.name}</span>
															{job.sendWaiting ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-slate-400" aria-hidden /> : null}
														</p>
														{job.files.length > 1 ? (
															<p className="truncate text-[11px] text-slate-500">
																{`${job.files.length} files · ${formatVoiceBytes(job.files.reduce((sum, file) => sum + file.size, 0))}`}
															</p>
														) : null}
														{job.status === 'uploading' ? <div className="mt-1 h-1 overflow-hidden rounded-full bg-slate-200"><div className="h-full bg-[#1652f0] transition-[width]" style={{ width: `${Math.max(2, job.progress * 100)}%` }} /></div> : null}
														{job.error ? <p role="alert" className="text-[11px] text-rose-600">{job.error}</p> : null}
													</div>
													<button type="button" tabIndex={-1} onClick={() => cancelChatFileJob(job.id)} aria-label="Cancel file upload" className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-slate-500 hover:bg-rose-50 hover:text-rose-600"><X className="h-4 w-4" strokeWidth={2.4} /></button>
												</div>
											))}
										</div>
									) : null}
									<button
										ref={plusBtnRef}
										type="button"
										tabIndex={-1}
										onClick={() => setPlusOpen(true)}
										className="absolute bottom-2 left-2 grid h-8 w-8 place-items-center rounded-full bg-transparent ring-1 ring-slate-300/70 backdrop-blur-xl transition active:scale-[0.95]"
										aria-label="More actions"
									>
										<Plus className="h-4 w-4 text-slate-500" strokeWidth={2.6} />
									</button>
									<textarea
									key={inputSession}
									ref={inputRef}
									value={text}
									onChange={e => {
										if (!hasRoute) return
										if (suppressImeEchoRef.current) {
											e.target.value = ""
											if (text !== "") flushSync(() => setText(""))
											return
										}
										setText(e.target.value)
									}}
									onBlur={() => { void draftAutosaverRef.current?.flushNow() }}
									onBeforeInput={hasRoute ? onBeforeInput : undefined}
									onKeyDown={hasRoute ? onKeyDown : undefined}
									onCompositionStart={hasRoute ? onCompositionStart : undefined}
									onCompositionEnd={hasRoute ? onCompositionEnd : undefined}
									placeholder={hasRoute ? "iMessage…" : "No route – message may not be delivered"}
									readOnly={!hasRoute}
									rows={1}
									tabIndex={1}
									inputMode="text"
									enterKeyHint="send"
									{...chatComposerAutofillProps()}
									autoCorrect="on"
									spellCheck
									className={[
										"w-full resize-none bg-transparent outline-none",
										"py-3 pl-14 pr-14",
										"pr-14",
										"text-[15px] leading-[20px]",
										"placeholder:text-slate-400",
										"disabled:opacity-60",
										"overflow-y-auto",
										"[scrollbar-width:none]",
										"[-ms-overflow-style:none]",
										"[&::-webkit-scrollbar]:hidden"
									].join(" ")}
									/>

									{/* ✅ 按钮放进输入框内部，最右对齐 */}
									<button
									type="button"
									tabIndex={-1}
									key={voiceMode}
									onClick={e => handleVoiceComposerClick(voiceMode, e.detail)}
									disabled={voiceSending || !chatCryptoActionsOn || voiceStopping}
									onPointerDown={e => {
										// Keep focus until send() snapshots DOM value + remounts; avoids IME commit-on-blur refill.
										voicePressRef.current.down(voiceMode)
										if (voiceDraftBlob || canSend || (hasRoute && (inputRef.current?.value ?? "").trim())) {
											e.preventDefault()
										}
									}}
									onPointerCancel={() => { voicePressRef.current.cancel() }}
									className={[
										"absolute right-2 bottom-2",
										"h-8 w-8 rounded-full",
										"grid place-items-center",
										"transition active:scale-[0.95]",
										"disabled:opacity-50",
										voiceButtonSends
										? [
											"bg-[rgba(22,82,240,0.60)]",
											"shadow-[0_4px_12px_rgba(22,82,240,0.15)]"
											].join(" ")
										: voiceMode === 'stop'
											? ["bg-rose-500", "ring-1 ring-rose-600"].join(" ")
											: ["bg-transparent", "ring-1 ring-slate-300/70"].join(" ")
									].join(" ")}
									aria-label={voiceMode === 'stop' ? "Stop voice recording" : voiceMode === 'record' ? "Record voice message" : tu('send')}
									>
									{voiceButtonSends ? (
										<ArrowUp className="h-4 w-4 text-white/70" strokeWidth={2.8} />
									) : voiceMode === 'stop' ? (
										<div className="h-3 w-3 rounded-sm bg-white" aria-hidden />
									) : (
										<Mic className="h-4 w-4 text-slate-400" strokeWidth={2.4} />
									)}
									</button>
								</div>
							</div>
						</div>
						</div>
					</div>
				</div>
			</div>
		</div>
		)
}

/** unit e: while the UI is locked the chat interface is not mounted, so it renders nothing and starts no read. */
export default function Chat(props: ChatProps) {
	return (
		<ChatAccessBoundary>
			<ChatInterface {...props} />
		</ChatAccessBoundary>
	)
}
