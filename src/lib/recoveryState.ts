import { scValToNative, xdr } from '@stellar/stellar-sdk'

/**
 * The recovery manager's guardian setup, read from its instance storage.
 *
 * `GuardianThreshold`, `GuardianCount` and `PendingGuardianThreshold` are
 * unit `DataKey` variants, which `scValToNative` renders as a one-element
 * array (`['GuardianThreshold']`). `count` includes guardians still inside
 * their ~24 h activation delay, and those whose removal is scheduled but not
 * applied: it moves when a guardian is added or its removal applied.
 */
export type PendingThreshold = {
  newThreshold: number
  /** The ledger `apply_threshold_change` is accepted from. */
  effectiveLedger: number
}

export type RecoveryState = {
  /** `null` when no threshold is stored. */
  threshold: number | null
  count: number
  /** The change `propose_threshold_change` left to apply, if any. */
  pendingThreshold: PendingThreshold | null
}

function readPendingThreshold(value: xdr.ScVal): PendingThreshold {
  const raw = scValToNative(value) as unknown
  if (typeof raw === 'object' && raw !== null) {
    const { new_threshold: next, effective_ledger: ledger } = raw as Record<
      string,
      unknown
    >
    if (typeof next === 'number' && typeof ledger === 'number') {
      return { newThreshold: next, effectiveLedger: ledger }
    }
  }
  // Never dropped: a pending change read as "none" would hide that the
  // threshold is about to move.
  throw new Error('The pending guardian threshold could not be read.')
}

export function parseRecoveryInstance(
  storage: xdr.ScMapEntry[]
): RecoveryState {
  let threshold: number | null = null
  let count = 0
  let pendingThreshold: PendingThreshold | null = null
  for (const item of storage) {
    const key = scValToNative(item.key()) as unknown
    if (!Array.isArray(key) || key.length !== 1) continue
    if (key[0] === 'GuardianThreshold') {
      threshold = Number(scValToNative(item.val()))
    } else if (key[0] === 'GuardianCount') {
      count = Number(scValToNative(item.val()))
    } else if (key[0] === 'PendingGuardianThreshold') {
      pendingThreshold = readPendingThreshold(item.val())
    }
  }
  return { threshold, count, pendingThreshold }
}
