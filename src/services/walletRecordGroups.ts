/**
 * Wallet records kept per wallet address. The first wallet of a device uses the document `init` (the existing layout, never moved). Any other
 * wallet gets its own document `wallet-init-<address>`. A write only ever goes to the document of the wallet it belongs to, so creating or
 * restoring one wallet never overwrites another wallet's record, key or chat rows. A record that cannot be read is left byte for byte.
 * `wallet-active` names the document the app reads. It changes only when a creation or a restore saves its record.
 */
export const BASE_RECORD_DOC = 'init'
export const ACTIVE_RECORD_DOC = 'wallet-active'
const GROUP_PREFIX = 'wallet-init-'
const OWNER_ROUTE_PREFIX = 'wallet-owner-route-v1:'
const GROUP_DOC = /^wallet-init-0x[0-9a-f]{40}$/
const ADDRESS = /^0x[0-9a-f]{40}$/

type DocRead = (docId: string) => Promise<string | null>
type Parse = (raw: string) => Record<string, unknown> | null

/** The wallet a record belongs to: the lower-case address of its first profile, or '' when the record names none. */
export const ownerOfRecord = (data: unknown): string => {
	const profiles = (data as { profiles?: unknown } | null | undefined)?.profiles
	const first = Array.isArray(profiles) ? (profiles[0] as { keyID?: unknown } | undefined) : undefined
	const id = typeof first?.keyID === 'string' ? first.keyID.trim().toLowerCase() : ''
	return ADDRESS.test(id) ? id : ''
}

export const groupDocId = (owner: string): string => `${GROUP_PREFIX}${owner.trim().toLowerCase()}`

/** A verified, non-secret route from an authenticated wallet owner to its existing account document. */
export const ownerRouteDocId = (owner: string): string => `${OWNER_ROUTE_PREFIX}${owner.trim().toLowerCase()}`

export const trustedOwnerRouteTarget = (raw: string, owner: string): string | null => {
	let value: unknown
	try { value = JSON.parse(raw) } catch { return null }
	if (!value || typeof value !== 'object') return null
	const route = value as { v?: unknown; eoa?: unknown; doc?: unknown }
	const normalized = owner.trim().toLowerCase()
	if (route.v !== 1 || route.eoa !== normalized || typeof route.doc !== 'string') return null
	if (route.doc !== BASE_RECORD_DOC && !(GROUP_DOC.test(route.doc) && route.doc === groupDocId(normalized))) return null
	return route.doc
}

/** The passcode counters and markers belong to one record, never to another wallet. */
export const metaDocIdFor = (recordDoc: string): string => (recordDoc === BASE_RECORD_DOC ? 'meta' : `wallet-meta-${recordDoc.slice(GROUP_PREFIX.length)}`)

/** True when a parsed record holds no secret of any kind (an empty stub): only such a record may be taken over by a new wallet. */
const holdsNothing = (data: Record<string, unknown>): boolean => !/"(mnemonicPhrase|privateKeyArmor|privateKeyArmorWrap|pgpPrivateKeyArmored|recoveryWords)":(?!""|null)/.test(JSON.stringify(data))

/** The document the app reads. No pointer: the base document. A pointer that cannot be understood throws (a read failure, never a guess). */
export const activeRecordDocId = async (read: DocRead): Promise<string> => {
	const raw = await read(ACTIVE_RECORD_DOC)
	if (raw === null) return BASE_RECORD_DOC
	let doc: unknown
	try {
		doc = (JSON.parse(raw) as { doc?: unknown }).doc
	} catch {
		doc = undefined
	}
	if (typeof doc === 'string' && (doc === BASE_RECORD_DOC || GROUP_DOC.test(doc))) return doc
	throw new Error('wallet_pointer_invalid')
}

/**
 * The document a record of `owner` is written to. A read that throws propagates (nothing is written). The base document is used only when it is
 * confirmed absent, holds nothing, or belongs to the same wallet; a base document that cannot be parsed or belongs to another wallet is left alone.
 */
export const recordDocIdForOwner = async (owner: string, read: DocRead, parse: Parse): Promise<string> => {
	// a record that names no wallet keeps the single-document rules (the writer's guard refuses a loss there)
	if (!owner) return activeRecordDocId(read)
	const group = groupDocId(owner)
	if ((await read(group)) !== null) return group
	const raw = await read(BASE_RECORD_DOC)
	if (raw === null || !raw.trim()) return BASE_RECORD_DOC
	const base = parse(raw)
	if (!base) return group
	const baseOwner = ownerOfRecord(base)
	if (baseOwner === owner) return BASE_RECORD_DOC
	return !baseOwner && holdsNothing(base) ? BASE_RECORD_DOC : group
}

export const activePointerValue = (recordDoc: string): string => JSON.stringify({ v: 1, doc: recordDoc })
