#!/usr/bin/env node
'use strict'
/**
 * Deterministic generator for pgp-bridge-command-vectors.v1.json.
 *
 *   node src/services/passcode/vectors/gen-pgp-bridge-command-vectors.js [--base <input.json>]
 *
 * Reads the base vector document (the --base file, or this directory's output file when --base is
 * omitted), corrects the expected acknowledgement of case C-02, and writes the result into this
 * directory. Only the C-02 expect.ack.result object changes; every other case keeps its bytes.
 * The output uses 2-space JSON indentation and no trailing newline, so running the generator again
 * on its own output reproduces the same bytes.
 */
const fs = require('fs')
const path = require('path')

const OUT_PATH = path.join(__dirname, 'pgp-bridge-command-vectors.v1.json')
const CASE_ID = 'C-02'
const CORRECTED_RESULT = {
	state: 'undetermined',
	code: 'not_ready',
	offerEntry: false,
	uiKey: null,
}

function parseArgs(argv) {
	let base = null
	for (let i = 0; i < argv.length; i += 1) {
		if (argv[i] === '--base') {
			if (!argv[i + 1]) throw new Error('--base needs a file path')
			base = argv[i + 1]
			i += 1
		} else {
			throw new Error(`unknown argument: ${argv[i]}`)
		}
	}
	return base
}

function correctCase(doc) {
	if (!doc || !Array.isArray(doc.cases)) throw new Error('document has no cases array')
	const hits = doc.cases.filter((c) => c && c.id === CASE_ID)
	if (hits.length !== 1) throw new Error(`expected exactly one ${CASE_ID}, found ${hits.length}`)
	const ack = hits[0].expect && hits[0].expect.ack
	if (!ack || !ack.result || typeof ack.result !== 'object') {
		throw new Error(`${CASE_ID} has no expect.ack.result`)
	}
	// Assign onto the existing object so the base key order is kept; legacy and chain are not touched.
	delete ack.result.failureClass
	Object.assign(ack.result, CORRECTED_RESULT)
	return doc
}

function main() {
	const base = parseArgs(process.argv.slice(2))
	const inputPath = base ? path.resolve(base) : OUT_PATH
	const doc = correctCase(JSON.parse(fs.readFileSync(inputPath, 'utf8')))
	fs.writeFileSync(OUT_PATH, JSON.stringify(doc, null, 2), 'utf8')
	process.stdout.write(`wrote ${path.basename(OUT_PATH)} from ${path.basename(inputPath)}; ${CASE_ID} corrected\n`)
}

main()
