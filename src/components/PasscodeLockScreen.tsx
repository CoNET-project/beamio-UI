/**
 * Start-up lock for a wallet protected by a passcode.
 * Driven by the flow table (passcodeFlow.ts, mode `unlock`). Visual values come from the tokens (passcode-tokens.v1.json).
 * Shown by AppEntryGate before any app content mounts. Failed tries are counted and waited on; nothing is erased here.
 * "Forgot passcode?" leaves the lock for onboarding (D, 2026-12-05). The caller switches the page state; nothing is deleted or reloaded here.
 */
import { useEffect, useState, type CSSProperties } from 'react'
import { readPageCipherEnvelope, unlockWalletVaultWithPasscode } from '../services/beamio'
import { shellMnemonicSync } from '../services/shellMnemonicSync'
import { PASSCODE_DIGITS } from '../services/passcode/passcodeRules'
import { PASSCODE_TOKENS as T } from '../services/passcode/passcodeTokens'
import { applyFlowEvent, startFlow, type FlowSnapshot } from '../services/passcode/passcodeFlow'
import { ERROR_TEXT, WRONG_TEXT, backoffText, formatCooldown } from '../services/passcode/passcodeMessages'
import PasscodeDotInput from './passcode/PasscodeDotInput'
import { afterUiUnlock, type UiUnlockNativeDeps } from '../services/passcode/uiUnlockNative'
import { probeNativeCapabilities, requestNativeAck } from '../services/nativeChatRouteRegister'
import { lockWalletSession } from '../services/passcode/walletVault'
import { afterCipherSync, shouldHandOverCipher } from '../services/coldStartSync'
import { handOffSyncPending } from '../services/passcode/syncPendingHandoff'
import { unlockChatAccess } from '../services/passcode/chatAccessGuard'
import { isShellContext } from '../services/shellContext'
import { accountEoaFor } from '../services/gossipAckSign'
import { resolveSigningPrivateKeyArmor } from '../utils/resolveSigningPrivateKeyArmor'
import { CoNET_Data } from '../utils/globals'
import { nativeVoiceV4Bridge } from '../services/nativeVoiceV4Bridge'

/** The native unlock answer wait (2026-11-20). A missing answer holds the lock, it never unlocks. */
const NATIVE_UNLOCK_TIMEOUT_MS = 8000

/** The native side deps for the UI unlock step (the shell's capability declaration gates every native call). */
const nativeUnlockDeps = (): UiUnlockNativeDeps => ({
	voice: nativeVoiceV4Bridge,
	probe: () => probeNativeCapabilities(),
	send: async (cmd) => {
		const answer = await requestNativeAck(cmd, NATIVE_UNLOCK_TIMEOUT_MS, cmd.reqId as number)
		return answer.kind === 'payload' ? answer.payload : null
	},
	readCipher: () => readPageCipherEnvelope(),
	syncCipher: async (cipher, eoa, passcode) => {
		const outcome = await shellMnemonicSync.syncCipher(cipher, eoa, passcode)
		const synced = outcome.kind === 'synced'
		afterCipherSync(eoa, String(cipher.ct ?? ''), passcode, outcome)
		// C20 (decision 12): an unconfirmed passcode sync is resent with its passcode through the pending-sync mechanism. A closed refusal and a superseded
		// answer are not handed over: nothing would change by a resend.
		if (!synced && passcode !== undefined && shouldHandOverCipher(outcome)) handOffSyncPending(cipher, eoa, passcode)
		return outcome
	},
})

/** The current account's address (public), from the unlocked profile. Null when none is loaded. */
const currentAccountEoa = (): string | null => {
	try {
		const eoa = accountEoaFor(resolveSigningPrivateKeyArmor(CoNET_Data?.profiles?.[0] as never))
		return eoa ? eoa.toLowerCase() : null
	} catch {
		return null
	}
}

/** R-16: `lock` 'native' is a native-side lock; the forgot-passcode path is offered only for the page lock. */
export default function PasscodeLockScreen({ onUnlocked, lock = 'page', onNativeMismatch, onForgot }: {
	onUnlocked: () => void
	lock?: 'page' | 'native'
	onNativeMismatch?: () => void
	/** D (2026-12-05): "Forgot passcode?" hands over to onboarding. The caller switches the page state; no local data is deleted here. */
	onForgot?: () => void
}) {
	const [snap, setSnap] = useState<FlowSnapshot>(() => startFlow('unlock'))
	const [digits, setDigits] = useState('')
	const [notice, setNotice] = useState('')
	const [busy, setBusy] = useState(false)
	const [waitUntil, setWaitUntil] = useState(0)
	const [now, setNow] = useState(Date.now())

	useEffect(() => {
		if (waitUntil <= Date.now()) return
		const id = window.setInterval(() => setNow(Date.now()), 500)
		return () => window.clearInterval(id)
	}, [waitUntil])

	// Read the clock at render time; the interval only forces the re-render, so the first render after a wait is exact.
	const waitLeft = Math.max(0, waitUntil - Math.max(now, Date.now()))

	// The cooldown ends the run (table: unlock → cooldown → done/backoff). When the wait is over, a new unlock run starts.
	useEffect(() => {
		if (snap.done && snap.result === 'backoff' && waitUntil > 0 && waitLeft === 0) {
			setWaitUntil(0)
			setNotice('')
			setSnap(startFlow('unlock'))
		}
	}, [snap, waitLeft, waitUntil])

	const inputLocked = busy || waitLeft > 0 || snap.done
	useEffect(()=>{
		if(inputLocked || !isShellContext())return
		const report=()=>window.dispatchEvent(new Event('beamio-voice-v4-unlock-input'))
		report()
		window.addEventListener('beamio-voice-v4-unlock-request',report)
		return ()=>window.removeEventListener('beamio-voice-v4-unlock-request',report)
	},[inputLocked])
	const canTry = !inputLocked && digits.length >= PASSCODE_DIGITS

	const submit = async () => {
		if (!canTry) return
		if (!/^[0-9]{6}$/.test(digits)) {
			setNotice(`Enter ${PASSCODE_DIGITS} digits.`)
			return
		}
		setBusy(true)
		setNotice('')
		try {
			const res = await unlockWalletVaultWithPasscode(digits)
			if (res.ok) {
				const passcode = digits
				setDigits('')
				setSnap(applyFlowEvent(snap, 'submit_match'))
				// The page unlock succeeded. The native side is checked before the app content mounts (rev2 §3–4, 2026-11-20).
				const outcome = await afterUiUnlock({ shell: isShellContext(), eoa: currentAccountEoa(), passcode, identity: res.identity }, nativeUnlockDeps())
				if (outcome === 'continue') {
					// unit e: the UI unlock is the only unlock record for chat access (per account).
					unlockChatAccess(currentAccountEoa() ?? '')
					if(isShellContext())window.dispatchEvent(new Event('beamio-voice-v4-ui-unlocked'))
					onUnlocked()
					return
				}
				// mismatch: the account-conflict flow path is not yet located (rev2 §4); until then this maps to the existing
				// eoa_mismatch page (fail closed: no continue, no copy of another account is used).
				if (outcome === 'mismatch') {
					// the approved account-conflict flow: this account's operations stop; no copy of another account is used
					onNativeMismatch?.()
					return
				}
				// hold: the page's unlock (unlockWalletVaultWithPasscode) keeps only the passcode session key (walletVault session.pc);
				// the decrypted data it reads is discarded and not kept (the function returns ok only). lockWalletSession() drops that key,
				// so the wallet is locked again. The lock stays on screen (fail closed); the next unlock runs the whole check again.
				lockWalletSession()
				setNotice(ERROR_TEXT)
				setSnap(startFlow('unlock'))
				return
			}
			if (res.reason === 'wrong_passcode' || res.reason === 'backoff') {
				const wait = res.retryAfterMs ?? 0
				if (wait > 0) {
					setWaitUntil(Date.now() + wait)
					setNotice(backoffText(wait))
					setSnap(applyFlowEvent(snap, 'cooldown'))
				} else {
					setNotice(WRONG_TEXT)
					setSnap(applyFlowEvent(snap, 'submit_wrong'))
				}
			} else {
				setNotice(ERROR_TEXT)
				setSnap(applyFlowEvent(snap, 'internal_error'))
				setSnap(startFlow('unlock'))
			}
			setDigits('')
		} catch {
			setNotice(ERROR_TEXT)
			setDigits('')
			setSnap(startFlow('unlock'))
		} finally {
			setBusy(false)
		}
	}

	const card: CSSProperties = {
		width: '100%',
		maxWidth: 400,
		borderRadius: T.radius.card,
		border: `1px solid ${T.color.border}`,
		background: T.color.surface,
		padding: 24,
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center" style={{ background: T.color.bg, color: T.color.fg }}>
			<div style={card}>
				<h1 style={{ fontSize: T.font.title.size, fontWeight: T.font.title.weight }}>Enter passcode</h1>
				<p style={{ marginTop: 8, fontSize: T.font.body.size, color: T.color.fgMuted }}>This wallet is locked with your passcode.</p>

				<form
					style={{ marginTop: 20, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}
					onSubmit={(e) => {
						e.preventDefault()
						void submit()
					}}
				>
					<PasscodeDotInput value={digits} onChange={setDigits} label="Passcode" autoFocus disabled={inputLocked} />
					<button
						type="submit"
						disabled={!canTry}
						style={{
							minHeight: T.touch.minTarget,
							padding: '0 24px',
							borderRadius: 999,
							background: T.color.accent,
							color: T.color.onAccent,
							fontSize: T.font.body.size,
							fontWeight: 600,
							opacity: canTry ? 1 : 0.4,
						}}
					>
						{busy ? 'Checking…' : waitLeft > 0 ? `Try again in ${formatCooldown(waitLeft)}` : 'Unlock'}
					</button>
				</form>

				{notice && (
					<p role="alert" style={{ marginTop: 16, fontSize: T.font.body.size, color: T.color.warn }}>
						{notice}
					</p>
				)}

				{lock === 'page' && (
					<button type="button" onClick={() => onForgot?.()} style={{ marginTop: 24, minHeight: T.touch.minTarget, fontSize: T.font.caption.size, color: T.color.fgMuted, textDecoration: 'underline' }}>
						Forgot passcode?
					</button>
				)}
			</div>
		</div>
	)
}
