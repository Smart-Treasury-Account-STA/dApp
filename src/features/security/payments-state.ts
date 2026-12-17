import type { Read } from '@/features/security/security-state'
import type { PolicyOperation } from '@/lib/operationRule'

export type PaymentsState =
  | { kind: 'loading' }
  /** A read failed: an RPC error must never pass for "not enabled". */
  | { kind: 'unreadable' }
  | { kind: 'enabled' }
  /** `missing` keeps the order `transfer`, `split`. */
  | { kind: 'disabled'; missing: PolicyOperation[] }

/**
 * Whether payments can leave the treasury: both the `transfer` and `split`
 * operations must be allowed in the policy engine. A failed read is its own
 * state, and wins over a pending one.
 */
export function paymentsState(
  transfer: Read<boolean>,
  split: Read<boolean>
): PaymentsState {
  if (transfer.status === 'error' || split.status === 'error') {
    return { kind: 'unreadable' }
  }
  if (transfer.data === undefined || split.data === undefined) {
    return { kind: 'loading' }
  }
  const missing: PolicyOperation[] = []
  if (!transfer.data) missing.push('transfer')
  if (!split.data) missing.push('split')
  return missing.length === 0
    ? { kind: 'enabled' }
    : { kind: 'disabled', missing }
}

/**
 * What the "Enable payments" button stages next: the first missing operation,
 * with receipt titles that say what remains, so "Payments enabled" is only
 * ever shown once nothing is missing.
 */
export function enablePaymentsLabels(missing: PolicyOperation[]): {
  operation: PolicyOperation
  labels: { confirmedTitle: string; submittedTitle: string }
} | null {
  const [operation] = missing
  if (!operation) return null
  if (missing.length === 1) {
    return {
      operation,
      labels: {
        confirmedTitle: 'Payments enabled',
        submittedTitle: 'Enabling payments submitted',
      },
    }
  }
  const noun = operation === 'transfer' ? 'Transfers' : 'Splits'
  return {
    operation,
    labels: {
      confirmedTitle: `${noun} enabled. One more approval enables payments.`,
      submittedTitle: `${noun} enabling submitted`,
    },
  }
}

/**
 * Whether the "Enable payments" button may stage. Besides a stage or write in
 * progress, it waits for the operation reads to settle: the write's
 * invalidation is not awaited, so right after a receipt the stale `missing`
 * would re-stage the operation that just landed.
 */
export function canStageEnable({
  staging,
  submitting,
  fetching,
}: {
  staging: boolean
  submitting: boolean
  fetching: boolean
}): boolean {
  return !staging && !submitting && !fetching
}
