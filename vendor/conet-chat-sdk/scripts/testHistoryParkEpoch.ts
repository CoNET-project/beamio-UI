/**
 * R4-03: a wake that happens between the start of a history command and its park must not be lost.
 * The command is driven with the same shape as runHistoryCommand in src/worker/entry.ts (epoch read first, await, park), against the
 * real createHistoryPark. entry.ts itself is pinned statically: it needs a live GossipCore/HistoryStore to be started, which this
 * test does not build (stated limit, see the receipt).
 *
 * Run: npx tsx scripts/testHistoryParkEpoch.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHistoryPark } from '../src/worker/history-park.js'

let passed = 0
const check = async (name: string, fn: () => Promise<void> | void): Promise<void> => {
	await fn()
	passed += 1
	console.log(`ok  ${name}`)
}

async function main(): Promise<void> {
	await check('wake between start and park: command runs again, is answered once', async () => {
		const park = createHistoryPark()
		const owner = {}
		const answers: string[] = []
		let runs = 0
		let release!: () => void
		const gate = new Promise<void>((r) => (release = r))
		const start = async (): Promise<void> => {
			const epoch = park.epoch
			runs += 1
			const attempt = runs
			await gate // the execution is in flight
			if (attempt === 1) {
				park.park({ op: 'read', wait: 'locked', owner, epoch, run: start, answer: (c) => answers.push(c) })
				return
			}
			answers.push('ok')
		}
		const p = start()
		park.resume(owner) // the unlock arrives while the first execution is still running
		release()
		await p
		await new Promise((r) => setTimeout(r, 5))
		assert.equal(runs, 2)
		assert.deepEqual(answers, ['ok'])
		assert.equal(park.size, 0)
	})

	await check('no wake in between: command parks and the later resume runs it once', async () => {
		const park = createHistoryPark()
		const owner = {}
		let runs = 0
		const start = async (): Promise<void> => {
			const epoch = park.epoch
			runs += 1
			if (runs === 1) park.park({ op: 'read', wait: 'locked', owner, epoch, run: start, answer: () => {} })
		}
		await start()
		assert.equal(park.size, 1)
		park.resume(owner)
		await new Promise((r) => setTimeout(r, 5))
		assert.equal(runs, 2)
		assert.equal(park.size, 0)
	})

	await check('entry.ts reads the epoch before the first await and hands it to park', () => {
		const src = readFileSync(resolve(fileURLToPath(new URL('.', import.meta.url)), '../src/worker/entry.ts'), 'utf8')
		const body = src.slice(src.indexOf('async function runHistoryCommand'))
		const iEpoch = body.indexOf('const epoch = historyPark.epoch')
		const iAwait = body.indexOf('await executeHistoryCommand')
		assert.ok(iEpoch > 0 && iAwait > iEpoch, 'epoch read after the await')
		assert.match(body, /historyPark\.park\(\{[^}]*\bowner, epoch, run:/)
	})

	console.log(`${passed} passed`)
}
main().catch((e) => {
	console.error(e)
	process.exit(1)
})
