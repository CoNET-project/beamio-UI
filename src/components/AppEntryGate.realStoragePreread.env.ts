/**
 * Test-only environment shim for AppEntryGate.realStoragePreread.test.tsx (imported first, so it runs before beamio.ts loads):
 * jsdom has no TextEncoder/TextDecoder or WebCrypto. Node's implementations are used. Nothing here is product code.
 */
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from 'util'
import { webcrypto } from 'node:crypto'

const g = globalThis as { TextEncoder?: unknown; TextDecoder?: unknown; crypto?: { subtle?: unknown } }
if (!g.TextEncoder) g.TextEncoder = NodeTextEncoder
if (!g.TextDecoder) g.TextDecoder = NodeTextDecoder as unknown
if (!g.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
export {}
