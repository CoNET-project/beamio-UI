import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'

const VECTOR_PATH = join(__dirname, 'passcode', 'vectors', 'pgp-bridge-command-vectors.v1.json')
const VECTOR_SHA256 = '6cf803fd8f81039a8d78b23425e529e8e4784e5e9526f84b181d8d0cb8fe5de1'

type VectorCase = {
	id: string
	expect?: { ack?: { result?: Record<string, unknown> } }
}

const raw = readFileSync(VECTOR_PATH, 'utf8')
const doc = JSON.parse(raw) as { cases: VectorCase[] }

const ackResult = (id: string): Record<string, unknown> | undefined => {
	const hit = doc.cases.find((c) => c.id === id)
	if (!hit) throw new Error(`vector case ${id} is missing`)
	return hit.expect?.ack?.result
}

describe('pgp bridge command vectors', () => {
	it('C-02 expects undetermined, not_ready, no offer entry and no UI key', () => {
		expect(ackResult('C-02')).toEqual({
			state: 'undetermined',
			code: 'not_ready',
			offerEntry: false,
			uiKey: null,
			legacy: 'ABSENT',
			chain: 'unregistered',
		})
	})

	it('C-02 carries no failureClass key', () => {
		expect(ackResult('C-02')).not.toHaveProperty('failureClass')
	})

	it('C-03 carries no failureClass key', () => {
		expect(ackResult('C-03')).not.toHaveProperty('failureClass')
	})

	it('file is the canonical 2-space JSON form with no trailing newline', () => {
		expect(JSON.stringify(JSON.parse(raw), null, 2)).toBe(raw)
	})

	it('file bytes match the pinned sha256', () => {
		expect(createHash('sha256').update(raw, 'utf8').digest('hex')).toBe(VECTOR_SHA256)
	})
})
