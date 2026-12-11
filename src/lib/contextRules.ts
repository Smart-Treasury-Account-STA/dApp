import { StrKey } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'

import type { ContextRule, DecodedSigner } from '@/types'

/** `get_context_rule`'s return value after `scValToNative`: OZ
 * `stellar-accounts`' `ContextRule` struct, keyed by its field names. */
type ContractRuleRecord = {
  name?: unknown
  context_type?: unknown
  contextType?: unknown
  signers?: unknown
  signer_ids?: unknown
  policies?: unknown
  policy_ids?: unknown
  valid_until?: unknown
}

function getRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function countCollection(value: unknown, fallback: number) {
  if (Array.isArray(value)) return value.length
  if (value instanceof Map) return value.size
  return fallback
}

function isAccountOrContract(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))
  )
}

function decodeSigner(entry: unknown): DecodedSigner | null {
  if (!Array.isArray(entry)) return null
  const [tag, first, second] = entry as unknown[]
  if (tag === 'Delegated' && entry.length === 2 && isAccountOrContract(first)) {
    return { kind: 'delegated', address: first }
  }
  if (
    tag === 'External' &&
    entry.length === 3 &&
    typeof first === 'string' &&
    StrKey.isValidContract(first) &&
    second instanceof Uint8Array
  ) {
    return {
      kind: 'external',
      verifier: first,
      keyHex: Buffer.from(second).toString('hex'),
    }
  }
  return null
}

/**
 * A context rule's `signers`, decoded by enum tag.
 *
 * OZ `stellar-accounts`' `Signer` is `Delegated(Address)` (an account or a
 * contract that authorizes through `require_auth`) or `External(verifier,
 * key)` (a key checked by a verifier contract, e.g. a passkey). After
 * `scValToNative` each one is a `[tag, ...fields]` array. This replaces a
 * regex over the whole serialized rule, which missed `Delegated(C...)` and
 * every `External` signer, and counted any G-address typed into the rule's
 * name.
 *
 * An entry that matches neither shape is skipped, never guessed at. That can
 * only make the list shorter than the contract's, so a guard counting it
 * errs toward refusing.
 */
export function decodeSigners(raw: unknown): DecodedSigner[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    const signer = decodeSigner(entry)
    return signer ? [signer] : []
  })
}

/** One `get_context_rule` result as the console's `ContextRule`. */
export function decodeContextRule(id: number, value: unknown): ContextRule {
  const raw = getRecord(value) as ContractRuleRecord
  const signers = decodeSigners(raw.signers)

  return {
    id,
    name: String(raw.name ?? `Context rule ${id}`),
    contextType: String(raw.context_type ?? raw.contextType ?? 'Default'),
    signerCount: countCollection(raw.signers ?? raw.signer_ids, 1),
    policyCount: countCollection(raw.policies ?? raw.policy_ids, 0),
    signers,
    signerAddresses: signers.flatMap((signer) =>
      signer.kind === 'delegated' ? [signer.address] : []
    ),
    validUntil:
      typeof raw.valid_until === 'number' ? raw.valid_until : undefined,
    raw,
  }
}
