import { GROUP_CHAT_DISABLED_MESSAGE } from '@/services/groupChatPolicy'

type Props = {
	onClose: () => void
}

/** Legacy in-app group route: preserve stored data and present a controlled exit. */
export default function GroupChatScreen({ onClose }: Props) {
	return (
		<div className="flex h-full min-h-0 flex-col items-center justify-center gap-4 bg-[#F1F8ED] p-6 text-center">
			<p role="status" className="text-sm text-slate-600">{GROUP_CHAT_DISABLED_MESSAGE}</p>
			<button type="button" onClick={onClose} className="rounded-full bg-white px-5 py-3 text-sm font-semibold text-slate-800">
				Back to chats
			</button>
		</div>
	)
}
