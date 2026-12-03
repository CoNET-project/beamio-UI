import { readFileSync } from 'fs'
import { join } from 'path'

test('the browser link watchdog ends the call without sending an authenticated end', () => {
	const chat = readFileSync(join(__dirname, 'chat.tsx'), 'utf8')
	const watchdog = chat.slice(chat.indexOf('const decision = tickVoiceLink'), chat.indexOf("if (decision.startedReconnecting)"))
	expect(watchdog).toMatch(/if \(decision.kind === 'lost'\) \{[\s\S]*?endVoiceCall\('ended', false\)/)
})
