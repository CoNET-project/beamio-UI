/**
 * Blob types for attachments are fixed by kind. A declared type is used only when its base type is on the
 * list for that kind; parameters are dropped; anything else becomes the kind's default.
 */
const RASTER_IMAGE_TYPES: ReadonlySet<string> = new Set([
	'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/apng', 'image/gif', 'image/webp', 'image/avif',
	'image/bmp', 'image/tiff', 'image/heic', 'image/heif', 'image/x-icon', 'image/vnd.microsoft.icon',
])

const VIDEO_TYPES: ReadonlySet<string> = new Set([
	'video/mp4', 'video/webm', 'video/ogg', 'video/quicktime', 'video/x-m4v', 'video/mpeg', 'video/3gpp',
	'video/3gpp2', 'video/x-matroska', 'video/x-msvideo', 'video/mp2t',
])

const AUDIO_TYPES: ReadonlySet<string> = new Set([
	'audio/webm', 'audio/ogg', 'audio/opus', 'audio/mp4', 'audio/mpeg', 'audio/mp3', 'audio/aac', 'audio/x-m4a',
	'audio/m4a', 'audio/wav', 'audio/wave', 'audio/x-wav', 'audio/flac', 'audio/amr', 'audio/3gpp', 'audio/3gpp2',
	'audio/x-caf',
])

export const PDF_BLOB_TYPE = 'application/pdf'
const OPAQUE_BLOB_TYPE = 'application/octet-stream'
const SVG_TYPE = 'image/svg+xml'

const baseType = (declared: unknown): string =>
	typeof declared === 'string' ? declared.split(';')[0].trim().toLowerCase() : ''

const listed = (declared: unknown, allowed: ReadonlySet<string>, fallback: string): string => {
	const base = baseType(declared)
	return allowed.has(base) ? base : fallback
}

export const isRasterImageType = (declared: unknown): boolean => RASTER_IMAGE_TYPES.has(baseType(declared))
export const imageBlobType = (declared: unknown): string => listed(declared, RASTER_IMAGE_TYPES, 'image/jpeg')
export const videoBlobType = (declared: unknown): string => listed(declared, VIDEO_TYPES, 'video/mp4')
export const audioBlobType = (declared: unknown): string => listed(declared, AUDIO_TYPES, 'audio/webm')

const retyped = (blob: Blob, type: string): Blob => (blob.type === type ? blob : new Blob([blob], { type }))

/** Object URL for a stored video or audio record. */
export function mediaRecordObjectUrl(blob: Blob, declared: unknown): string {
	const base = baseType(declared)
	const type = VIDEO_TYPES.has(base) || AUDIO_TYPES.has(base) ? base : OPAQUE_BLOB_TYPE
	return URL.createObjectURL(retyped(blob, type))
}

/**
 * Display URL for a stored picture. Listed raster types get an object URL of that type, SVG pictures get a
 * `data:` URL, and anything else gets an object URL of the generic binary type.
 */
export async function imageRecordUrl(blob: Blob, declared: unknown): Promise<string> {
	const base = baseType(declared)
	if (base === SVG_TYPE) {
		const svg = retyped(blob, SVG_TYPE)
		return new Promise<string>((resolve, reject) => {
			const reader = new FileReader()
			reader.onload = () => resolve(String(reader.result || ''))
			reader.onerror = () => reject(reader.error || new Error('Picture could not be read.'))
			reader.readAsDataURL(svg)
		})
	}
	return URL.createObjectURL(retyped(blob, RASTER_IMAGE_TYPES.has(base) ? base : OPAQUE_BLOB_TYPE))
}
