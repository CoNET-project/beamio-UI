/** Explicit, capability-gated recovery handoff to a native shell. */
import { probeNativeCapabilities } from './nativeChatRouteRegister'
import { sendNativeRecoveryChatCommand, nativeChatCommandOriginAllowed, SHELL_RECORD_REPLY_TIMEOUT_MS } from './shellRecordTransport'
import { getCashTreesNativeNfcHost } from '../utils/cashTreesNativeNfc'
import { beamioChatHost, isTrustedTopFrame } from '../utils/androidChatChannel'
import { pwaWalletSyncReqIdFor } from './reqIdSpaces'
import { mnemonicEoa } from './shellLegacyIdbInit'
import { canonicalPhrase } from './mnemonicCanonical'
import { isMnemonicCipherEnvelope } from './pageMnemonicField'

export const NATIVE_WALLET_RECOVERY_CAPABILITY = 'wallet.recovery.explicit.v1'
export const NATIVE_WALLET_RECOVERY_COMMAND = 'nativeWalletRecovery'

type Input = {
	seq: number
	eoa: string
	phrase: string
	cipher?: unknown
	passcode?: string
	capabilityTimeoutMs?: number
	timeoutMs?: number
	isCurrent?: () => boolean
}

export type NativeWalletRecoveryResult = 'accepted' | 'unavailable' | 'bad_request' | 'no_answer' | 'superseded'

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

type RecoveryChatRoute =
	| { kind: 'ios'; host: { chatModuleCommand: (payload: Record<string, unknown>) => void }; eventName: 'cashtreesios' }
	| { kind: 'android'; host: { postMessage?: (message: string) => void }; eventName: 'cashtreesandroid' }

const ANDROID_BEAMIO_ORIGIN = 'https://appassets.androidplatform.net'

/** Recovery is deliberately restricted to the native typed chat endpoints; ShellRecord and Android's legacy JS interface are not transports here. */
function nativeRecoveryChatRoute(): RecoveryChatRoute | null {
	if (typeof window === 'undefined' || !isTrustedTopFrame()) return null
	const w = window as unknown as Record<string, unknown>
	const platform = getCashTreesNativeNfcHost()
	const ios = w.CashTreesIOS as { chatModuleCommand?: unknown } | undefined
	if (platform === 'ios' || (platform === null && ios && typeof ios === 'object')) {
		if (!ios || typeof ios.chatModuleCommand !== 'function') return null
		return { kind: 'ios', host: ios as { chatModuleCommand: (payload: Record<string, unknown>) => void }, eventName: 'cashtreesios' }
	}
	if (platform === 'android' || platform === null) {
		const host = beamioChatHost()
		if (host && typeof host.postMessage === 'function' && window.location.origin === ANDROID_BEAMIO_ORIGIN) {
			return { kind: 'android', host: host as { postMessage: (message: string) => void }, eventName: 'cashtreesandroid' }
		}
	}
	return null
}

/**
 * Sends exactly one phrase or ciphertext, and accepts only an ACK bound to this derived owner and sequence.
 * The host owns hostSession and operationId; the page never supplies either value.
 */
export async function sendNativeWalletRecovery(input: Input): Promise<NativeWalletRecoveryResult> {
	const eoa = String(input.eoa || '').trim().toLowerCase()
	const phrase = canonicalPhrase(input.phrase)
	const hasCipher = input.cipher !== undefined
	if (!Number.isSafeInteger(input.seq) || input.seq <= 0 || !/^0x[0-9a-f]{40}$/.test(eoa) || phrase.split(' ').length !== 12) return 'bad_request'
	if (hasCipher && (!isMnemonicCipherEnvelope(input.cipher) || input.cipher.eoa.toLowerCase() !== eoa || (input.passcode !== undefined && !/^\d{6}$/.test(input.passcode)))) return 'bad_request'
	if (!hasCipher && input.passcode !== undefined) return 'bad_request'
	const initialRoute = nativeRecoveryChatRoute()
	const initialOrigin = typeof window !== 'undefined' ? window.location.origin : ''
	if (!initialRoute || !nativeChatCommandOriginAllowed()) return 'unavailable'
	let derived: string
	try {
		derived = mnemonicEoa(phrase).toLowerCase()
	} catch {
		return 'bad_request'
	}
	if (derived !== eoa) return 'bad_request'

	const hello = await probeNativeCapabilities(input.capabilityTimeoutMs)
	if (input.isCurrent && !input.isCurrent()) return 'superseded'
	if (!hello.answered || !hello.capabilities.includes(NATIVE_WALLET_RECOVERY_CAPABILITY)) return 'unavailable'
	const route = nativeRecoveryChatRoute()
	if (
		!route || route.kind !== initialRoute.kind || route.host !== initialRoute.host ||
		typeof window === 'undefined' || window.location.origin !== initialOrigin || !nativeChatCommandOriginAllowed()
	) return 'unavailable'

	const reqId = pwaWalletSyncReqIdFor(input.seq)
	const command: Record<string, unknown> = {
		type: NATIVE_WALLET_RECOVERY_COMMAND,
		reqId,
		seq: input.seq,
		eoa,
	}
	if (hasCipher) {
		command.cipher = input.cipher
		if (input.passcode !== undefined) command.passcode = input.passcode
	} else {
		command.phrase = phrase
	}

	if (input.isCurrent && !input.isCurrent()) return 'superseded'
	let answer
	try {
		answer = await sendNativeRecoveryChatCommand(command, (typedCommand) => {
			if (route.kind === 'ios') {
				route.host.chatModuleCommand({ action: 'chatModuleCommand', command: typedCommand })
				return true
			}
			if (typeof route.host.postMessage !== 'function') return false
			route.host.postMessage(JSON.stringify(typedCommand))
			return true
		}, route.eventName, input.timeoutMs ?? SHELL_RECORD_REPLY_TIMEOUT_MS)
	} catch {
		return 'no_answer'
	}
	if (answer.kind === 'origin_refused' || answer.kind === 'none' || answer.kind === 'not_supported' || answer.kind === 'unavailable') return 'unavailable'
	if (answer.kind !== 'payload') return 'no_answer'
	const payload = answer.payload
	if (payload.type !== 'ack' || payload.reqId !== reqId || payload.ok !== true || !isPlain(payload.result)) return 'no_answer'
	const result = payload.result
	if (typeof result.eoa !== 'string' || result.state !== 'accepted' || result.eoa.trim().toLowerCase() !== eoa || result.seq !== input.seq || result.operationId !== `recovery-${input.seq}`) return 'no_answer'
	return 'accepted'
}
