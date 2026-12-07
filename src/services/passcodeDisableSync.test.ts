import { disablePasscodeThenSync, type DisablePasscodeSteps } from './passcodeDisableSync'

const PHRASE = 'fog spot notable regret pizza coffee harvest ensure fog spot notable reflect'

function steps(over: Partial<DisablePasscodeSteps> = {}) {
	const order: string[] = []
	// D142 B2 (A-07): the arguments the background sync receives; it must be the phrase alone (no account).
	const syncedArgs: unknown[][] = []
	const s: DisablePasscodeSteps = {
		verifyPasscode: async () => {
			order.push('verify')
			return PHRASE
		},
		writePlainAndReadBack: async () => {
			order.push('write')
			return true
		},
		replaceCipher: async () => {
			order.push('replace')
			return true
		},
		clearCooldown: async () => {
			order.push('clear')
		},
		syncPlain: (...args: unknown[]) => {
			order.push('sync')
				syncedArgs.push(args)
		},
		...over,
	}
	return { s, order, syncedArgs }
}

describe('closing the passcode: the order is verify, write and read back, replace, clear, then one background sync', () => {
	it('the full path runs the steps in order and syncs the plain phrase exactly once, after the clear', async () => {
		const { s, order, syncedArgs } = steps()
		expect(await disablePasscodeThenSync('482913', s)).toBe('disabled')
		expect(order).toEqual(['verify', 'write', 'replace', 'clear', 'sync'])
			expect(syncedArgs).toEqual([[PHRASE]])
	})

	it('a wrong passcode writes nothing and syncs nothing', async () => {
		const { s, order } = steps({ verifyPasscode: async () => null })
		expect(await disablePasscodeThenSync('111111', s)).toBe('wrong_passcode')
		expect(order).toEqual([])
	})

	it('a write whose read-back does not match: no replace, no clear, no sync', async () => {
		const { s, order } = steps({ writePlainAndReadBack: async () => false })
		expect(await disablePasscodeThenSync('482913', s)).toBe('write_failed')
		expect(order).toEqual(['verify'])
	})

	it('a failed replace: no clear and no sync', async () => {
		const { s, order } = steps({ replaceCipher: async () => false })
		expect(await disablePasscodeThenSync('482913', s)).toBe('replace_failed')
		expect(order).toEqual(['verify', 'write'])
	})
})
