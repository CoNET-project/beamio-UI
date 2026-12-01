import fs from 'fs'
import os from 'os'
import path from 'path'
import vm from 'vm'

const webpack = require('webpack') as (config: Record<string, unknown>, callback: (error: Error | null, stats?: { hasErrors(): boolean; toJson(): { errors?: Array<{ message?: string }> } }) => void) => void

describe('webpack lazy startup semantics', () => {
	it('keeps module factories inert until the explicit synchronous require call', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beamio-qa-lazy-entry-'))
		const oldSetImmediate = Reflect.get(globalThis, 'setImmediate')
		const timers = require('timers') as { setImmediate: (...args: unknown[]) => unknown }
		Reflect.set(globalThis, 'setImmediate', timers.setImmediate)
		const source = path.join(dir, 'src')
		const output = path.join(dir, 'dist')
		fs.mkdirSync(source)
		fs.writeFileSync(path.join(source, 'entry.js'), "globalThis.trace=['entry']; const { start } = require('./thin'); globalThis.start = start;")
		fs.writeFileSync(path.join(source, 'thin.js'), "exports.start = function(){ require('./legacy'); };")
		fs.writeFileSync(path.join(source, 'legacy.js'), "globalThis.trace.push('legacy-evaluated');")
		try {
			const stats = await new Promise<{ hasErrors(): boolean; toJson(): { errors?: Array<{ message?: string }> } }>((resolve, reject) => {
				webpack({
					mode: 'production',
					entry: path.join(source, 'entry.js'),
					output: { path: output, filename: 'bundle.js' },
					optimization: { minimize: false, splitChunks: false, runtimeChunk: false },
				}, (error, result) => error ? reject(error) : result ? resolve(result) : reject(new Error('webpack returned no stats')))
			})
			expect(stats.hasErrors()).toBe(false)
			const bundle = fs.readFileSync(path.join(output, 'bundle.js'), 'utf8')
			const sandbox: Record<string, unknown> = {}
			vm.runInNewContext(bundle, sandbox)
			expect(sandbox.trace).toEqual(['entry'])
			;(sandbox.start as () => void)()
			expect(sandbox.trace).toEqual(['entry', 'legacy-evaluated'])
		} finally {
			if (oldSetImmediate === undefined) Reflect.deleteProperty(globalThis, 'setImmediate')
			else Reflect.set(globalThis, 'setImmediate', oldSetImmediate)
			fs.rmSync(dir, { recursive: true, force: true })
		}
	}, 20000)
})
