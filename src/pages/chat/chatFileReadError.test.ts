// Real pure functions from chatFileReadError.ts; errors are DOMException and Error doubles.
// The entry wiring (which catch passes which directory flag) is covered by static checks on chat.tsx and by the real
// queue test in fileDraftSendQueue.test.ts. Coverage type is stated per case below.
import * as fs from 'fs'
import * as path from 'path'
import {
	dropItemsAreDirectory,
	FILE_EMPTY_TEXT,
	FILE_READ_FAILED_TEXT,
	FOLDER_READ_FAILED_TEXT,
	hasFolderPath,
	isNotFoundReadError,
	readFailureText,
	THUMBNAIL_FAILED_TEXT,
	thumbnailErrorText,
} from './chatFileReadError'

const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')
const fileMessage = fs.readFileSync(path.join(__dirname, '../../utils/chatFileMessage.ts'), 'utf8')

const notFound = () => new DOMException('A requested file or directory could not be found at the time an operation was processed.', 'NotFoundError')
const notReadable = () => new DOMException('The requested file could not be read, typically due to permission problems.', 'NotReadableError')
const noContent = () => Object.assign(new Error('No readable file content'), { name: 'ChatFileNoReadableContent' })

// Synthetic double of a read of a video blob: readable bytes, empty, or failed. Coverage: real pure mapping + double errors.
const ENTRIES = ['picker (system choose / album)', 'drop (single file dragged in)', 'web recorder onstop (now picker)'] as const

describe('single file (no directory evidence): never the folder text, never raw DOMException text', () => {
	for (const entry of ENTRIES) {
		it(`${entry}: NotFoundError shows the file text`, () => {
			const text = readFailureText(notFound(), false)
			expect(text).toBe(FILE_READ_FAILED_TEXT)
			expect(text).not.toBe(FOLDER_READ_FAILED_TEXT)
			expect(text).not.toMatch(/file or directory|could not be found at the time/)
		})
		it(`${entry}: NotReadableError shows the file text`, () => {
			expect(readFailureText(notReadable(), false)).toBe(FILE_READ_FAILED_TEXT)
		})
		it(`${entry}: empty file keeps the empty text`, () => {
			expect(readFailureText(new Error(FILE_EMPTY_TEXT), false)).toBe(FILE_EMPTY_TEXT)
		})
		it(`${entry}: unreadable bundle (every file skipped) shows the file text`, () => {
			expect(readFailureText(noContent(), false)).toBe(FILE_READ_FAILED_TEXT)
		})
	}
	it('a plain error from our own code keeps its message (not a read failure)', () => {
		expect(readFailureText(new Error('signing key unavailable'), false)).toBe('signing key unavailable')
	})
})

describe('real directory evidence: the folder text stays', () => {
	it('NotFoundError with directory evidence shows the folder text', () => {
		expect(readFailureText(notFound(), true)).toBe(FOLDER_READ_FAILED_TEXT)
	})
	it('NotReadableError with directory evidence shows the folder text', () => {
		expect(readFailureText(notReadable(), true)).toBe(FOLDER_READ_FAILED_TEXT)
	})
	it('unreadable bundle with directory evidence shows the folder text', () => {
		expect(readFailureText(noContent(), true)).toBe(FOLDER_READ_FAILED_TEXT)
	})
})

describe('directory evidence', () => {
	it('a folder path on a file is evidence', () => {
		expect(hasFolderPath([{ webkitRelativePath: 'dir/a.webm' }])).toBe(true)
	})
	it('a top-level single file is not evidence', () => {
		expect(hasFolderPath([{ webkitRelativePath: '' }])).toBe(false)
		expect(hasFolderPath([{}])).toBe(false)
	})
	it('NotFoundError is recognised by name and by message', () => {
		expect(isNotFoundReadError(notFound())).toBe(true)
		expect(isNotFoundReadError(new Error('could not be found at the time an operation was processed'))).toBe(true)
		expect(isNotFoundReadError(notReadable())).toBe(false)
	})
})

describe('wiring in chat.tsx and chatFileMessage.ts (static, coverage type: source check)', () => {
	it('the web recorder onstop routes through the picker, not the drop default', () => {
		const at = chat.indexOf('recorder.onstop = () => {')
		expect(at).toBeGreaterThan(0)
		const body = chat.slice(at, at + 900)
		expect(body).toMatch(/void addChatFiles\(\[file\], null, 'picker'\)/)
		expect(body).not.toMatch(/void addChatFiles\(\[file\]\)/)
	})
	it('no folder text literal remains in chat.tsx; it lives only in chatFileReadError.ts', () => {
		expect(chat).not.toMatch(/'This folder could not be read/)
		expect(chat).not.toMatch(/chatFileReadErrorMessage/)
	})
	it('the drop empty branch shows the folder text only with directory evidence', () => {
		expect(chat).toMatch(/setFileError\(directory\s*\?\s*FOLDER_READ_FAILED_TEXT/)
		expect(chat).toMatch(/addChatFiles\(files, folderHint, 'drop', folder\)/)
	})
	it('the crypto stage names its unreadable-content error for the page mapping', () => {
		expect(fileMessage).toMatch(/name: 'ChatFileNoReadableContent'/)
		expect(fileMessage).not.toMatch(/'This folder could not be read/)
	})
})

// Covers the synchronous drop flag, the thumbnail texts, and the empty recording text.
describe('drop directory flag, thumbnail text and empty recording (coverage: pure functions and static source checks)', () => {
	const dirItem = { webkitGetAsEntry: () => ({ isDirectory: true }) }
	const fileItem = { webkitGetAsEntry: () => ({ isDirectory: false }) }
	const throwingItem = { webkitGetAsEntry: () => { throw new Error('entry unavailable') } }
	const nullEntryItem = { webkitGetAsEntry: () => null }

	it('a directory item is a directory; a file item, a null entry or a throwing entry is not', () => {
		expect(dropItemsAreDirectory([dirItem])).toBe(true)
		expect(dropItemsAreDirectory([fileItem])).toBe(false)
		expect(dropItemsAreDirectory([nullEntryItem])).toBe(false)
		expect(dropItemsAreDirectory([throwingItem, dirItem])).toBe(true)
		expect(dropItemsAreDirectory([throwingItem])).toBe(false)
		expect(dropItemsAreDirectory(null)).toBe(false)
	})

	it('a folder drop whose early read fails keeps the folder text (filesFromDropTransfer throws a non-NotFound error)', () => {
		const early = new DOMException('The requested file could not be read.', 'NotReadableError')
		expect(readFailureText(early, dropItemsAreDirectory([dirItem]))).toBe(FOLDER_READ_FAILED_TEXT)
	})

	it('a single-file drop with the same error shows the file text, never the folder text', () => {
		const early = new DOMException('The requested file could not be read.', 'NotReadableError')
		expect(readFailureText(early, dropItemsAreDirectory([fileItem]))).toBe(FILE_READ_FAILED_TEXT)
	})

	it('the video thumbnail: a single video shows the existing video text for a read error; a plain message is kept', () => {
		expect(thumbnailErrorText(new DOMException('x', 'NotReadableError'), false, true)).toBe(THUMBNAIL_FAILED_TEXT)
		expect(thumbnailErrorText(new Error('Video thumbnail timed out; continuing upload.'), false, true)).toBe('Video thumbnail timed out; continuing upload.')
	})

	it('a single image thumbnail shows nothing (no text of its own nearby); a folder keeps its mapping', () => {
		expect(thumbnailErrorText(new DOMException('x', 'NotReadableError'), false, false)).toBeNull()
		expect(thumbnailErrorText(new DOMException('x', 'NotReadableError'), true, false)).toBe(FOLDER_READ_FAILED_TEXT)
		expect(thumbnailErrorText(new DOMException('x', 'NotReadableError'), true, true)).toBe(FOLDER_READ_FAILED_TEXT)
	})

	it('the file-read text never reaches a thumbnail of a single file (static: both thumbnail sites use thumbnailErrorText)', () => {
		expect(chat).toMatch(/const text = thumbnailErrorText\(error, directory, Boolean\(videoFile\)\)/)
		expect(chat).toMatch(/const text = thumbnailErrorText\(error, directory, false\)/)
	})

	it('the drop handler takes the directory flag synchronously and uses it in both branches (static)', () => {
		expect(chat).toMatch(/const droppedDirectory = dropItemsAreDirectory\(dataTransfer\.items\)[\s\S]*?const dropWork = filesFromDropTransfer\(dataTransfer, directFiles\)/)
		expect(chat).toMatch(/const folder = directory \|\| droppedDirectory/)
		expect(chat).toMatch(/\}\)\.catch\(error => \{\s*setFileError\(readFailureText\(error, droppedDirectory\)\)/)
	})

	it('an empty web recording shows the existing empty text, not silence (static, the onstop branch)', () => {
		expect(chat).toMatch(/if \(blob\.size > 0\) \{[\s\S]*?void addChatFiles\(\[file\], null, 'picker'\)[\s\S]*?\} else \{\s*\/\/ an empty recording is not silent\s*setFileError\(FILE_EMPTY_TEXT\)/)
	})
})
