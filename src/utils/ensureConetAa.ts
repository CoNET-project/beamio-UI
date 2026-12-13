import { ethers } from 'ethers'
import { CONET_RPC_URL } from '@/config/chainAddresses'
import { beamioApi } from '@/utils/constants'
import { resolveBeamioAaOnConet } from '@/utils/resolveBeamioAaFromCardFactory'
import { CoNET_Data, setCoNET_Data } from '@/utils/globals'
import { flushStoreSystemData } from '@/services/beamio'
import { abortAfter, BOOT_REQUEST_TIMEOUT_MS, withBootTimeout } from '@/utils/bootTimeout'
import { createConetRpcProvider, destroyProviderSafely } from '@/utils/conetRpcLifecycle'
import { SHELL_ENTRY_RESET_EVENT } from '@/services/shellEntryReset'
import { VAULT_LOCKED_EVENT } from '@/services/walletVaultEvents'

const conetEnsureInFlight = new Map<string, Promise<string | null>>()
const CONET_ENSURE_TIMEOUT_SENTINEL = '__CONET_ENSURE_TIMEOUT__'

let ensureSessionEpoch = 0
if (typeof window !== 'undefined') {
	const bumpEnsureSession = () => {
		ensureSessionEpoch += 1
	}
	window.addEventListener(SHELL_ENTRY_RESET_EVENT, bumpEnsureSession)
	window.addEventListener(VAULT_LOCKED_EVENT, bumpEnsureSession)
}

async function fetchEnsureConetAaFromApi(eoa: string): Promise<string | null> {
	// the in-flight entry below is shared, so a stalled request must end (a failed call after the bound, never a hang).
	const timeout = abortAfter(BOOT_REQUEST_TIMEOUT_MS)
	try {
		const res = await fetch(`${beamioApi}/api/ensureAAForEOAOnConet?eoa=${encodeURIComponent(eoa)}`, { signal: timeout.signal })
		if (!res.ok) return null
		const data = await res.json().catch(() => ({}))
		const aa = typeof data?.aa === 'string' ? data.aa.trim() : ''
		return aa && ethers.isAddress(aa) ? ethers.getAddress(aa) : null
	} catch {
		return null
	} finally {
		timeout.done()
	}
}

/** 在 CoNET 上检测 AA；无则经 API 创建。失败返回 null（保留上次 profile，不当作「无 AA」覆写）。 */
export async function ensureConetAaForEoa(eoa: string): Promise<string | null> {
	const norm = ethers.getAddress(eoa)
	const key = norm.toLowerCase()
	const inflight = conetEnsureInFlight.get(key)
	if (inflight) return inflight

	const task = (async (): Promise<string | null> => {
		const conetProvider = createConetRpcProvider(CONET_RPC_URL)
		try {
			// Distinguish confirmed absence (null) from RPC failure/timeout: never trigger AA creation on read fault.
			let existing: string | null
			try {
				existing = await withBootTimeout(
					resolveBeamioAaOnConet(conetProvider, norm, { strict: true }),
					BOOT_REQUEST_TIMEOUT_MS,
					CONET_ENSURE_TIMEOUT_SENTINEL as unknown as string | null,
				)
			} catch {
				return null
			}
			if (existing === (CONET_ENSURE_TIMEOUT_SENTINEL as unknown as string)) return null
			if (existing) return existing

			const created = await fetchEnsureConetAaFromApi(norm)
			if (!created) return null

			let code: string
			try {
				code = await withBootTimeout(conetProvider.getCode(created), BOOT_REQUEST_TIMEOUT_MS, CONET_ENSURE_TIMEOUT_SENTINEL)
			} catch {
				return null
			}
			if (code === CONET_ENSURE_TIMEOUT_SENTINEL || !code || code === '0x') return null
			return created
		} finally {
			destroyProviderSafely(conetProvider)
		}
	})()

	conetEnsureInFlight.set(key, task)
	try {
		return await task
	} finally {
		if (conetEnsureInFlight.get(key) === task) {
			conetEnsureInFlight.delete(key)
		}
	}
}

/** 确保 CoNET AA 并将 aaAccount 写入 profile + IndexedDB（仅可信成功时）。 */
export async function ensureConetAaForProfileAndPersist(
	profile: profile | null | undefined,
	setProfiles?: (next: profile[]) => void
): Promise<string | null> {
	const eoa = profile?.keyID?.trim()
	if (!eoa || !ethers.isAddress(eoa)) return null

	const normalizedEoa = ethers.getAddress(eoa).toLowerCase()
	const epochAtStart = ensureSessionEpoch
	const hadActiveProfile = Boolean(CoNET_Data?.profiles?.[0]?.keyID?.trim())

	const aa = await ensureConetAaForEoa(eoa)
	if (!aa || aa.toLowerCase() === eoa.toLowerCase()) return null
	if (epochAtStart !== ensureSessionEpoch) return null

	const temp = CoNET_Data
	const activeEoa = temp?.profiles?.[0]?.keyID?.trim().toLowerCase() ?? ''
	if (hadActiveProfile && (!temp?.profiles?.length || activeEoa !== normalizedEoa)) return null
	if (activeEoa && activeEoa !== normalizedEoa) return null
	if (!temp?.profiles?.length) return aa

	const current = temp.profiles[0].aaAccount?.toLowerCase() ?? ''
	if (current === aa.toLowerCase()) return aa

	const nextProfiles = temp.profiles.map((p, i) =>
		i === 0 ? { ...p, aaAccount: aa } : p
	)
	temp.profiles = nextProfiles
	setCoNET_Data(temp)
	setProfiles?.(nextProfiles)
	// Immediate PouchDB write — debounced storeSystemData can lose aaAccount on refresh.
	await flushStoreSystemData()
	return aa
}
