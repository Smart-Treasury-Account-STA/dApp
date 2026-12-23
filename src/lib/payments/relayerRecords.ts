import {
  END_GRACE_SECONDS,
  FASTEST_CLOSE_SECONDS,
  plannedInstant,
} from '@/lib/calendarSchedule'
import { recordedSchedule } from '@/lib/payments/onChainOrder'
import {
  getOrderByIntent,
  markOrderCancelled,
  upsertActivity,
} from '@/lib/payments/store'
import type { RelayerJobRecord } from '@/lib/relayer/types'
import { getTreasury } from '@/lib/treasuryRegistry/store'

/**
 * What the relayer tells the payment records, after each job update.
 *
 * Every function here is an observer of the relayer and never changes a
 * job's outcome: each catches and logs its own failures -- a database
 * without migration 0003 yet, an RPC read that failed -- and the relayer
 * goes on exactly as before. Calls are made after the job update, never
 * inside an update callback, which may run more than once.
 */

export type RelayerOutcome =
  | {
      type: 'child_paid'
      job: RelayerJobRecord
      txHash: string | null
      ledger?: number
      closedAt?: Date
    }
  | {
      type: 'child_failed'
      job: RelayerJobRecord
      txHash: string | null
      detail: string
    }
  | { type: 'window_closed'; job: RelayerJobRecord }
  /** The child `job.childSequence` was not paid: past its grace window. */
  | { type: 'child_missed'; job: RelayerJobRecord }
  | { type: 'cancelled'; job: RelayerJobRecord }

/**
 * The job's order, recorded from `get_intent` when it has none yet (a job
 * queued before this slice). Null for a treasury outside the registry,
 * whose records the database cannot hold.
 */
async function orderForJob(job: RelayerJobRecord) {
  const existing = await getOrderByIntent(job.smartAccountId, job.intentId)
  if (existing) return existing
  const treasury = await getTreasury(job.smartAccountId)
  return treasury ? recordedSchedule(treasury, job.intentId) : null
}

/**
 * Records one relayer outcome against the job's order. `job` is the job as
 * it was BEFORE the update: its `childSequence` is the child the outcome
 * is about (a successful update has already advanced it).
 */
export async function recordRelayerOutcome(outcome: RelayerOutcome) {
  const { job } = outcome
  try {
    const order = await orderForJob(job)
    if (!order) return
    const payment = {
      smartAccountId: job.smartAccountId,
      kind: 'payment' as const,
      paymentId: order.id,
      asset: order.asset,
      amount: BigInt(order.amount),
      counterparty: order.recipients[0]?.address ?? null,
    }
    switch (outcome.type) {
      case 'child_paid':
        await upsertActivity({
          ...payment,
          childSequence: job.childSequence,
          status: 'validated',
          txHash: outcome.txHash,
          ledger: outcome.ledger ?? null,
          occurredAt: outcome.closedAt ?? new Date(),
        })
        return
      case 'child_failed':
        await upsertActivity({
          ...payment,
          childSequence: job.childSequence,
          status: 'failed',
          txHash: outcome.txHash,
          detail: outcome.detail,
          occurredAt: new Date(),
        })
        return
      case 'window_closed':
      case 'child_missed': {
        // One "missed" row per order, counting every child left unpaid:
        // all of them once the window closes; so far, every child up to
        // the one skipped that was not paid.
        const planned = order.maxExecutions ?? job.maxExecutions
        const unpaid =
          outcome.type === 'window_closed'
            ? planned - job.executionCount
            : Math.min(job.childSequence, planned) - job.executionCount
        if (unpaid <= 0) return
        await upsertActivity({
          ...payment,
          status: 'missed',
          detail: `${unpaid} of ${planned} not paid`,
          occurredAt: new Date(),
        })
        return
      }
      case 'cancelled': {
        const at = new Date()
        await markOrderCancelled(order.id, { at, txHash: null })
        await upsertActivity({
          smartAccountId: job.smartAccountId,
          kind: 'cancellation',
          paymentId: order.id,
          status: 'cancelled',
          occurredAt: at,
        })
        return
      }
    }
  } catch (error) {
    console.warn(
      `Could not record the relayer outcome (${outcome.type}) of intent ${job.intentId}.`,
      error
    )
  }
}

/** Postgres's `undefined_table`, wherever the driver nests it. */
function isMissingTable(error: unknown) {
  let current: unknown = error
  for (let depth = 0; depth < 4 && typeof current === 'object'; depth += 1) {
    if (current === null) return false
    if ('code' in current && current.code === '42P01') return true
    current = 'cause' in current ? current.cause : null
  }
  return false
}

/**
 * The order a job pays, for its plan. A database without migration 0003
 * has no orders, hence no plans: the relayer pays as the chain allows, as
 * it did before. Any other failure throws: the relayer neither pays nor
 * skips a child on a guess, since the plan could hold it weeks or find it
 * past its grace window.
 */
async function plannedOrder(job: RelayerJobRecord) {
  try {
    return await getOrderByIntent(job.smartAccountId, job.intentId)
  } catch (error) {
    if (!isMissingTable(error)) throw error
    console.warn(
      `No payment records yet (migration 0003); intent ${job.intentId} is paid as the chain allows.`,
      error
    )
    return null
  }
}

/**
 * When the job's current child may be paid: its planned 00:00 New York
 * instant when the order carries a calendar plan and that instant is still
 * ahead, otherwise null (pay as soon as the chain allows). Throws when the
 * order cannot be read (`plannedOrder`).
 *
 * The hold never outlasts the window: when waiting could reach
 * `end_ledger` even at the fastest close time, the child is released now,
 * paid early rather than missed.
 */
export async function plannedReleaseAt(
  job: RelayerJobRecord,
  latestLedger: number,
  now = Date.now()
): Promise<Date | null> {
  const order = await plannedOrder(job)
  if (!order?.plan) return null
  const instant = plannedInstant(order.plan, job.childSequence - 1)
  if (instant.getTime() <= now) return null
  const ledgersToWait = Math.ceil(
    (instant.getTime() - now) / 1000 / FASTEST_CLOSE_SECONDS
  )
  if (latestLedger + ledgersToWait >= job.endLedger) return null
  return instant
}

/**
 * Whether the job's current child is past its grace window: more than 7
 * days (`END_GRACE_SECONDS`) after its planned 00:00 New York. The chain's
 * window, projected at the fastest close time, can stay open months past
 * the last date; the relayer pays no child that late, and the records show
 * it missed. False for an order without a plan, which keeps paying as the
 * chain allows. Throws when the order cannot be read (`plannedOrder`).
 */
export async function childPastGrace(
  job: RelayerJobRecord,
  now = Date.now()
): Promise<boolean> {
  const order = await plannedOrder(job)
  if (!order?.plan) return false
  const instant = plannedInstant(order.plan, job.childSequence - 1)
  return now - instant.getTime() > END_GRACE_SECONDS * 1000
}
