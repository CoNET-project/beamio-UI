import fs from 'fs'
import path from 'path'

const mockFetch = jest.fn()
jest.mock('../services/chatMediaWorkerBridge', () => ({ fetchAndDecryptFragment: (...a: unknown[]) => mockFetch(...a) }))

import { imageRecordUrl, mediaRecordObjectUrl } from './attachmentBlobType'
import { chatFileManifestForDisplay, decryptChatFileManifest } from './chatFileMessage'
import { decryptVoiceFragment } from './voiceMessage'

const bytes = new Uint8Array([1, 2, 3])
const manifest = (extra: Record<string, unknown>) => ({
	type: 'file_message_v1', fragmentHash: '0x1', key: 'k', iv: 'i', name: 'a.bin', count: 1, sizeBytes: 3,
	files: [{ name: 'a.bin', sizeBytes: 3 }], previewName: '.a.preview', ...extra,
}) as any

const OFF_LIST: unknown[] = ['text/plain', 'application/zip', 'application/json', 'video/mp4, text/plain', 'image/png,text/plain', 'video/unlisted', '', undefined, 7]

const decrypt = async (extra: Record<string, unknown>) => {
	mockFetch.mockImplementation(async () => ({ kind: 'files', files: { 'a.bin': bytes, '.a.preview': bytes } }))
	const result = await decryptChatFileManifest(manifest(extra))
	return { main: result.get('a.bin')!.type, preview: result.get('.a.preview')!.type }
}

describe('attachment Blob types are fixed by kind', () => {
	it('a PDF attachment is always typed as PDF', async () => {
		for (const mime of [...OFF_LIST, 'application/pdf', 'video/mp4']) {
			expect(await decrypt({ mediaKind: 'pdf', mime })).toEqual({ main: 'application/pdf', preview: 'image/jpeg' })
		}
	})

	it('a video attachment keeps a listed video type and otherwise uses video/mp4', async () => {
		for (const mime of [...OFF_LIST, 'application/pdf', 'image/png']) {
			expect((await decrypt({ mediaKind: 'video', mime })).main).toBe('video/mp4')
		}
		expect((await decrypt({ mediaKind: 'video', mime: 'video/webm;codecs=vp9,opus' })).main).toBe('video/webm')
		expect((await decrypt({ mediaKind: 'video', mime: 'VIDEO/QuickTime' })).main).toBe('video/quicktime')
	})

	it('a picture preview keeps a listed raster type and otherwise uses image/jpeg; the full file stays generic', async () => {
		for (const mime of [...OFF_LIST, 'application/pdf', 'video/mp4']) {
			expect(await decrypt({ mediaKind: 'image', mime })).toEqual({ main: 'application/octet-stream', preview: 'image/jpeg' })
		}
		expect((await decrypt({ mediaKind: 'image', mime: 'image/png' })).preview).toBe('image/png')
	})

	it('files without a media kind are generic whatever they declare', async () => {
		expect(await decrypt({ mime: 'video/mp4' })).toEqual({ main: 'application/octet-stream', preview: 'image/jpeg' })
	})

	it('a voice message keeps a listed audio type and otherwise uses audio/webm', async () => {
		const voice = async (mime: unknown) => {
			mockFetch.mockImplementation(async () => ({ kind: 'plain', plain: bytes }))
			return (await decryptVoiceFragment(manifest({ mime }))).type
		}
		for (const mime of [...OFF_LIST, 'application/pdf']) expect(await voice(mime)).toBe('audio/webm')
		expect(await voice('audio/mp4')).toBe('audio/mp4')
		expect(await voice('audio/webm;codecs=opus')).toBe('audio/webm')
	})

	it('a picture of an unlisted type is shown as an ordinary file', () => {
		const listed = manifest({ mediaKind: 'image', mime: 'image/webp' })
		expect(chatFileManifestForDisplay(listed)).toBe(listed)
		const older = manifest({ mediaKind: 'image' })
		expect(chatFileManifestForDisplay(older)).toBe(older)
		for (const mime of ['image/svg+xml', 'image/unlisted', 'application/zip']) {
			const shown = chatFileManifestForDisplay(manifest({ mediaKind: 'image', mime }))
			expect(shown.mediaKind).toBeUndefined()
			expect(shown.mime).toBeUndefined()
		}
		const chat = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
		expect(chat).toContain('chatFileManifestForDisplay(stableManifest)')
	})
})

describe('stored picture and media records', () => {
	const made: string[] = []
	const original = URL.createObjectURL
	beforeEach(() => {
		made.length = 0
		URL.createObjectURL = (blob: any) => { made.push(blob.type); return 'blob:test' }
	})
	afterAll(() => { URL.createObjectURL = original })

	it('object URLs carry only listed types', async () => {
		const stored = (type: string) => new Blob([bytes], { type })
		await imageRecordUrl(stored('image/png'), 'image/png')
		await imageRecordUrl(stored('image/jpg'), 'image/jpg')
		for (const type of ['text/plain', 'application/zip', 'image/png, text/plain']) await imageRecordUrl(stored(type), type)
		mediaRecordObjectUrl(stored('video/webm'), 'video/webm')
		mediaRecordObjectUrl(stored('audio/mpeg'), 'audio/mpeg')
		mediaRecordObjectUrl(stored('text/plain'), 'text/plain')
		expect(made).toEqual([
			'image/png', 'image/jpg',
			'application/octet-stream', 'application/octet-stream', 'application/octet-stream',
			'video/webm', 'audio/mpeg', 'application/octet-stream',
		])
	})

	it('an SVG picture is returned as a data URL', async () => {
		const url = await imageRecordUrl(new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'image/svg+xml')
		expect(url.startsWith('data:image/svg+xml;base64,')).toBe(true)
		expect(made).toEqual([])
	})

	it('both stored-record readers and the media hook use these helpers', () => {
		const read = (file: string) => fs.readFileSync(path.join(__dirname, file), 'utf8')
		expect(read('./ipfsImageLibrary.ts')).toContain('return imageRecordUrl(record.blob, record.mime)')
		expect(read('./ipfsMediaLibrary.ts')).toContain('return mediaRecordObjectUrl(record.blob, record.mime)')
		expect(read('../hooks/useIpfsMediaSrc.ts')).not.toContain('createObjectURL')
	})
})
