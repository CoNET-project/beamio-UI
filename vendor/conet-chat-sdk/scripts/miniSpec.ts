/**
 * Minimal describe/it/expect runner for SDK-side codec checks (no jest in the vendor SDK).
 * Only the matchers used by the opus boundary and interop scripts are implemented.
 */
import assert from 'node:assert/strict'

type Fn = () => void | Promise<void>
const queue: { name: string; fn: Fn }[] = []
let befores: Fn[] = []
let prefix: string[] = []

export function describe(name: string, body: () => void): void {
	prefix.push(name)
	body()
	prefix.pop()
}
export function beforeAll(fn: Fn): void { befores.push(fn) }
export const it = Object.assign(
	(name: string, fn: Fn): void => { queue.push({ name: [...prefix, name].join(' > '), fn }) },
	{ skip: (_name: string, _fn: Fn): void => { /* skipped: gate not set */ } },
)

export function expect(actual: unknown) {
	return {
		toBe: (x: unknown) => assert.strictEqual(actual, x),
		toEqual: (x: unknown) => assert.deepStrictEqual(actual, x),
		toBeTruthy: () => assert.ok(actual),
		toBeGreaterThan: (x: number) => assert.ok((actual as number) > x, `${actual} > ${x}`),
		toBeLessThanOrEqual: (x: number) => assert.ok((actual as number) <= x, `${actual} <= ${x}`),
		get not() {
			return {
				toBe: (x: unknown) => assert.notStrictEqual(actual, x),
			}
		},
	}
}

export async function run(): Promise<void> {
	for (const b of befores) await b()
	let failed = 0
	for (const t of queue) {
		try {
			await t.fn()
			console.log(`PASS ${t.name}`)
		} catch (e) {
			failed++
			console.log(`FAIL ${t.name}\n  ${(e as Error).message.split('\n').slice(0, 4).join('\n  ')}`)
		}
	}
	console.log(`${queue.length - failed} passed, ${failed} failed`)
	if (failed) process.exitCode = 1
}
