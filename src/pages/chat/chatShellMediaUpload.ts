// Shell media picks (photo, live photo, video, PDF) for chat.tsx.
// Stage 1 (red): the exported names exist with the pre-change behaviour, so the tests fail on their assertions.

import type { HelloResult } from '@/services/nativeChatRouteRegister'

export async function sniffShellFiles(files: File[]): Promise<File[]> {
	return files
}

export function splitsIntoSingleJobs(files: File[], directory: boolean): boolean {
	void files
	void directory
	return false
}

export function shellMediaFailureText(error: unknown): string {
	return error instanceof Error ? error.message : ''
}

export function waitShellHello(signal: AbortSignal): Promise<HelloResult | null> {
	void signal
	return Promise.resolve(null)
}
