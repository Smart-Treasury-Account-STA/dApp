import type { AssetUnit } from '@/lib/amount'
import {
  type WriteOperation,
  addGuardianOperation,
  setAssetRuleOperation,
  setOperationAllowedOperation,
} from '@/lib/treasuryWrites'
import { type WriteWarning, collectWriteWarnings } from '@/lib/writeWarnings'

import { PAYMENT_OPERATIONS } from './approvals'
import type { CreateTreasuryForm } from './form'

/**
 * The writes the runner signs once the treasury exists, in its order: one
 * per guardian and, with at least one limit, one per payment operation to
 * enable and one per limit. Review is their confirm step, so they are built
 * here the way the runner builds them, only without the contracts, which do
 * not exist yet.
 *
 * Null while the unit of a limit is unknown: a cap is not confirmed on an
 * unknown scale, so Review cannot go on to Create.
 */
export function reviewWrites(
  form: CreateTreasuryForm,
  units: Readonly<Record<string, AssetUnit | undefined>>
): WriteOperation[] | null {
  const limits: WriteOperation[] = []
  for (const limit of form.limits) {
    const unit = units[limit.asset]
    if (!unit) return null
    limits.push(
      setAssetRuleOperation({
        asset: limit.asset,
        enabled: true,
        maxSingleTransfer: limit.maxSingleTransfer,
        unit,
      })
    )
  }
  return [
    ...form.guardians.map((guardian) =>
      addGuardianOperation({ guardian: guardian.address })
    ),
    ...(limits.length > 0
      ? PAYMENT_OPERATIONS.map((operation) =>
          setOperationAllowedOperation({ allowed: true, operation })
        )
      : []),
    ...limits,
  ]
}

/**
 * What the writes will break, each warning once. The treasury is new: no
 * policy version is pinned yet, and its owner is the wallet that creates it.
 */
export function reviewWarnings(
  writes: readonly WriteOperation[],
  connectedAddress: string,
  ownerAddress: string
): WriteWarning[] {
  const seen = new Set<string>()
  const all: WriteWarning[] = []
  for (const write of writes) {
    for (const warning of collectWriteWarnings(write, {
      currentVersion: 0,
      pinnedVersions: [],
      connectedAddress,
      ownerAddress,
    })) {
      if (seen.has(warning.message)) continue
      seen.add(warning.message)
      all.push(warning)
    }
  }
  return all
}
