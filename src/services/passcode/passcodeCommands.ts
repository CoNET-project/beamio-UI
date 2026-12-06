/**
 * Command builders after the six shell passcode commands and `wallet.passcode.v1`
 * were removed. `nativeIdentityCheck` stays. Secrets never log here.
 */
import { shellPasscodeReqIdFor } from '../reqIdSpaces'

/**
 * Allowlist for remaining non-passcode bridge helpers that still share this builder.
 * The six passcode commands (passcodeProvision/Unlock/Status/Change/Disable/nativeRepairProvide)
 * and wallet.passcode.v1 are deleted per the passcode protocol: the PWA owns the passcode and no passcode command is sent to the shell.
 */
export const PASSCODE_COMMAND_FIELDS: Readonly<Record<string, readonly string[]>> = {
	nativeIdentityCheck: ['type', 'reqId', 'eoa'],
}

/** Credential field names (historical; no passcode command may carry them). */
export const CREDENTIAL_FIELDS: readonly string[] = ['phrase', 'passcode', 'oldPasscode', 'newPasscode']

const REQUIRED: Readonly<Record<string, readonly string[]>> = {
	nativeIdentityCheck: ['reqId', 'eoa'],
}

const EOA_RE = /^0x[0-9a-f]{40}$/

/**
 * Passcode capability is never declared on the wire. Always false so callers
 * (`reportUiLocked`) stay fail-closed without a new send path.
 */
export function passcodeCapabilityDeclared(_declared: readonly string[]): boolean {
	return false
}

export type BuildRefusal = 'unknown_command' | 'extra_field' | 'missing_field' | 'bad_value'
export type BuildResult = { ok: true; command: Record<string, unknown> } | { ok: false; reason: BuildRefusal }

/**
 * Builds one allowlisted command. Only `nativeIdentityCheck` remains.
 */
export function buildPasscodeCommand(type: string, fields: Record<string, unknown>): BuildResult {
	const allowed = PASSCODE_COMMAND_FIELDS[type]
	if (!allowed) return { ok: false, reason: 'unknown_command' }
	for (const key of Object.keys(fields)) {
		if (key === 'type' || !allowed.includes(key)) return { ok: false, reason: 'extra_field' }
	}
	for (const key of REQUIRED[type]) {
		if (fields[key] === undefined || fields[key] === null || fields[key] === '') return { ok: false, reason: 'missing_field' }
	}
	if (typeof fields.eoa !== 'string' || !EOA_RE.test(fields.eoa)) return { ok: false, reason: 'bad_value' }
	const reqId = fields.reqId
	if (typeof reqId !== 'number' || !Number.isSafeInteger(reqId) || reqId < 0) return { ok: false, reason: 'bad_value' }
	const command: Record<string, unknown> = { type }
	for (const key of allowed) {
		if (key === 'type') continue
		command[key] = fields[key]
	}
	return { ok: true, command }
}

/** The page's counter range for nativeIdentityCheck (reqIdSpaces). */
export function nextPasscodeReqId(counter: number): number {
	return shellPasscodeReqIdFor(counter)
}
