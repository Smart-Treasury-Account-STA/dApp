import { Address } from '@stellar/stellar-sdk'

import type { ContextRule } from '@/types'

function assertAddress(label: string, value: string) {
  try {
    new Address(value)
  } catch {
    throw new Error(
      `${label} must be a valid Stellar account or contract address.`
    )
  }
}

export function validateAssetRuleDraft({
  asset,
  enabled,
  maxSingleTransfer,
}: {
  asset: string
  enabled: boolean
  maxSingleTransfer: string
}) {
  assertAddress('Asset contract', asset)
  // Base units, as the cap field writes them; empty while its text does not
  // parse. Checked before BigInt, which reads '' as 0n.
  if (maxSingleTransfer.trim() === '') {
    throw new Error(
      'Single-transfer cap is missing or invalid. Check the cap field.'
    )
  }
  let parsed: bigint
  try {
    parsed = BigInt(maxSingleTransfer)
  } catch {
    throw new Error('Single-transfer cap must be an integer.')
  }
  // Mirrors policy_engine::set_asset_rule, which returns InvalidAmount (#2002)
  // for an enabled rule whose cap is not positive.
  if (enabled && parsed <= 0n) {
    throw new Error(
      'An enabled asset rule needs a positive single-transfer cap.'
    )
  }
  if (parsed < 0n) {
    throw new Error('Single-transfer cap cannot be negative.')
  }
}

/**
 * Returns a blocking reason, or null when removal is safe.
 *
 * Removing the last signer of a rule leaves nobody able to satisfy the
 * SmartAccount's `__check_auth`, which would make the treasury permanently
 * unusable. Whether OpenZeppelin's `stellar-accounts` guards this on-chain is
 * unverified, so the client blocks it unconditionally.
 *
 * `signerId` is a position in `rule.signers`, which holds every decoded
 * signer, External ones included. A signer the console could not decode is
 * missing from that list, which only makes this guard stricter.
 */
export function signerRemovalBlock(
  rule: ContextRule,
  signerId: number
): string | null {
  if (rule.signers.length <= 1) {
    return 'This is the only signer on the rule. Removing it would leave the treasury with no way to authorize anything, permanently.'
  }
  const signer = rule.signers[signerId]
  if (signerId < 0 || signer === undefined) {
    return 'That signer is not part of this rule.'
  }
  // Removal resolves the signer id from a Delegated address (`get_signer_id`
  // via `signerDelegatedScVal`); an External signer has no such address.
  if (signer.kind === 'external') {
    return 'External signers (such as passkeys) cannot be revoked from this console.'
  }
  return null
}
