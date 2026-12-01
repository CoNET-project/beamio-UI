const RESTORE_QUERY_NAMES = new Set(['masterkey', 'recoverycode', 'recovercode', 'beamiotag'])

function queryContainsRestoreMaterial(query: string): boolean {
	try {
		for (const name of new URLSearchParams(query.startsWith('?') ? query.slice(1) : query).keys()) {
			if (RESTORE_QUERY_NAMES.has(name.toLowerCase())) return true
		}
	} catch {
		return true
	}
	return false
}

function hasRestoreUrlMaterial(url: URL): boolean {
	if (queryContainsRestoreMaterial(url.search)) return true
	const q = url.hash.indexOf('?')
	return q >= 0 && queryContainsRestoreMaterial(url.hash.slice(q + 1))
}

function exactLoopbackOrigin(originText: string): boolean {
	try {
		const url = new URL(originText)
		return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port !== '' && url.origin === originText && !url.username && !url.password
	} catch {
		return false
	}
}

export function qaFutureSampleOriginAllowed(expectedOrigin: string, actualOrigin: string): boolean {
	return exactLoopbackOrigin(expectedOrigin) && actualOrigin === expectedOrigin
}

export function qaFutureSamplePathAllowed(pathname: string): boolean {
	return pathname === '/app/' || pathname === '/app'
}

export type QaFutureSampleDocumentInput = Readonly<{
	qaEnabled: boolean
	webSocketRefused: boolean
	expectedOrigin: string
	href: string
	isTop: boolean
	hasLegacyRestoreStash: boolean
	hasServiceWorkerController: boolean
	hasNativeBridgeMarker: boolean
}>

/** Pure preflight; href is parsed only for origin/path/credential checks and is never returned or logged. */
export function qaFutureSampleDocumentAllowed(input: QaFutureSampleDocumentInput): boolean {
	try {
		if (!input.qaEnabled || !input.webSocketRefused || !input.isTop || input.hasLegacyRestoreStash || input.hasServiceWorkerController || input.hasNativeBridgeMarker) return false
		const url = new URL(input.href)
		if (url.username || url.password) return false
		if (!qaFutureSampleOriginAllowed(input.expectedOrigin, url.origin) || !qaFutureSamplePathAllowed(url.pathname)) return false
		if (hasRestoreUrlMaterial(url)) return false
		return true
	} catch {
		return false
	}
}

/** Cleanup always drops QA-owned secrets; React-owned DOM survives pagehide/BFCache after handoff. */
export function clearQaGateOwnership(rootTransferred: boolean, clearOwner: () => void, clearSetupRoot: () => void): void {
	clearOwner()
	if (!rootTransferred) clearSetupRoot()
}
