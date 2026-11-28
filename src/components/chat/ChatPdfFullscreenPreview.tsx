import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, Download, Loader2 } from 'lucide-react'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf'

export const PDF_PREVIEW_UNAVAILABLE = 'This PDF cannot be previewed here. Download it to open it.'

export function ChatPdfFullscreenPreview({
	src,
	onClose,
	onDownload,
}: {
	src: Blob
	onClose: () => void
	onDownload: () => void
}) {
	const [pageCount, setPageCount] = useState(0)
	const [error, setError] = useState<string | null>(null)
	const pdfRef = useRef<any>(null)
	const canvasRefs = useRef<HTMLCanvasElement[]>([])
	const pagesRef = useRef<HTMLDivElement | null>(null)

	useEffect(() => {
		let cancelled = false
		setPageCount(0)
		setError(null)
		canvasRefs.current = []
		void (async () => {
			try {
				const data = new Uint8Array(await src.arrayBuffer())
				// Pages are drawn without runtime code generation.
				const pdf = await getDocument({ data, isEvalSupported: false } as any).promise
				if (cancelled) {
					await pdf.destroy()
					return
				}
				pdfRef.current = pdf
				setPageCount(pdf.numPages)
			} catch {
				if (!cancelled) setError(PDF_PREVIEW_UNAVAILABLE)
			}
		})()
		return () => {
			cancelled = true
			const pdf = pdfRef.current
			pdfRef.current = null
			if (pdf) void pdf.destroy()
		}
	}, [src])

	useEffect(() => {
		const pdf = pdfRef.current
		const container = pagesRef.current
		if (!pdf || !container || !pageCount) return
		let cancelled = false
		void (async () => {
			try {
				for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
					if (cancelled) return
					const canvas = canvasRefs.current[pageNumber - 1]
					if (!canvas) continue
					const page = await pdf.getPage(pageNumber)
					const baseViewport = page.getViewport({ scale: 1 })
					const availableWidth = Math.max(280, container.clientWidth - 24)
					const scale = Math.min(1.6, availableWidth / baseViewport.width)
					const viewport = page.getViewport({ scale })
					const pixelRatio = Math.min(window.devicePixelRatio || 1, 2)
					canvas.width = Math.ceil(viewport.width * pixelRatio)
					canvas.height = Math.ceil(viewport.height * pixelRatio)
					canvas.style.width = `${viewport.width}px`
					canvas.style.height = `${viewport.height}px`
					const context = canvas.getContext('2d')
					if (!context) continue
					context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
					await page.render({ canvasContext: context, viewport }).promise
				}
			} catch {
				if (!cancelled) setError(PDF_PREVIEW_UNAVAILABLE)
			}
		})()
		return () => { cancelled = true }
	}, [pageCount])

	const chromeBtn =
		'pointer-events-auto grid h-11 w-11 place-items-center rounded-full border border-white/35 bg-white/20 text-white/90 shadow-[0_2px_10px_rgba(0,0,0,0.35)] backdrop-blur-md transition hover:bg-white/30'

	return (
		<div className="fixed inset-0 z-[120] flex flex-col bg-slate-950/95" role="dialog" aria-modal="true" aria-label="PDF preview">
			<div className="pointer-events-none fixed inset-x-0 top-0 z-10 flex items-center justify-between gap-2 px-4 pt-[max(1rem,env(safe-area-inset-top,0px))]">
				<button type="button" tabIndex={-1} onClick={onClose} aria-label="Back" className={chromeBtn}>
					<ChevronLeft className="h-5 w-5" strokeWidth={2.5} aria-hidden />
				</button>
				<button type="button" tabIndex={-1} onClick={onDownload} aria-label="Download PDF" className={chromeBtn}>
					<Download className="h-5 w-5" aria-hidden />
				</button>
			</div>
			<div ref={pagesRef} className="min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-auto px-2 pb-[env(safe-area-inset-bottom,0px)] pt-[calc(max(1rem,env(safe-area-inset-top,0px))+3.25rem)]">
				<div className="mx-auto flex min-h-full w-full min-w-0 max-w-3xl flex-col items-center gap-3 rounded-xl bg-slate-700/50 py-3 shadow-2xl">
					{Array.from({ length: pageCount }, (_, index) => (
						<canvas
							key={index}
							ref={canvas => { if (canvas) canvasRefs.current[index] = canvas }}
							className="block h-auto max-w-full bg-white shadow-md"
							aria-label={`PDF page ${index + 1}`}
						/>
					))}
					{!error && !pageCount ? <Loader2 className="my-10 h-6 w-6 animate-spin text-white/75" aria-label="Loading PDF" /> : null}
					{error ? (
						<div role="alert" className="m-4 flex flex-col items-center gap-3 rounded-xl bg-slate-900/80 px-4 py-4 text-center text-sm text-white">
							<span>{error}</span>
							<button type="button" onClick={onDownload} className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-slate-900">
								Download file
							</button>
						</div>
					) : null}
				</div>
			</div>
		</div>
	)
}
