/**
 * @jest-environment node
 */
// the library ACK primitives had no test, so "a failure counts as an ACK" or "the ACK is short-circuited" left every test green and would have rebuilt the G1 loss.
import { readFileSync } from 'fs'
import { join } from 'path'
import { appendFailureCodeOf, appendFailureOf, appendHistoryAck, clearAppendFailure, isRemoteFailure, noteAppendFailure, resetAppendFailuresForTest } from './historyAppendAck'

const entry = { peer: '0xaa', dir: 'out' as const, ts: 1, sendId: 's1', body: '{}' }

describe('appendHistoryAck (the ACK of history.append)', () => {
	it('no worker client: no ACK', async () => {
		expect(await appendHistoryAck(null, entry)).toBe(false)
		expect(await appendHistoryAck(undefined, entry)).toBe(false)
	})
	it('the append throws, rejects or times out: no ACK', async () => {
		expect(await appendHistoryAck({ history: { append: async () => { throw new Error('worker_timeout') } } }, entry)).toBe(false)
		expect(await appendHistoryAck({ history: { append: () => Promise.reject(new Error('refused')) } }, entry)).toBe(false)
		expect(await appendHistoryAck({ history: { append: () => { throw new Error('sync throw') } } }, entry)).toBe(false)
	})
	it('the append resolves: ACK, and exactly that entry was sent once', async () => {
		const seen: unknown[] = []
		expect(await appendHistoryAck({ history: { append: async (e: unknown) => { seen.push(e) } } }, entry)).toBe(true)
		expect(seen).toEqual([entry])
	})
	it('it does not ACK before the append has finished', async () => {
		let release: () => void = () => undefined
		const gate = new Promise<void>((r) => { release = r })
		let acked = false
		const p = appendHistoryAck({ history: { append: () => gate } }, entry).then((v) => { acked = v })
		await new Promise<void>((r) => setImmediate(r))
		expect(acked).toBe(false)
		release()
		await p
		expect(acked).toBe(true)
	})
})

describe('the bridge hands its live client to the primitive (wiring)', () => {
	const bridge = readFileSync(join(__dirname, 'chatWorkerBridge.ts'), 'utf8')
	it('appendWorkerHistoryAck is appendHistoryAck over the active client; adds only the failure code, the hook option and the success clear (no other path to a "true")', () => {
		expect(bridge).toMatch(/export const appendWorkerHistoryAck = \(entry: Omit<HistoryEntry, 'seq'>\): Promise<boolean> => \{/)
		expect(bridge).toMatch(/return appendHistoryAck\(activeClient, entry, \{/)
		expect(bridge).toMatch(/import \{ appendFailureCodeOf, appendHistoryAck, clearAppendFailure, noteAppendFailure \} from '\.\/historyAppendAck'/)
		const fn = bridge.slice(bridge.indexOf('export const appendWorkerHistoryAck'), bridge.indexOf('Global decrypted history'))
		expect(fn).toMatch(/\.then\(\(ok\) => \{\s*if \(ok\) clearAppendFailure\(entry\.sendId\)\s*return ok\s*\}\)/) // the result is the primitive's result, unchanged
		expect(fn).not.toMatch(/return true/)
	})
})

describe('an index that does not hold the record', () => {
	it('is "not confirmed as saved" (local), never "saved here, remote pending"', () => {
		expect(appendFailureCodeOf('remote_commit_failed:record_missing')).toBe('local')
		expect(appendFailureCodeOf('remote_commit_failed:pointer')).toBe('pointer')
	})
})

// P2（PM J131）：自 qaRemoteFault.test.tsx 改写保留的产品用例。QA 选项透传断言与 QA 复位已删除。
const src = (rel: string) => readFileSync(join(__dirname, rel), 'utf8')
const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

describe('the failure codes (what the wait loop reads)', () => {
	beforeEach(() => { resetAppendFailuresForTest() })
	it('the worker text maps to a code: each remote step to its own, everything else to local', () => {
		expect(appendFailureCodeOf('remote_commit_failed:pointer')).toBe('pointer')
		expect(appendFailureCodeOf('remote_commit_failed:upload')).toBe('upload')
		expect(appendFailureCodeOf('remote_commit_failed:index_upload')).toBe('index')
		expect(appendFailureCodeOf('remote_commit_failed:no_fragment')).toBe('nofrag')
		expect(appendFailureCodeOf('remote_commit_failed:something_new')).toBe('pointer') // an unknown remote step is still a remote failure
		for (const t of ['library row not written', 'locked', 'worker_timeout', 'history not initialised', '', 'refused']) expect(appendFailureCodeOf(t)).toBe('local')
		expect(isRemoteFailure('pointer')).toBe(true)
		expect(isRemoteFailure('local')).toBe(false)
		expect(isRemoteFailure(undefined)).toBe(false)
	})
	it('appendHistoryAck reports the failure text to onFail, and still never throws', async () => {
		const fails: string[] = []
		const client = { history: { append: async () => { throw new Error('remote_commit_failed:pointer') } } }
		expect(await appendHistoryAck(client, entry, { onFail: (m) => fails.push(m) })).toBe(false)
		expect(fails).toEqual(['remote_commit_failed:pointer'])
		// no options: the client is called with the entry alone (the product call is unchanged)
		const seen2: unknown[][] = []
		expect(await appendHistoryAck({ history: { append: async (...a: unknown[]) => { seen2.push(a) } } }, entry)).toBe(true)
		expect(seen2[0]).toEqual([entry])
		// a throwing hook never decides anything
		expect(await appendHistoryAck(client, entry, { onFail: () => { throw new Error('hook') } })).toBe(false)
	})
	it('the last failure of a sendId is kept, replaced by a newer one, cleared on success, and bounded', () => {
		noteAppendFailure('a', 'pointer')
		expect(appendFailureOf('a')).toBe('pointer')
		noteAppendFailure('a', 'local')
		expect(appendFailureOf('a')).toBe('local')
		clearAppendFailure('a')
		expect(appendFailureOf('a')).toBeUndefined()
		noteAppendFailure(undefined, 'pointer')
		expect(appendFailureOf(undefined)).toBeUndefined()
		for (let i = 0; i < 600; i++) noteAppendFailure(`id-${i}`, 'pointer')
		expect(appendFailureOf('id-0')).toBeUndefined()
		expect(appendFailureOf('id-599')).toBe('pointer')
	})
	it('the failure code is wired end to end: the bridge notes it per sendId, App hands the lookup to the mirror, the mirror hands it to the wait', () => {
		expect(code(src('chatWorkerBridge.ts'))).toMatch(/onFail: \(message\) => noteAppendFailure\(entry\.sendId, appendFailureCodeOf\(message\)\)/)
		expect(code(src('../App.tsx'))).toMatch(/ack: mirrorChatMessageToHistoryAck, failureOf: appendFailureOf, fireAndForget: mirrorChatMessageToHistory,/)
		expect(code(src('inboundMirror.ts'))).toMatch(/failure: input\.failureOf \? \(\) => input\.failureOf\?\.\(sendId\) : undefined/)
		expect(code(src('inboundDurable.ts'))).toMatch(/try \{ why = item\.mirror\.failure\?\.\(\) \} catch/)
	})
	it('the wording exists in both locale files and the chat shows it in the message status row next to the not-saved one', () => {
		const en = JSON.parse(src('../locale/en.json')) as { ui: Record<string, string> }
		const zh = JSON.parse(src('../locale/zh-CN.json')) as { ui: Record<string, string> }
		expect(en.ui['chat.status.remote_pending']).toBe('Saved on this device. Remote commit pending, retrying.')
		expect(zh.ui['chat.status.remote_pending']).toBe('已保存在本设备，远端未提交，正在重试')
		const chat = src('../pages/chat/chat.tsx')
		expect(chat).toMatch(/!isMe && m\.sendId && remoteUnsentInboundIds\.has\(m\.sendId\)[\s\S]{0,200}tu\('chat\.status\.remote_pending'\)/)
		const at = chat.indexOf("tu('chat.status.remote_pending')")
		expect(at - chat.lastIndexOf('<div className={["mt-1 flex items-center gap-2"', at)).toBeLessThan(1400)
	})
})
