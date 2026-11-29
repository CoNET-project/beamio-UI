/**
 * @jest-environment node
 */
import { createOwnMailboxForQuery, OWN_MAILBOX_RETRY_MS, type OwnMailboxRead } from './ownMailboxForQuery'

type Node = { domain: string; key: string }
const NODES: Node[] = [{ domain: 'own1', key: 'OWN' }, { domain: 'own2', key: 'OWN' }, { domain: 'other', key: 'X' }]
const WALLET = '0x' + 'aa'.repeat(20)

function setup(options: { live?: string[]; cached?: string; answer?: OwnMailboxRead | Error } = {}) {
	const state = { live: options.live ?? [], cached: options.cached ?? '', answer: options.answer ?? ('unreachable' as OwnMailboxRead | Error), reads: 0, remembered: [] as string[], clock: 1_000_000 }
	const resolve = createOwnMailboxForQuery<Node>({
		liveDomains: () => state.live,
		cachedArmor: () => state.cached,
		readChain: async () => {
			state.reads += 1
			if (state.answer instanceof Error) throw state.answer
			return state.answer
		},
		remember: (_w, _c, armor) => { state.remembered.push(armor); state.cached = armor },
		domainsFor: (nodes, armor) => nodes.filter((n) => n.key === armor).map((n) => n.domain),
		now: () => state.clock,
	})
	return { state, resolve }
}

describe('this account\'s mailbox for a query', () => {
	it('is known from the cached record before the listen is planned, with every node that serves it, and without a read', async () => {
		const { state, resolve } = setup({ cached: 'OWN' })
		await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: true, domains: ['own1', 'own2'] })
		expect(state.reads).toBe(0)
	})
	it('joins the live listen and the cached record', async () => {
		const { resolve } = setup({ live: ['own9'], cached: 'OWN' })
		await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: true, domains: ['own9', 'own1', 'own2'] })
	})
	it('is read from the chain when nothing is held, and remembered', async () => {
		const { state, resolve } = setup({ answer: { chainId: 'c', armor: 'OWN' } })
		await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: true, domains: ['own1', 'own2'] })
		expect(state.remembered).toEqual(['OWN'])
	})
	it('is known to be empty only when the chain confirms the account has none', async () => {
		const { resolve } = setup({ answer: 'unregistered' })
		await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: true, domains: [] })
	})
	for (const [name, answer] of [['a read that cannot reach the chain', 'unreachable'], ['a read that throws', new Error('x')], ['a mailbox whose route key is not readable', { chainId: 'c', armor: '' }]] as const) {
		it(`is unknown after ${name}, and the next read waits`, async () => {
			const { state, resolve } = setup({ answer: answer as OwnMailboxRead | Error })
			await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: false })
			await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: false })
			expect(state.reads).toBe(1)
			state.clock += OWN_MAILBOX_RETRY_MS
			state.answer = { chainId: 'c', armor: 'OWN' }
			await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: true, domains: ['own1', 'own2'] })
		})
	}
	it('a listen planned while it was unknown counts at once', async () => {
		const { state, resolve } = setup()
		await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: false })
		state.live = ['own1']
		await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: true, domains: ['own1'] })
	})
	it('queries that start together share one read', async () => {
		const { state, resolve } = setup({ answer: 'unregistered' })
		await Promise.all([resolve(WALLET, NODES), resolve(WALLET, NODES), resolve(WALLET, NODES)])
		expect(state.reads).toBe(1)
	})
	it('is unknown without a wallet', async () => {
		const { state, resolve } = setup({ cached: 'OWN' })
		await expect(resolve('', NODES)).resolves.toEqual({ known: false })
		expect(state.reads).toBe(0)
	})
})
