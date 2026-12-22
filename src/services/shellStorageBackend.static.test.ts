/**
 * Current wallet storage boundaries: the browser reads/writes the owner's PouchDB document; a shell enters from the
 * page's own wallet record first and syncs the accepted page record to native storage through the guarded helper.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf8')

const between = (source: string, start: string, end: string) => {
	const at = source.indexOf(start)
	const to = source.indexOf(end, at + start.length)
	return at < 0 || to < 0 ? '' : source.slice(at, to)
}

describe('owner-bound wallet record storage', () => {
	const beamio = read('src/services/beamio.ts')

	it('shell startup prefers its page wallet and holds an unknown read; browser startup resolves its active record', () => {
		const startup = between(beamio, 'const readStorageWithStatus = async', '\nexport const checkStorageWithStatus')
		const shell = startup.slice(0, startup.indexOf('    } else {\n      const blobCompat'))
		const pageRead = shell.indexOf('const page = await readPageIdbInit()')
		const unknown = shell.indexOf("if (page.status === 'unknown')", pageRead)
		const absent = shell.indexOf("if (page.status === 'absent') return { status: 'empty' }", pageRead)
		const nativeRead = shell.indexOf('const nativeFirst = await shellNativeFirstRead(options)')
		expect(pageRead).toBeGreaterThan(-1)
		expect(unknown).toBeGreaterThan(pageRead)
		expect(shell.slice(unknown, absent)).toContain("return { status: 'unavailable', reason: 'native_retry' }")
		expect(absent).toBeGreaterThan(unknown)
		expect(nativeRead).toBeGreaterThan(absent)
		expect(shell.slice(pageRead, nativeRead)).toContain("if (page.status === 'absent') return { status: 'empty' }")
		expect(shell.slice(pageRead, nativeRead)).toContain("return { status: 'loaded', data: entered as unknown as encrypt_keys_object }")

		const browser = startup.slice(startup.indexOf('    } else {\n      const blobCompat'))
		expect(browser).toContain('browserRecordDocId = await activeRecordDocId(readEntryPointerTitle)')
		expect(browser).toContain('database.get(browserRecordDocId, { latest: true })')
		expect(browser).toContain('if (isConfirmedWalletRecordMissing(error)) return { status: \'empty\' }')
		expect(browser).toContain("return { status: 'unavailable', reason: 'indexeddb' }")
	})

	it('the native sync writer probes and protects the existing shell record before calling the bridge', () => {
		const readInit = between(beamio, 'const readInitObject = async', 'const explicitRestoreTargetForOwner')
		expect(readInit).toContain("return shellRecordAsWalletRecord(await shellRecordRead({ ...options, source: options.probe ? 'probe' : 'init' }))")
		const writer = between(beamio, 'const writeInitObject = async', '/** The write of the wallet record')
		expect(writer).toContain('readInitObject({ probe: true })')
		expect(writer).toContain('assertStoredSecretsKept(stored, data)')
		expect(writer).toContain('assertNoPgpPrivate(data)')
		expect(writer).toContain('await shellRecordWrite(data)')
		expect(writer.indexOf('assertStoredSecretsKept(stored, data)')).toBeLessThan(writer.indexOf('await shellRecordWrite(data)'))
		expect(writer).not.toContain('PouchDB(')
	})

	it('a shell saves and verifies its page wallet before starting native sync; browser writes target the owner document', () => {
		const persist = between(beamio, 'export const persistInitRecord = async', '/** The native copy of a shell save')
		// D F2 realigned (stage 3): an unknown page record still throws, except a locked copy of this owner inside the onboarding scope, which is
		// retained first (retainLockedPageCopy) and then replaced as absent (replaceRetained). The write is the same call with that option.
		const pageWrite = persist.indexOf('await persistPageIdbCopy(written')
		// base 41a3a38c pinned syncShellNativeCopy(written); the code passes the stored copy (saved.writtenForStore) since 0.53.x. Stale shape, pin aligned (H47 separate commit).
		const nativeSync = persist.indexOf('const sync = syncShellNativeCopy(saved.writtenForStore)')
		expect(persist).toContain('let ownDoc: string')
		expect(persist).toContain('const pageState = await readPageIdbInit(ownDoc)')
		// H47 M4: the refusal carries its stage and reason for the one log line (PageIdbUnknownError); it still refuses the unknown state
		expect(persist).toContain("} else if (pageState.status === 'unknown') {\n      throw new PageIdbUnknownError(ctx.stage, ")
		expect(persist).toContain('await retainLockedPageCopy(raw, ownerOfRecord(temp))')
		expect(pageWrite).toBeGreaterThan(-1)
		expect(nativeSync).toBeGreaterThan(pageWrite)

		const browser = between(beamio, 'const persistInitRecordBrowser = async', 'const walletStores')
		expect(browser).toContain('const owner = ownerOfRecord(temp)')
		// H47 (c041be6e): the owner document is resolved inside the bounded save wrapper, before any read
		expect(browser).toMatch(/const ownDoc = explicitRestoreOwnerOnly\s*\?\s*explicitRestoreTargetDoc\s*:\s*await runShellPageSave\(/)
		expect(browser).toContain('const own = emptyBase ? emptyBaseStores(walletStores(ownDoc)) : walletStores(ownDoc)')
		expect(browser).toContain('const plan = planBrowserWrite(floorRead)')
		expect(browser).toContain('readPlainForFloor({ ...own, probeInit: probed })')
		expect(browser).toContain("if (plan.action === 'refuse') throw new Error(plan.code)")
		expect(browser.indexOf('readPlainForFloor({ ...own, probeInit: probed })')).toBeLessThan(browser.indexOf('await writeInitObject(record'))
		// D F2/F5 realigned (stage 3): the write names the retained option only when a locked copy was retained first
		expect(browser).toContain('await writeInitObject(record, explicitRestoreOwnerOnly ? ownDoc : undefined, retainedRaw !== null ? { replaceRetained: true } : undefined, ctx)')
	})

	it('a Cache API backup is written only for the legacy init record and only after durable read-back', () => {
		const writer = between(beamio, 'const storageHashData = async', 'const removeChatAuxDoc = async')
		const verify = writer.indexOf('const written = await database.get(docId, { latest: true })')
		const backup = writer.indexOf("if (docId === 'init') await cacheStorageBackup(data)")
		expect(verify).toBeGreaterThan(-1)
		expect(backup).toBeGreaterThan(verify)
		expect(beamio).toContain('await persistInitRecord(temp)')
		expect(beamio).not.toMatch(/await storageHashData\("init", dataB64\)\s*\n\s*stored = true/)
	})

	it('wallet establishment does not start the deprecated page-managed PGP migration', () => {
		const gate = read('src/components/AppEntryGate.tsx')
		expect(gate).not.toContain('startPgpMigrationOnce')
	})
})
