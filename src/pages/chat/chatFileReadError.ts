// Read-failure texts for chat file attachments.
// Pure functions, no React. The folder text is shown only when there is real directory evidence.

export const FILE_READ_FAILED_TEXT = 'The selected file could not be read. Please choose it again.'
export const FILE_EMPTY_TEXT = 'The selected file is empty or unavailable. Please choose it again.'
export const FOLDER_READ_FAILED_TEXT = 'This folder could not be read. Drop the files inside it, or try again.'

// chatFileMessage.ts sets this error name when every file of a bundle was skipped as unreadable.
export const NO_READABLE_CONTENT_NAME = 'ChatFileNoReadableContent'

export function isNotFoundReadError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : ''
	return (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'NotFoundError')
		|| /could not be found at the time an operation was processed/i.test(message)
}

function isDomError(error: unknown): boolean {
	return typeof DOMException !== 'undefined' && error instanceof DOMException
}

function isNoReadableContent(error: unknown): boolean {
	return error instanceof Error && error.name === NO_READABLE_CONTENT_NAME
}

/** Directory evidence: a path with a folder part, or a directory entry from the drop. A stub-derived name is not evidence. */
export function hasFolderPath(files: ReadonlyArray<{ webkitRelativePath?: string }>): boolean {
	return files.some(file => (file.webkitRelativePath || '').includes('/'))
}

/**
 * The text for a read or encryption failure.
 * - directory = true (real folder evidence): NotFound, other DOM read errors and unreadable content show the folder text.
 * - directory = false (single file, camera, picker): DOM read errors and unreadable content show the file text, never the raw DOMException text.
 * Plain Error messages from our own code (empty file, signing key, file name) keep their message.
 */
export function readFailureText(error: unknown, directory: boolean): string {
	const message = error instanceof Error ? error.message : ''
	if (directory) {
		if (isDomError(error) || isNoReadableContent(error)) return FOLDER_READ_FAILED_TEXT
		return message || FOLDER_READ_FAILED_TEXT
	}
	if (message === FILE_EMPTY_TEXT) return FILE_EMPTY_TEXT
	if (isDomError(error) || isNoReadableContent(error)) return FILE_READ_FAILED_TEXT
	return message || FILE_READ_FAILED_TEXT
}

// Existing thumbnail text of the page: shown for a single video only; never the file-read text.
export const THUMBNAIL_FAILED_TEXT = 'Video thumbnail could not be created.'

/**
 * Directory flag taken synchronously in the drop event, before any await: true when an item is a directory entry.
 * An item whose entry cannot be read is not evidence.
 */
export function dropItemsAreDirectory(items: ArrayLike<{ webkitGetAsEntry?: () => { isDirectory?: boolean } | null }> | null | undefined): boolean {
	if (!items) return false
	for (let i = 0; i < items.length; i += 1) {
		try {
			const item = items[i]
			const entry = item && typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null
			if (entry && entry.isDirectory) return true
		} catch {
			// an unreadable entry is not evidence
		}
	}
	return false
}

/**
 * Thumbnail failure text. The thumbnail never blocks the upload.
 * - directory: the folder mapping (readFailureText).
 * - single video: the existing video thumbnail text for a DOM read error; a plain message keeps its message.
 * - single image (no text of its own nearby): nothing is shown (null).
 */
export function thumbnailErrorText(error: unknown, directory: boolean, isVideo: boolean): string | null {
	if (directory) return readFailureText(error, true)
	if (!isVideo) return null
	if (isDomError(error) || isNoReadableContent(error)) return THUMBNAIL_FAILED_TEXT
	const message = error instanceof Error ? error.message : ''
	return message || THUMBNAIL_FAILED_TEXT
}
