import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

const mockGetDocument = jest.fn()
jest.mock('pdfjs-dist/legacy/build/pdf', () => ({ getDocument: (...a: unknown[]) => mockGetDocument(...a) }))

import { ChatPdfFullscreenPreview, PDF_PREVIEW_UNAVAILABLE } from './ChatPdfFullscreenPreview'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const source = () => {
	const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'application/pdf' })
	;(blob as any).arrayBuffer = async () => new Uint8Array([1, 2, 3]).buffer
	return blob
}

describe('PDF preview', () => {
	let host: HTMLDivElement
	let root: Root
	const created = jest.fn(() => 'blob:test')
	const original = URL.createObjectURL
	beforeEach(() => {
		created.mockClear()
		created.mockImplementation(() => 'blob:test')
		URL.createObjectURL = created as any
		URL.revokeObjectURL = () => {}
		host = document.createElement('div')
		document.body.appendChild(host)
		root = createRoot(host)
	})
	afterEach(() => {
		act(() => root.unmount())
		host.remove()
		URL.createObjectURL = original
	})

	const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }

	it('asks pdf.js to draw without runtime code generation', async () => {
		mockGetDocument.mockImplementation(() => ({ promise: new Promise(() => {}) }))
		await act(async () => { root.render(<ChatPdfFullscreenPreview src={source()} onClose={() => {}} onDownload={() => {}} />) })
		await settle()
		expect(mockGetDocument).toHaveBeenCalledWith(expect.objectContaining({ isEvalSupported: false }))
	})

	it('offers a download, and embeds nothing, when the document cannot be rendered', async () => {
		mockGetDocument.mockImplementation(() => ({ promise: Promise.reject(new Error('unreadable')) }))
		const onDownload = jest.fn()
		await act(async () => { root.render(<ChatPdfFullscreenPreview src={source()} onClose={() => {}} onDownload={onDownload} />) })
		await settle()
		expect(host.querySelector('[role="alert"]')?.textContent).toContain(PDF_PREVIEW_UNAVAILABLE)
		expect(host.querySelectorAll('iframe, frame, object, embed')).toHaveLength(0)
		expect(created).not.toHaveBeenCalled()
		const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Download file')!
		act(() => { button.click() })
		expect(onDownload).toHaveBeenCalledTimes(1)
	})
})
