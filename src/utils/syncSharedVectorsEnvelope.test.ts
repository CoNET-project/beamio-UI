/**
 * @jest-environment node
 *
 * W9：同步共用向量（语音信封 verifyEnvelope 部分）。外层签名只覆盖 text；envelope.from 必须等于外层签名者，
 * 内层 offer 的签名也须通过（Beamio Chat 通话协议 §2）。只含 message、不含 text 的信封不通过。
 * 向量与 SHA256SUMS 见 src/services/passcode/vectors/；本文件先校验摘要，再逐例断言。
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('./cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('./cashTreesNativeNfc', () => ({ dispatchNativeSystemCallAction: jest.fn() }))

import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { verifiedVoiceSignalFromLine } from './voiceCallSession'

const VEC_DIR = `${__dirname}/../services/passcode/vectors`
const vectorBytes = readFileSync(`${VEC_DIR}/sync-shared-v1.json`)
const sumsLines = readFileSync(`${VEC_DIR}/SHA256SUMS`, 'utf8').trimEnd().split('\n')
const V = JSON.parse(vectorBytes.toString('utf8'))

describe('W9 同步共用向量：摘要校验（语音信封）', () => {
	it('SHA256SUMS 与向量文件摘要一致', () => {
		const m = /^([0-9a-f]{64})  sync-shared-v1\.json$/.exec(sumsLines[0] ?? '')
		expect(m).not.toBeNull()
		expect(createHash('sha256').update(vectorBytes).digest('hex')).toBe(m?.[1])
	})
})

describe('W9 同步共用向量：verifyEnvelope（含 text 通过，只含 message 不通过）', () => {
	it.each(V.verifyEnvelope.map((c: { id: string }) => [c.id, c]))('%s', (_id, raw) => {
		const c = raw as { envelope: object; expect: 'accept' | 'reject'; callId?: string }
		const out = verifiedVoiceSignalFromLine(JSON.stringify(c.envelope))
		if (c.expect === 'accept') {
			expect(out?.callId).toBe(c.callId)
		} else {
			expect(out).toBeNull()
		}
	})
})
