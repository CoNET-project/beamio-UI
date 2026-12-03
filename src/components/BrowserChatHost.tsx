import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { hasBrowserVoiceCall, subscribeBrowserVoiceCall } from '@/services/browserVoiceCallLifecycle'

const Outlet = createContext<(node: HTMLDivElement | null) => void>(() => {})

export function BrowserChatOutlet() {
	return <div className="contents" ref={useContext(Outlet)} />
}

/** During a call the App keeps the same media/view subtree, even when the route outlet disappears. */
export function BrowserChatHost({children, content}: {children: ReactNode; content: ReactNode}) {
	const [outlet, setOutlet] = useState<HTMLDivElement | null>(null)
	const [container] = useState(() => {
		if (typeof document === 'undefined') return null
		const node = document.createElement('div')
		node.className = 'contents'
		return node
	})
	const parking = useRef<HTMLDivElement>(null)
	const inCall = useSyncExternalStore(subscribeBrowserVoiceCall, hasBrowserVoiceCall, () => false)
	useLayoutEffect(() => {
		if (container) (outlet ?? parking.current)?.appendChild(container)
	}, [container, outlet])
	return (
		<Outlet.Provider value={setOutlet}>
			{children}
			<div hidden ref={parking} />
			{container && (outlet || inCall) ? createPortal(content, container) : null}
		</Outlet.Provider>
	)
}
