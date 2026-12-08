/**
 * The shell's silent-busy mark on an incoming offer (contract I1). The shell sets `silentBusy: true` on the `event:message` payload of an offer
 * it judged busy. The mark is local, not a network field, and is kept by the line text it came with, so the page can tell the line apart
 * when it is processed. The set is bounded: the newest lines are kept.
 */
const SILENT_BUSY_LINE_MAX = 256
const silentBusyLines = new Set<string>()

export function noteSilentBusyLine(line: string): void {
	if (!line) return
	silentBusyLines.delete(line)
	silentBusyLines.add(line)
	if (silentBusyLines.size > SILENT_BUSY_LINE_MAX) {
		const oldest = silentBusyLines.values().next().value
		if (oldest !== undefined) silentBusyLines.delete(oldest)
	}
}

export function isSilentBusyLine(line: string): boolean {
	return silentBusyLines.has(line)
}
