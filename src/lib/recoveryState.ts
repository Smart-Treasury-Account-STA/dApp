import { scValToNative, xdr } from '@stellar/stellar-sdk'

/**
 * The recovery manager's guardian setup, read from its instance storage.
 *
 * `GuardianThreshold` and `GuardianCount` are unit `DataKey` variants, which
 * `scValToNative` renders as a one-element array (`['GuardianThreshold']`).
 * `count` includes guardians still inside their ~24 h activation delay: it is
 * incremented when a guardian is added, not when it activates.
 */
export type RecoveryState = {
  /** `null` when no threshold is stored. */
  threshold: number | null
  count: number
}

export function parseRecoveryInstance(
  storage: xdr.ScMapEntry[]
): RecoveryState {
  let threshold: number | null = null
  let count = 0
  for (const item of storage) {
    const key = scValToNative(item.key()) as unknown
    if (!Array.isArray(key) || key.length !== 1) continue
    if (key[0] === 'GuardianThreshold') {
      threshold = Number(scValToNative(item.val()))
    } else if (key[0] === 'GuardianCount') {
      count = Number(scValToNative(item.val()))
    }
  }
  return { threshold, count }
}
