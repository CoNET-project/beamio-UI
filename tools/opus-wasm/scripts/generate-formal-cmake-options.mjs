#!/usr/bin/env node
'use strict'

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'

const SCRIPT_FILE = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(SCRIPT_FILE), '..')
const OUTPUT = path.join(ROOT, 'formal-cmake-options.json')
const OUTPUT_SHA = path.join(ROOT, 'formal-cmake-options.sha256')
const EXPECTED_HASHES = path.join(ROOT, 'expected-hashes.txt')
const AUTHORITY = Object.freeze({
	repository: 'CoNET-project/beamio-chat-sdk',
	commit: '93062c1c0c817b28118714652cad2d17650bae28',
	tree: '1dd9c07cea40cf8307e8a053c035100b72d8a265',
	generator: 'spec/voice-v4/generate.mjs',
	generatorSha256: 'c438d566e212d40a91d4d5019b71638abf3d26281332e3b17fe128651e216f7a',
	module: 'spec/voice-v4/media-codec-vectors.mjs',
	moduleSha256: '2f9515774d207b7ad973262c5df2caea9f1e4fe4a8fac8dde6f78f68f003d18e',
	vector: 'spec/voice-v4/vectors/media/opus-params.json',
	vectorSha256: '8b6cb24e6bfa74f8eb3d9912e94929b2efac1fdd2dcb9b6017b9aba053df6d4a',
})

function sha256(bytes) {
	return crypto.createHash('sha256').update(bytes).digest('hex')
}

function fail(message) {
	process.stderr.write(`generate-formal-cmake-options: FAIL: ${message}\n`)
	process.exit(1)
}

function readPinnedFile(root, relativePath, expectedSha) {
	const file = path.join(root, relativePath)
	let bytes
	try { bytes = fs.readFileSync(file) } catch (error) { fail(`cannot read ${relativePath}: ${error.message}`) }
	const actualSha = sha256(bytes)
	if (actualSha !== expectedSha) fail(`${relativePath} sha256 mismatch: ${actualSha}`)
	return bytes
}

async function main() {
	const authorityRoot = process.argv[2]
	if (!authorityRoot || process.argv.length !== 3) {
		fail('usage: node tools/opus-wasm/scripts/generate-formal-cmake-options.mjs <pinned-voice-v4-source-root>')
	}
	const root = path.resolve(authorityRoot)
	readPinnedFile(root, AUTHORITY.generator, AUTHORITY.generatorSha256)
	const moduleBytes = readPinnedFile(root, AUTHORITY.module, AUTHORITY.moduleSha256)
	const vectorBytes = readPinnedFile(root, AUTHORITY.vector, AUTHORITY.vectorSha256)
	const sumsPath = path.join(root, 'spec/voice-v4/SHA256SUMS')
	let sums
	try { sums = fs.readFileSync(sumsPath, 'utf8') } catch (error) { fail(`cannot read spec/voice-v4/SHA256SUMS: ${error.message}`) }
	const sumLine = `${AUTHORITY.vectorSha256}  vectors/media/opus-params.json`
	if (!sums.split(/\r?\n/).includes(sumLine)) fail('authority SHA256SUMS does not pin opus-params.json')

	const moduleUrl = pathToFileURL(path.join(root, AUTHORITY.module)).href
	const codecModule = await import(moduleUrl)
	if (typeof codecModule.makeMediaCodecVectors !== 'function') fail('pinned media-codec-vectors module has no makeMediaCodecVectors export')
	const generated = codecModule.makeMediaCodecVectors()['media/opus-params.json']
	if (!generated) fail('pinned media-codec-vectors module did not generate opus-params.json')
	const generatedBytes = Buffer.from(JSON.stringify(generated, null, 2) + '\n')
	if (!generatedBytes.equals(vectorBytes)) fail('official media-codec-vectors output differs from pinned opus-params.json')

	let params
	try { params = JSON.parse(vectorBytes.toString('utf8')) } catch (error) { fail(`authority vector JSON invalid: ${error.message}`) }
	const options = params?.buildArithmetic?.cmakeOptions
	if (!options || typeof options !== 'object' || Array.isArray(options)) fail('buildArithmetic.cmakeOptions missing or invalid')
	const keys = Object.keys(options)
	if (keys.length !== 19 || new Set(keys).size !== 19) fail(`expected exactly 19 distinct CMake keys, got ${keys.length}`)
	for (const key of keys) {
		if (!/^OPUS_[A-Z0-9_]+$|^CMAKE_BUILD_TYPE$/.test(key)) fail(`unapproved CMake key: ${key}`)
		if (typeof options[key] !== 'string' || !/^(ON|OFF|Release)$/.test(options[key])) fail(`unapproved CMake value for ${key}`)
	}
	if (options.OPUS_FIXED_POINT !== 'ON' || options.OPUS_FAST_MATH !== 'OFF' || options.CMAKE_BUILD_TYPE !== 'Release') {
		fail('fixed-point, no-fast-math, or Release invariant mismatch')
	}

	const manifest = {
		schema: 'beamio-opus-formal-cmake/v1',
		authority: {
			...AUTHORITY,
			generatorSha256: sha256(readPinnedFile(root, AUTHORITY.generator, AUTHORITY.generatorSha256)),
			moduleSha256: sha256(moduleBytes),
			vectorSha256: sha256(vectorBytes),
		},
		cmakeOptions: Object.fromEntries(Object.entries(options).sort(([a], [b]) => a.localeCompare(b))),
	}
	const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
	const selfSha = sha256(fs.readFileSync(SCRIPT_FILE))
	const expectedHashes = [
		'# Expected SHA-256 digests for the libopus 1.6.1 WASM build.',
		'# Format: <sha256>  <label>',
		'',
		'6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1  opus-1.6.1.tar.gz',
		'01e1167d54a096d123cf6dfbbeb19587278845c6481d2d66d545669846079551  COPYING',
		'b2e4da9292fa5007237b1f71f41bc0e2205885603d9a8a3670765c392a3c2dc1  opus_wasm.wasm',
		'ff55473f57c9d8bf6b5e267616b5c2116dbda7327ef2329a223dc439824ea6aa  opus_wasm.mjs',
		'635d03d296445ff51ce44e65f5100359ef7e33a277e9d28ad9d7b81e63c44788  opus_wasm.js',
		'',
	].join('\n')
	fs.writeFileSync(OUTPUT, manifestBytes)
	fs.writeFileSync(OUTPUT_SHA, `${sha256(manifestBytes)}  formal-cmake-options.json\n`)
	fs.writeFileSync(EXPECTED_HASHES, expectedHashes)
	process.stdout.write(`generated ${path.relative(ROOT, OUTPUT)} keys=${keys.length} source=${AUTHORITY.commit} tree=${AUTHORITY.tree}\n`)
	process.stdout.write(`generatorSha256=${selfSha}\nmanifestSha256=${sha256(manifestBytes)}\n`)
}

main().catch((error) => fail(error?.stack || String(error)))
