import { STELLAR_CONFIG } from '@/config'
import { readIntent } from '@/lib/payments/chain'
import type { OnChainIntent } from '@/lib/payments/chain'
import { getOrderByIntent, recordChainOrder } from '@/lib/payments/store'
import type { OrderInput } from '@/lib/payments/store'
import { toContractSet } from '@/lib/treasuryRegistry/types'
import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'

function whole(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value
  if (typeof value === 'bigint') return Number(value)
  return null
}

/**
 * The order a scheduled intent read back with `get_intent` describes: how
 * the relayer and the indexer record a schedule made before this slice or
 * outside the app. Null when the read lacks a field an order needs.
 */
export function orderFromIntent(
  smartAccountId: string,
  intentId: string,
  intent: OnChainIntent
): (OrderInput & { intentId: string }) | null {
  const maxExecutions = whole(intent.max_executions)
  if (
    typeof intent.asset !== 'string' ||
    typeof intent.destination !== 'string' ||
    typeof intent.amount !== 'bigint' ||
    maxExecutions === null
  ) {
    return null
  }
  return {
    smartAccountId,
    kind: maxExecutions === 1 ? 'deferred' : 'recurring',
    asset: intent.asset,
    recipients: [
      { address: intent.destination, amount: intent.amount.toString() },
    ],
    amount: intent.amount,
    intentId,
    startLedger: whole(intent.start_ledger),
    endLedger: whole(intent.end_ledger),
    intervalLedgers: whole(intent.interval_ledgers),
    maxExecutions,
  }
}

/** How many children the chain has paid, from a `get_intent` read. */
export function executionCountOf(intent: OnChainIntent) {
  return whole(intent.execution_count) ?? 0
}

/**
 * The confirmed order of a schedule, recorded from `get_intent` when the
 * records have none yet. Null when the registry has no such intent.
 */
export async function recordedSchedule(
  treasury: TreasuryRecord,
  intentId: string
) {
  const existing = await getOrderByIntent(treasury.smartAccountId, intentId)
  if (existing) return existing
  const read = await readIntent(
    toContractSet(treasury, STELLAR_CONFIG.contracts.defaultAsset),
    treasury.ownerAddress,
    intentId
  )
  if (!read.found) return null
  const order = orderFromIntent(treasury.smartAccountId, intentId, read.intent)
  return order ? recordChainOrder(order) : null
}
