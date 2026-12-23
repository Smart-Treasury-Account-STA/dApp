import { END_GRACE_SECONDS, plannedInstant } from '@/lib/calendarSchedule'
import type { LedgerClockReading } from '@/lib/calendarSchedule'
import { LEDGER_CLOSE_SECONDS } from '@/lib/constants'
import type { OnChainIntent } from '@/lib/payments/chain'
import type {
  PaymentKind,
  PaymentRecord,
  StoredPlan,
} from '@/lib/payments/types'
import { isTerminalRelayerJob } from '@/lib/relayer/jobStatus'
import { dueLedgerFor } from '@/lib/relayer/schedule'
import type { RelayerJobRecord } from '@/lib/relayer/types'

/**
 * The treasury's upcoming payments, from its live schedules as the chain
 * reads them: what Upcoming, the Overview panel and "Committed · next 30
 * days" show. Pure: the route reads the inputs.
 *
 * Everyone who opens the treasury sees it (the amounts, destinations and
 * dates are public on chain); only the creator gets references.
 */

export const UPCOMING_HORIZON_MS = 30 * 86_400_000

export type UpcomingOccurrence = {
  paymentId: string
  /** The child sequence, 1-based as on chain. */
  sequence: number
  at: string
  /** True when the date is a ledger estimate (a schedule without a
   * calendar plan); false for a planned 00:00 New York. */
  estimated: boolean
  /** Its date has passed and it is still unpaid: the relayer keeps trying
   * while the window is open -- for a planned child, at most 7 days past
   * its date, after which it is missed and no longer listed. */
  overdue: boolean
  asset: string
  amount: string
  destination: string
  /** False when no live relayer job will pay it ("Not queued"). */
  queued: boolean
}

export type UpcomingSchedule = {
  paymentId: string
  /** The registry's intent id (64 hex), public on chain. */
  intentId: string
  kind: PaymentKind
  asset: string
  amount: string
  destination: string
  reference: string | null
  plan: StoredPlan | null
  executionCount: number
  maxExecutions: number
  intervalLedgers: number
  startLedger: number
  endLedger: number
  queued: boolean
  next: Pick<UpcomingOccurrence, 'sequence' | 'at' | 'estimated'>
}

export type UpcomingView = {
  asOf: { ledger: number; closeTime: string }
  schedules: UpcomingSchedule[]
  /** Due within the horizon or overdue: overdue first, then by date. */
  occurrences: UpcomingOccurrence[]
  /** Per token, the occurrences of queued schedules in `occurrences`. */
  committed: { asset: string; amount: string }[]
}

export type UpcomingInput = {
  orders: readonly PaymentRecord[]
  /** `get_intent` by intent id; absent when the registry has none. */
  intents: ReadonlyMap<string, OnChainIntent>
  jobs: ReadonlyMap<string, RelayerJobRecord | null>
  clock: LedgerClockReading
  now: number
  isCreator: boolean
}

type LiveIntent = {
  asset: string
  destination: string
  amount: bigint
  startLedger: number
  endLedger: number
  intervalLedgers: number
  maxExecutions: number
  executionCount: number
}

function whole(value: unknown) {
  if (typeof value === 'number' && Number.isInteger(value)) return value
  if (typeof value === 'bigint') return Number(value)
  return null
}

/**
 * Whether an intent read has nothing left to pay: cancelled, every child
 * paid, or its window closed at `latestLedger`. A read it cannot make
 * sense of is not called finished.
 */
export function isIntentFinished(intent: OnChainIntent, latestLedger: number) {
  if (intent.cancelled === true) return true
  const executionCount = whole(intent.execution_count)
  const maxExecutions = whole(intent.max_executions)
  const endLedger = whole(intent.end_ledger)
  return (
    (executionCount !== null &&
      maxExecutions !== null &&
      executionCount >= maxExecutions) ||
    (endLedger !== null && latestLedger > endLedger)
  )
}

/** The intent's fields when it is live: not cancelled, children left, and
 * its window still open. */
function liveIntent(
  intent: OnChainIntent,
  latestLedger: number
): LiveIntent | null {
  const startLedger = whole(intent.start_ledger)
  const endLedger = whole(intent.end_ledger)
  const intervalLedgers = whole(intent.interval_ledgers)
  const maxExecutions = whole(intent.max_executions)
  const executionCount = whole(intent.execution_count)
  if (
    intent.cancelled !== false ||
    typeof intent.asset !== 'string' ||
    typeof intent.destination !== 'string' ||
    typeof intent.amount !== 'bigint' ||
    startLedger === null ||
    endLedger === null ||
    intervalLedgers === null ||
    maxExecutions === null ||
    executionCount === null
  ) {
    return null
  }
  if (executionCount >= maxExecutions || latestLedger > endLedger) return null
  return {
    asset: intent.asset,
    destination: intent.destination,
    amount: intent.amount,
    startLedger,
    endLedger,
    intervalLedgers,
    maxExecutions,
    executionCount,
  }
}

function occurrenceDate(
  plan: StoredPlan | null,
  intent: LiveIntent,
  sequence: number,
  clock: LedgerClockReading
) {
  if (plan) return { at: plannedInstant(plan, sequence - 1), estimated: false }
  const due = dueLedgerFor(intent.startLedger, intent.intervalLedgers, sequence)
  return {
    at: new Date(
      clock.closeTime.getTime() +
        (due - clock.ledger) * LEDGER_CLOSE_SECONDS * 1000
    ),
    estimated: true,
  }
}

function isQueued(job: RelayerJobRecord | null | undefined) {
  return job !== null && job !== undefined && !isTerminalRelayerJob(job)
}

export function buildUpcoming({
  orders,
  intents,
  jobs,
  clock,
  now,
  isCreator,
}: UpcomingInput): UpcomingView {
  const horizon = now + UPCOMING_HORIZON_MS
  const schedules: UpcomingSchedule[] = []
  const occurrences: UpcomingOccurrence[] = []

  for (const order of orders) {
    if (!order.intentId) continue
    const onChain = intents.get(order.intentId)
    const intent = onChain ? liveIntent(onChain, clock.ledger) : null
    if (!intent) continue
    const job = jobs.get(order.intentId)
    const queued = isQueued(job)

    // The children still to pay: from the relayer's next child (past any
    // it skipped, which the chain's count does not show), without a
    // planned child past its 7-day grace window, which it will not pay.
    const payable: { sequence: number; at: Date; estimated: boolean }[] = []
    for (
      let sequence = Math.max(
        intent.executionCount + 1,
        job?.childSequence ?? 0
      );
      sequence <= intent.maxExecutions;
      sequence += 1
    ) {
      const date = occurrenceDate(order.plan, intent, sequence, clock)
      if (order.plan && now - date.at.getTime() > END_GRACE_SECONDS * 1000) {
        continue
      }
      payable.push({ sequence, ...date })
    }
    const next = payable[0]
    if (!next) continue

    schedules.push({
      paymentId: order.id,
      intentId: order.intentId,
      kind: order.kind,
      asset: intent.asset,
      amount: intent.amount.toString(),
      destination: intent.destination,
      reference: isCreator ? order.reference : null,
      plan: order.plan,
      executionCount: intent.executionCount,
      maxExecutions: intent.maxExecutions,
      intervalLedgers: intent.intervalLedgers,
      startLedger: intent.startLedger,
      endLedger: intent.endLedger,
      queued,
      next: {
        sequence: next.sequence,
        at: next.at.toISOString(),
        estimated: next.estimated,
      },
    })

    for (const { sequence, at, estimated } of payable) {
      if (at.getTime() > horizon) break
      occurrences.push({
        paymentId: order.id,
        sequence,
        at: at.toISOString(),
        estimated,
        overdue: at.getTime() <= now,
        asset: intent.asset,
        amount: intent.amount.toString(),
        destination: intent.destination,
        queued,
      })
    }
  }

  occurrences.sort(
    (a, b) =>
      Number(b.overdue) - Number(a.overdue) ||
      Date.parse(a.at) - Date.parse(b.at)
  )
  schedules.sort((a, b) => Date.parse(a.next.at) - Date.parse(b.next.at))

  const committed = new Map<string, bigint>()
  for (const occurrence of occurrences) {
    if (!occurrence.queued) continue
    committed.set(
      occurrence.asset,
      (committed.get(occurrence.asset) ?? 0n) + BigInt(occurrence.amount)
    )
  }

  return {
    asOf: { ledger: clock.ledger, closeTime: clock.closeTime.toISOString() },
    schedules,
    occurrences,
    committed: [...committed].map(([asset, amount]) => ({
      asset,
      amount: amount.toString(),
    })),
  }
}
