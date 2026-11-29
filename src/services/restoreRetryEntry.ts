/** Process-local entry point to open the existing PWA restore flow from the shell identity retry notice. */
let openRestoreFlow: (() => void) | null = null

export function registerShellImportRestoreEntry(handler: (() => void) | null): void {
	openRestoreFlow = handler
}

export function requestShellImportRestoreEntry(): boolean {
	if (!openRestoreFlow) return false
	try {
		openRestoreFlow()
		return true
	} catch {
		return false
	}
}
