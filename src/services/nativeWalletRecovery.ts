/** Explicit, capability-gated recovery handoff to a native shell. */
import { probeNativeCapabilities } from './nativeChatRouteRegister'
import { sendShellWalletSyncCommand } from './shellRecordTransport'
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

	let answer
	try {
		answer = await sendShellWalletSyncCommand(command, input.timeoutMs)
	} catch {
		return 'no_answer'
	}
	if (answer.kind !== 'payload') return 'no_answer'
	const payload = answer.payload
	if (payload.type !== 'ack' || payload.reqId !== reqId || payload.ok !== true || !isPlain(payload.result)) return 'no_answer'
	const result = payload.result
	if (result.state !== 'accepted' || String(result.eoa || '').trim().toLowerCase() !== eoa || result.seq !== input.seq || result.operationId !== `recovery-${input.seq}`) return 'no_answer'
	return 'accepted'
}
