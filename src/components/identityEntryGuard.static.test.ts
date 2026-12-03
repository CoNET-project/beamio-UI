/**
 * the chat is an identity entry in a shell without identity.native-keys.v1. Every place that opens the
 * chat page must show the same unavailable notice (ShellChatGate). This test lists the files that open the chat page, so a new one
 * cannot appear unguarded: it fails until the file is added here and wrapped. Reads the source; SYNTHETIC values only.
 */
import fs from 'fs'
import path from 'path'

const SRC = path.join(__dirname, '..')

function walk(dir: string, out: string[] = []): string[] {
	for (const name of fs.readdirSync(dir)) {
		const full = path.join(dir, name)
		const st = fs.statSync(full)
		if (st.isDirectory()) walk(full, out)
		else if (/\.(tsx?|jsx?)$/.test(name) && !/\.test\./.test(name)) out.push(full)
	}
	return out
}

/** Files that import the chat page itself (not its sub-components). */
const CHAT_PAGE_IMPORT = /from\s+['"](?:@\/pages\/chat|@\/pages\/chat\/index|\.\.?\/(?:\.\.\/)*pages\/chat(?:\/index)?|\.\/chat)['"]/

describe('identity entries: the chat page is always behind ShellChatGate', () => {
	const importers = walk(SRC)
		// The chat page's own folder is the implementation of the page, not an entry point to it.
		.filter((f) => !path.relative(SRC, f).startsWith(path.join('pages', 'chat') + path.sep))
		.filter((f) => CHAT_PAGE_IMPORT.test(fs.readFileSync(f, 'utf8')))
		.map((f) => path.relative(SRC, f))
		.sort()

	it('the files that open the chat page are the known set', () => {
		expect(importers).toEqual(['App.tsx'])
	})

	it('routes both chat entries through AppEntryGate and the platform-specific chat host', () => {
		const app = fs.readFileSync(path.join(SRC, 'App.tsx'), 'utf8')
		const gatedRoutes = app.slice(app.indexOf('<Route element={<AppEntryGate />}>'))
		for (const route of ['/Chat', '/chat']) {
			expect(gatedRoutes).toContain(`<Route path="${route}" element={isCashTreesNativeWebView() ? <ShellChatGate><Chat /></ShellChatGate> : <BrowserChatOutlet />} />`)
		}
		expect(app).toContain('<BrowserChatHost content={<ShellChatGate><Chat key={browserVoiceEoa.toLowerCase()} onDeclineV4={declineBrowserIncomingVoiceOffer} /></ShellChatGate>}>')
	})

	it('ends browser voice before pausing gossip on pagehide', () => {
		const app = fs.readFileSync(path.join(SRC, 'App.tsx'), 'utf8')
		expect(app).toMatch(/const onPageHide = \(\) => \{\s+closeBrowserVoiceCall\('page_reload'\)[\s\S]*?pauseGossipListenOnBackground\(setGossip\)/)
		expect(app).toContain("window.addEventListener('pagehide', onPageHide)")
		expect(app).toMatch(/useLayoutEffect\(\(\) => \{\s+switchVoiceV4RecipientAccount[^\n]*\n\s+switchBrowserVoiceAccount\(browserVoiceEoa\)\s+\}, \[browserVoiceEoa\]\)/)
	})

	it('the contact preview opens the same chat route', () => {
		const preview = fs.readFileSync(path.join(SRC, 'components', 'Home', 'BeamioContactProfilePreview.tsx'), 'utf8')
		expect(preview).toMatch(/setChatHomeItem\(item\)\s+navigate\('\/chat'\)/)
	})
})
