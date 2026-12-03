import { createMessage, encrypt, enums, readKey, readMessage } from 'openpgp'
import { verifyMessage } from 'ethers'
import { buildPostBody, encryptOpaqueVoiceCommand, wrapArmorToEntryRoute } from '../../vendor/conet-chat-sdk/dist/envelope.js'
import { conetNodeUrl, hasEntryPgpKey, normalizeArmoredKey } from '../../vendor/conet-chat-sdk/dist/nodes.js'
import { utf8ToBase64 } from '../../vendor/conet-chat-sdk/dist/crypto.js'
import { armorMatchesRecipient } from './sendAnswer'
import type { V4Offer } from './voiceV4Schema'

const RING_MS = 60_000
const REQUEST_MS = 12_000
const MAX_ARMOR_LENGTH = 48_000

/** Same user-PGP envelope as chat send, with the original signed V4 offer as its text. */
export async function encryptVoiceOfferEnvelope(
	offer: V4Offer, peerPgp: string, sign: (message: string) => Promise<string>, timestamp = Date.now(),
): Promise<string> {
	const text = JSON.stringify(offer)
	const signMessage = await sign(text)
	if (verifyMessage(text, signMessage).toLowerCase() !== offer.from) throw new Error('voice_offer_envelope_signer_mismatch')
	const message = await createMessage({ text: utf8ToBase64(JSON.stringify({ timestamp, text, from: offer.from, signMessage })) })
	const encryptionKeys = await readKey({ armoredKey: peerPgp })
	return encrypt({ message, encryptionKeys, config: { preferredCompressionAlgorithm: enums.compression.zlib } })
}

/** One dial uses one HTTP POST. An uncertain result may already have stored and rung the offer. */
export async function postVoiceV4Offer(input: {
	offer: V4Offer
	offerArmor: string
	peerPgp: string
	calleeRoute: string
	ownRoute: string
	nodes: readonly nodeInfo[]
	canSend: () => boolean
}): Promise<boolean> {
	const { offer, offerArmor, peerPgp, calleeRoute, ownRoute, nodes, canSend } = input
	const expiresAt = Math.min(offer.expiresAt, offer.createdAt + RING_MS)
	if (Date.now() >= expiresAt || !canSend() || !offerArmor || offerArmor.length > MAX_ARMOR_LENGTH) return false
	try {
		const recipients = (await readMessage({ armoredMessage: offerArmor })).getEncryptionKeyIDs()
		if (recipients.length !== 1 || !await armorMatchesRecipient(offerArmor, peerPgp)) return false

		const mailboxKeys = new Set([ownRoute, calleeRoute].map(normalizeArmoredKey))
		if (mailboxKeys.has('')) return false
		const validNodes = nodes.filter(node => conetNodeUrl(node.domain))
		const mailboxes = validNodes.filter(node => mailboxKeys.has(normalizeArmoredKey(node.armoredPublicKey)))
		if (new Set(mailboxes.map(node => normalizeArmoredKey(node.armoredPublicKey))).size !== mailboxKeys.size) return false
		const mailboxDomains = new Set(mailboxes.map(node => node.domain.toLowerCase()))
		const mailboxIps = new Set(mailboxes.map(node => node.ip_addr).filter(Boolean))
		const entries = validNodes.filter(node => !mailboxDomains.has(node.domain.toLowerCase()) && !mailboxIps.has(node.ip_addr) &&
			!mailboxKeys.has(normalizeArmoredKey(node.armoredPublicKey)) && hasEntryPgpKey(node))
		const entry = entries[Math.floor(Math.random() * entries.length)]
		const url = conetNodeUrl(entry?.domain)
		if (!entry || !url || Date.now() >= expiresAt || !canSend()) return false

		const timestamp = Math.floor(Date.now() / 1000)
		// The SI index and push use the ring deadline. The signed offer inside
		// offerArmor keeps its original expiry, channel auth and signature.
		const mailboxArmor = await encryptOpaqueVoiceCommand({
			command: 'voice_offer_store', callId: offer.callId, sessionId: offer.sessionId,
			offerArmor, expiresAt, push: 1, pushTimestamp: timestamp, timestamp,
		}, calleeRoute)
		const entryArmor = await wrapArmorToEntryRoute(mailboxArmor, entry.armoredPublicKey)
		const remainingMs = expiresAt - Date.now()
		if (remainingMs <= 0 || !canSend()) return false

		const controller = new AbortController()
		const timer = setTimeout(() => controller.abort(), Math.min(REQUEST_MS, remainingMs))
		try {
			const response = await fetch(url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(buildPostBody(entryArmor)),
				referrerPolicy: 'no-referrer',
				redirect: 'error',
				signal: controller.signal,
			})
			if (!response.ok || response.redirected) return false
			const ack = await response.json()
			// SI can index an offer without delivering it if this is no longer
			// the callee mailbox. Push may be absent for users without devices.
			return canSend() && Date.now() < expiresAt && ack?.ok === true && ack.delivered === true &&
				ack.callId === offer.callId && ack.sessionId === offer.sessionId
		} finally {
			clearTimeout(timer)
		}
	} catch {
		return false
	}
}
