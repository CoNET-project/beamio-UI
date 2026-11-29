/**
 * @jest-environment node
 */
import { createOwnMailboxForQuery, OWN_MAILBOX_RETRY_MS, type OwnMailboxRead } from './ownMailboxForQuery'

type Node = { domain: string; key: string }
const NODES: Node[] = [{ domain: 'own1', key: 'OWN' }, { domain: 'own2', key: 'OWN' }, { domain: 'own9', key: 'Y' }, { domain: 'other', key: 'X' }]
const WALLET = '0x' + 'aa'.repeat(20)

function setup(options: { live?: string[]; cached?: string; cachedId?: string; answer?: OwnMailboxRead | Error } = {}) {
	const state = { cachedId: options.cachedId ?? 'c', live: options.live ?? [], cached: options.cached ?? '', answer: options.answer ?? ('unreachable' as OwnMailboxRead | Error), reads: 0, remembered: [] as string[], clock: 1_000_000 }
	const resolve = createOwnMailboxForQuery<Node>({
		liveDomains: () => state.live,
		cachedRecord: () => (state.cached ? { chainId: state.cachedId, armor: state.cached } : null),
		readChain: async () => {
			state.reads += 1
			if (state.answer instanceof Error) throw state.answer
			return state.answer
		},
		remember: (_w, chainId, armor) => { state.remembered.push(armor); state.cached = armor; state.cachedId = chainId },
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
	for (const [name, answer] of [['a read that cannot reach the chain', 'unreachable'], ['a read that throws', new Error('x')], ['a mailbox with no readable route key whose ID names no node', { chainId: 'c', armor: '' }], ['a mailbox whose route key and ID name no node', { chainId: 'c', armor: 'ELSEWHERE' }]] as const) {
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
	it('asks for the live listen of the wallet in question, before and after a read', async () => {
		const asked: string[] = []
		const resolve = createOwnMailboxForQuery<Node>({
			liveDomains: (wallet) => { asked.push(wallet); return [] }, cachedRecord: () => null, remember: () => {}, domainsFor: () => [],
			readChain: async () => (asked.length > 3 ? 'unregistered' : { chainId: 'c', armor: '' }),
		})
		await resolve(WALLET, NODES)
		expect(asked.length).toBeGreaterThanOrEqual(2)
		expect(asked.every((w) => w === WALLET)).toBe(true)
	})
	it('is unknown without a wallet', async () => {
		const { state, resolve } = setup({ cached: 'OWN' })
		await expect(resolve('', NODES)).resolves.toEqual({ known: false })
		expect(state.reads).toBe(0)
	})
})

describe('which nodes are the mailbox\'s', () => {
	const ID = 'ABCDEF0123456789'
	const list = (key: string): Node[] => [{ domain: `${ID.toLowerCase()}.conet.network`, key }, { domain: 'keyed', key: 'OWN' }, { domain: 'other', key: 'X' }]
	for (const source of ['cached', 'read from the chain'] as const) {
		const make = (armor: string) => (source === 'cached' ? setup({ cached: armor, cachedId: ID }) : setup({ answer: { chainId: ID, armor } }))
		it(`${source}: the node named by the route key ID and the nodes serving the key are joined`, async () => {
			await expect(make('OWN').resolve(WALLET, list('X'))).resolves.toEqual({ known: true, domains: [`${ID.toLowerCase()}.conet.network`, 'keyed'] })
		})
		for (const [what, key] of [['another key', 'STALE'], ['no key', '']] as const) {
			it(`${source}: the node named by the ID is found when the list gives it ${what}`, async () => {
				await expect(make('GONE').resolve(WALLET, list(key))).resolves.toEqual({ known: true, domains: [`${ID.toLowerCase()}.conet.network`] })
			})
		}
		it(`${source}: unknown when neither the key nor the ID names a node of the list`, async () => {
			await expect(make('GONE').resolve(WALLET, [{ domain: 'other', key: 'X' }])).resolves.toEqual({ known: false })
		})
	}
	it('a live domain that names no node of the list does not make the mailbox known', async () => {
		const { resolve } = setup({ live: ['missing'] })
		await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: false })
	})
	it('an empty route key ID matches no domain', async () => {
		const { resolve } = setup({ answer: { chainId: '', armor: '' } })
		await expect(resolve(WALLET, [{ domain: '', key: 'X' }, { domain: '.x', key: 'X' }])).resolves.toEqual({ known: false })
	})
	it('a listen planned while the read was on its way is joined with what the read names', async () => {
		const state = { live: [] as string[] }
		const resolve = createOwnMailboxForQuery<Node>({
			liveDomains: () => state.live, cachedRecord: () => null, remember: () => {},
			domainsFor: (nodes, armor) => nodes.filter((n) => n.key === armor).map((n) => n.domain),
			readChain: async () => { state.live = ['own9']; return { chainId: '', armor: 'OWN' } },
		})
		await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: true, domains: ['own9', 'own1', 'own2'] })
	})
	it('a listen planned while the read was on its way counts', async () => {
		const state = { live: [] as string[] }
		const resolve = createOwnMailboxForQuery<Node>({
			liveDomains: () => state.live, cachedRecord: () => null, remember: () => {}, domainsFor: () => [],
			readChain: async () => { state.live = ['own9']; return 'unreachable' },
		})
		await expect(resolve(WALLET, NODES)).resolves.toEqual({ known: true, domains: ['own9'] })
	})
})
