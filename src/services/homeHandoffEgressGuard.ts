export type HomeHandoffEgressStatus = 'idle' | 'pending' | 'syncing' | 'failed' | 'awaiting_init' | 'ready'

let handoff: { status: HomeHandoffEgressStatus; eoa?: string; generation: number } = { status: 'idle', generation: 0 }

export type PageSendContext = { senderEoa: string; generation: number }

/** Updated synchronously with the handoff UI state; contains only status and public account identity. */
export function setHomeHandoffEgressState(status: HomeHandoffEgressStatus, eoa?: string, generation = handoff.generation): void {
	handoff = { status, eoa: eoa?.trim().toLowerCase(), generation }
}

export function getHomeHandoffEgressGeneration(): number {
	return handoff.generation
}

/** Allows the normal shell-start wait only when no new handoff has claimed the session. */
export function homeHandoffCanWaitForClient(senderEoa: string): boolean {
	const sender = String(senderEoa || '').trim().toLowerCase()
	if (handoff.status === 'idle') return true
	return handoff.status === 'ready' && !!sender && handoff.eoa === sender
}

/** Fail closed for a stale client, any in-progress handoff, and any wallet other than the init-confirmed owner. */
export function homeHandoffAllowsEgress(senderEoa: string, activeClientEoa: string): boolean {
	const sender = String(senderEoa || '').trim().toLowerCase()
	const client = String(activeClientEoa || '').trim().toLowerCase()
	if (!sender || !client || sender !== client) return false
	if (handoff.status === 'pending' || handoff.status === 'syncing' || handoff.status === 'failed' || handoff.status === 'awaiting_init') return false
	if (handoff.status === 'ready') return handoff.eoa === sender
	return true
}

/** Capture the page wallet and handoff generation before an asynchronous browser send begins. */
export function capturePageSendContext(senderEoa: string, activePageEoa: string): PageSendContext | null {
	const sender = String(senderEoa || '').trim().toLowerCase()
	const active = String(activePageEoa || '').trim().toLowerCase()
	if (!sender || !active || sender !== active) return null
	return { senderEoa: sender, generation: handoff.generation }
}

/** A delayed signature/encryption result cannot post after the active wallet or handoff generation changes. */
export function pageSendContextIsCurrent(context: PageSendContext, activePageEoa: string): boolean {
	const active = String(activePageEoa || '').trim().toLowerCase()
	return !!active && active === context.senderEoa && handoff.generation === context.generation
}

export function resetHomeHandoffEgressForTests(): void {
	handoff = { status: 'idle', generation: 0 }
}
