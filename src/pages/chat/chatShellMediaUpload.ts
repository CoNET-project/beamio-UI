// Shell media picks (photo, live photo, video, PDF) for chat.tsx: the type is confirmed from the file's first bytes
// or its name when it is missing or generic, a multi-file pick of such media is taken one job per file, the shell's
// hello is waited for inside its cold-start window, and a failure shows a file text, never an internal code.

import { HELLO_WINDOW_MS, probeNativeCapabilities, type HelloResult } from '@/services/nativeChatRouteRegister'
import { FILE_EMPTY_TEXT, FILE_READ_FAILED_TEXT } from './chatFileReadError'

/** Bytes read from the start of a file to find its header (every header below fits in this). */
const HEADER_BYTES = 64

const HEIC_BRANDS: ReadonlySet<string> = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'])
const HEIF_BRANDS: ReadonlySet<string> = new Set(['mif1', 'msf1'])
const MP4_BRANDS: ReadonlySet<string> = new Set(['isom', 'iso2', 'iso5', 'iso6', 'mp41', 'mp42', 'M4V ', 'M4VH', 'avc1', '3gp4', '3gp5'])
const EXTENSION_TYPES: ReadonlyMap<string, string> = new Map([
	['jpg', 'image/jpeg'],
	['jpeg', 'image/jpeg'],
	['png', 'image/png'],
	['gif', 'image/gif'],
	['webp', 'image/webp'],
	['heic', 'image/heic'],
	['heif', 'image/heif'],
	['mp4', 'video/mp4'],
	['m4v', 'video/mp4'],
	['mov', 'video/quicktime'],
	['pdf', 'application/pdf'],
	['m4a', 'audio/mp4'],
	['mp3', 'audio/mpeg'],
	['aac', 'audio/aac'],
	['wav', 'audio/wav'],
	['ogg', 'audio/ogg'],
	['opus', 'audio/opus'],
	['flac', 'audio/flac'],
	['amr', 'audio/amr'],
	['caf', 'audio/x-caf'],
])

const ascii = (head: Uint8Array, start: number, end: number): string => {
	let text = ''
	for (let i = start; i < end && i < head.length; i += 1) text += String.fromCharCode(head[i])
	return text
}

/** The picture, movie and PDF types of the common formats, from the first bytes. Null when no such header matches. */
export function mediaTypeFromHeader(head: Uint8Array): string | null {
	if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
	if (head.length >= 8 && head[0] === 0x89 && ascii(head, 1, 4) === 'PNG' && head[4] === 0x0d && head[5] === 0x0a
		&& head[6] === 0x1a && head[7] === 0x0a) return 'image/png'
	const gif = ascii(head, 0, 6)
	if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif'
	if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return 'image/webp'
	if (ascii(head, 0, 5) === '%PDF-') return 'application/pdf'
	if (ascii(head, 4, 8) === 'ftyp') {
		const brand = ascii(head, 8, 12)
		if (HEIC_BRANDS.has(brand)) return 'image/heic'
		if (HEIF_BRANDS.has(brand)) return 'image/heif'
		if (brand === 'qt  ') return 'video/quicktime'
		if (brand === 'M4A ') return 'audio/mp4'
		if (MP4_BRANDS.has(brand)) return 'video/mp4'
	}
	return null
}

/** The type of the name's extension for the same formats, or null. */
export function mediaTypeFromName(name: string): string | null {
	const dot = name.lastIndexOf('.')
	if (dot < 0) return null
	return EXTENSION_TYPES.get(name.slice(dot + 1).toLowerCase()) ?? null
}

/** A picture, a video, an audio file or a PDF with its own declared type. Only other types (empty, octet-stream, unrecognised) are confirmed. */
function isClaimedMediaType(type: string): boolean {
	return type.startsWith('image/') || type.startsWith('video/') || type.startsWith('audio/') || type === 'application/pdf'
}

/** A declared audio type, or a name whose extension is an audio type: decided before the header, so a header brand cannot rewrite it. */
const isAudioName = (name: string): boolean => (mediaTypeFromName(name) ?? '').startsWith('audio/')

/**
 * The file with its type confirmed: a missing, generic or unrecognised type is set from the header first, then from the
 * name. A declared picture, video or PDF type, a folder file, and any file no supported header or name matches are
 * returned as they are (the same object).
 */
async function sniffShellFile(file: File): Promise<File> {
	if (file.webkitRelativePath?.includes('/')) return file
	if (isClaimedMediaType(file.type)) return file
	let head: Uint8Array
	try {
		head = new Uint8Array(await file.slice(0, HEADER_BYTES).arrayBuffer())
	} catch {
		// an unreadable file keeps its type; the read step reports the failure
		return file
	}
	// an audio extension is decided first (an mp4 brand is also the header of an .m4a); other names keep the header first
	const type = isAudioName(file.name) ? mediaTypeFromName(file.name) : (mediaTypeFromHeader(head) ?? mediaTypeFromName(file.name))
	if (!type || type === file.type) return file
	return new File([file], file.name, { type, lastModified: file.lastModified })
}

export async function sniffShellFiles(files: File[]): Promise<File[]> {
	const out: File[] = []
	for (const file of files) out.push(await sniffShellFile(file))
	return out
}

/**
 * A multi-file shell pick (not a folder) with at least one supported item (picture, video, PDF or audio) is taken one job
 * per file, in order: the supported files upload, an unsupported file fails alone, and one file's failure does not stop
 * the others. A pick with no supported item keeps the single-job path (one job, which fails).
 */
export function splitsIntoSingleJobs(files: File[], directory: boolean): boolean {
	return !directory && files.length > 1
		&& files.some(file => isClaimedMediaType(file.type) && !file.webkitRelativePath?.includes('/'))
}

/**
 * The text of a failed shell media job. Our own short codes (lower case, no sentence) and DOM read errors show the file read
 * text; a sentence of ours (for example the size limit) and the empty-file text keep their message.
 */
export function shellMediaFailureText(error: unknown): string {
	if (!(error instanceof Error) || error.name !== 'Error') return FILE_READ_FAILED_TEXT
	const message = error.message
	if (message === FILE_EMPTY_TEXT) return message
	if (!message || /^[a-z_ ]+$/.test(message)) return FILE_READ_FAILED_TEXT
	return message
}

/**
 * The shell's hello for a shell media upload. It waits the cold-start window (HELLO_WINDOW_MS), not the 10 s classification
 * time, and ends at once when the signal aborts (account change, lock, removal). Resolves null when no valid answer came
 * in the window, when the shell refused, or when the wait was cancelled.
 */
export function waitShellHello(signal: AbortSignal): Promise<HelloResult | null> {
	if (signal.aborted) return Promise.resolve(null)
	return new Promise(resolve => {
		const onAbort = (): void => resolve(null)
		signal.addEventListener('abort', onAbort, { once: true })
		void probeNativeCapabilities(HELLO_WINDOW_MS).then(hello => {
			signal.removeEventListener('abort', onAbort)
			resolve(hello.answered ? hello : null)
		})
	})
}

/** The draft a shell pick belongs to, read live: the key is the account and the peer; live is false once the page is gone or locked. */
export type ShellPickScope = { key: string; live: boolean }

/** True when the draft is the same one and the page is still live (not gone, not locked). */
export function sameShellPickScope(start: ShellPickScope, now: ShellPickScope): boolean {
	return start.live && now.live && start.key === now.key
}

/**
 * Adds a multi-file shell pick one file at a time, in order. The scope the pick started in is passed in (read before the
 * header of the first file is read). Before each file the live scope is compared with it: when it changed, or the page is
 * gone or locked, the files not yet started are dropped (nothing is added for them). A failed file does not stop the next
 * ones. Returns how many files were started.
 */
export async function addShellPickInOrder(
	files: File[],
	start: ShellPickScope,
	scopeNow: () => ShellPickScope,
	addOne: (file: File) => Promise<void>,
): Promise<number> {
	let started = 0
	for (const file of files) {
		if (!sameShellPickScope(start, scopeNow())) break
		started += 1
		try {
			await addOne(file)
		} catch {
			// one file's failure is that file's job; the next file still goes on
		}
	}
	return started
}
