/**
 * a shell refusal of postPgpCiphertext ends the wait at once (ok:false); it is not left to the 15 s timer.
 * A refusal that carries the request's requestId ends only that request. A refusal without requestId (an old shell) ends the one request in flight.
 */
import { postNativePgpCiphertext } from './cashTreesNativeNfc'

const ARMOR = '-----BEGIN PGP MESSAGE-----\nSYNTHETIC\n-----END PGP MESSAGE-----'

function fire(detail: Record<string, unknown>, platform: 'cashtreesios' | 'cashtreesandroid' = 'cashtreesios') {
	window.dispatchEvent(new CustomEvent(platform, { detail }))
}

function postedRequestId(post: jest.Mock, call: number): string {
	const payload = post.mock.calls[call][0] as { requestId: string }
	return payload.requestId
}

describe('postNativePgpCiphertext refusal handling', () => {
	let post: jest.Mock
	beforeEach(() => {
		jest.useFakeTimers()
		post = jest.fn()
		;(window as unknown as { webkit?: unknown }).webkit = { messageHandlers: { CashTreesIOS: { postMessage: post } } }
	})
	afterEach(() => {
		jest.useRealTimers()
		delete (window as unknown as { webkit?: unknown }).webkit
	})

	it('a refusal carrying the matching requestId ends the wait at once, not at 15 s', async () => {
		const p = postNativePgpCiphertext(ARMOR, [])
		const requestId = postedRequestId(post, 0)
		fire({ action: 'postPgpCiphertext', requestId, ok: false, status: 0, error: 'bad_args' })
		await expect(p).resolves.toMatchObject({ ok: false, error: 'bad_args' })
	})

	it('a refusal without requestId (old shell) ends the single request in flight at once', async () => {
		const p = postNativePgpCiphertext(ARMOR, [])
		fire({ action: 'postPgpCiphertext', ok: false, status: 0, error: 'not_ready' })
		await expect(p).resolves.toMatchObject({ ok: false, error: 'not_ready' })
	})

	it('a refusal with a different requestId does not end this request', async () => {
		const p = postNativePgpCiphertext(ARMOR, [])
		fire({ action: 'postPgpCiphertext', requestId: 'pgp_other_request', ok: false, error: 'bad_args' })
		let settled = false
		void p.then(() => { settled = true })
		await Promise.resolve()
		expect(settled).toBe(false)
		jest.advanceTimersByTime(15_000)
		await expect(p).resolves.toMatchObject({ ok: false, error: 'timeout' })
	})

	it('a refusal without requestId is not guessed onto one of two requests in flight', async () => {
		const a = postNativePgpCiphertext(ARMOR, [])
		const b = postNativePgpCiphertext(ARMOR, [])
		fire({ action: 'postPgpCiphertext', ok: false, error: 'bad_args' })
		let settled = false
		void a.then(() => { settled = true })
		await Promise.resolve()
		expect(settled).toBe(false)
		jest.advanceTimersByTime(15_000)
		await expect(a).resolves.toMatchObject({ error: 'timeout' })
		await expect(b).resolves.toMatchObject({ error: 'timeout' })
	})
})
