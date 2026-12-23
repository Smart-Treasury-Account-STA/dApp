import { STELLAR_CONFIG } from '@/config'
import type { LedgerClockReading } from '@/lib/calendarSchedule'
import { readIntent, readLatestLedger } from '@/lib/payments/chain'
import type { OnChainIntent } from '@/lib/payments/chain'
import {
  claimUpcomingRound,
  getUpcomingRound,
  markSchedulesFinished,
  saveUpcomingRound,
} from '@/lib/payments/store'
import type { StoredUpcomingRound } from '@/lib/payments/store'
import type { PaymentRecord, StoredIntentReads } from '@/lib/payments/types'
import { isIntentFinished } from '@/lib/payments/upcoming'
import { toContractSet } from '@/lib/treasuryRegistry/store'
import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'

/**
 * The chain facts behind a treasury's Upcoming: the ledger clock and its
 * schedules' `get_intent` reads. Anyone may open Upcoming, session or not,
 * so the chain is read in rounds of at most 41 RPC calls (the latest
 * ledger, then for each of at most 20 listed schedules the SDK's
 * `getAccount` and `get_intent` simulation), one round per treasury per
 * minute: the request that claims the round reads, every other one is
 * served the last round stored. Only chain facts are kept, never a view:
 * references are shaped per reader on every request.
 *
 * A round also marks the schedules it reads as finished, so they leave
 * the list and the next ones come into it.
 */

export const UPCOMING_ROUND_MS = 60_000

export type UpcomingChainFacts = {
  clock: LedgerClockReading
  /** By intent id, the intents the registry has. */
  intents: ReadonlyMap<string, OnChainIntent>
}

export type UpcomingChainFactsResult =
  | { status: 'ready'; facts: UpcomingChainFacts }
  /** Another request is reading the first round; nothing to serve yet. */
  | { status: 'loading'; retryAfterSeconds: number }

const BIGINT_PATTERN = /^-?[0-9]+$/

/** JSON has no bigint: `amount` (an i128) is kept as `{ bigint: "…" }`. */
function encodeIntent(intent: OnChainIntent): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(intent).map(([key, value]) => [
      key,
      typeof value === 'bigint' ? { bigint: value.toString() } : value,
    ])
  )
}

function decodeValue(value: unknown): unknown {
  if (
    typeof value === 'object' &&
    value !== null &&
    'bigint' in value &&
    typeof value.bigint === 'string' &&
    BIGINT_PATTERN.test(value.bigint)
  ) {
    return BigInt(value.bigint)
  }
  return value
}

function decodeIntent(stored: Record<string, unknown>): OnChainIntent {
  return Object.fromEntries(
    Object.entries(stored).map(([key, value]) => [key, decodeValue(value)])
  )
}

/** An intent the registry does not have is finished once its order is
 * this old: a younger one may be ahead of the node that answered. */
const NOT_FOUND_GRACE_MS = 60 * 60_000

/**
 * A schedule recorded since the last round has no read yet: until the
 * next one, its intent is the terms its order recorded, none of its
 * children paid. Null when the order does not carry them all.
 */
function fromRecordedTerms(order: PaymentRecord): OnChainIntent | null {
  const [recipient] = order.recipients
  if (
    order.recipients.length !== 1 ||
    !recipient ||
    order.startLedger === null ||
    order.endLedger === null ||
    order.intervalLedgers === null ||
    order.maxExecutions === null
  ) {
    return null
  }
  return {
    asset: order.asset,
    destination: recipient.address,
    amount: BigInt(recipient.amount),
    start_ledger: order.startLedger,
    end_ledger: order.endLedger,
    interval_ledgers: order.intervalLedgers,
    max_executions: order.maxExecutions,
    execution_count: 0,
    cancelled: false,
  }
}

function toFacts(
  reads: NonNullable<StoredUpcomingRound['reads']>,
  orders: readonly PaymentRecord[]
): UpcomingChainFacts {
  const intents = new Map<string, OnChainIntent>()
  for (const order of orders) {
    if (!order.intentId) continue
    if (Object.hasOwn(reads.intents, order.intentId)) {
      const stored = reads.intents[order.intentId]
      if (stored) intents.set(order.intentId, decodeIntent(stored))
      continue
    }
    // Only an order recorded since the round: an older one that has just
    // come into the list may have children paid already.
    if (Date.parse(order.updatedAt) <= reads.fetchedAt.getTime()) continue
    const recorded = fromRecordedTerms(order)
    if (recorded) intents.set(order.intentId, recorded)
  }
  return {
    clock: { ledger: reads.ledger, closeTime: reads.closeTime },
    intents,
  }
}

async function readRound(
  treasury: TreasuryRecord,
  orders: readonly PaymentRecord[]
) {
  const contracts = toContractSet(
    treasury,
    STELLAR_CONFIG.contracts.defaultAsset
  )
  const [clock, reads] = await Promise.all([
    readLatestLedger(),
    Promise.all(
      orders.flatMap(({ intentId }) =>
        intentId
          ? [
              readIntent(contracts, treasury.ownerAddress, intentId).then(
                (read) =>
                  [
                    intentId,
                    read.found ? encodeIntent(read.intent) : null,
                  ] as const
              ),
            ]
          : []
      )
    ),
  ])
  const intents: StoredIntentReads = Object.fromEntries(reads)
  return { ledger: clock.ledger, closeTime: clock.closeTime, intents }
}

/** The listed schedules a round found with nothing left to pay. */
function finishedIn(
  round: Awaited<ReturnType<typeof readRound>>,
  orders: readonly PaymentRecord[],
  now: number
) {
  return orders.flatMap((order) => {
    if (!order.intentId || !Object.hasOwn(round.intents, order.intentId)) {
      return []
    }
    const stored = round.intents[order.intentId]
    const finished = stored
      ? isIntentFinished(decodeIntent(stored), round.ledger)
      : now - Date.parse(order.createdAt) > NOT_FOUND_GRACE_MS
    return finished ? [order.id] : []
  })
}

/**
 * The chain facts for `orders`, from a fresh round when this request
 * claims one, else from the last round stored. A failed round keeps its
 * claim, so a failing RPC is not retried before the minute is up; the
 * last good round is served meanwhile, and the failure is thrown only
 * when there is none.
 */
export async function loadUpcomingChainFacts(
  treasury: TreasuryRecord,
  orders: readonly PaymentRecord[],
  now = Date.now()
): Promise<UpcomingChainFactsResult> {
  const smartAccountId = treasury.smartAccountId
  const at = new Date(now)
  if (await claimUpcomingRound(smartAccountId, at, UPCOMING_ROUND_MS)) {
    try {
      const round = await readRound(treasury, orders)
      await saveUpcomingRound(smartAccountId, round, at)
      await markSchedulesFinished(finishedIn(round, orders, now), at)
      return {
        status: 'ready',
        facts: toFacts({ ...round, fetchedAt: at }, orders),
      }
    } catch (error) {
      const stored = await getUpcomingRound(smartAccountId)
      if (!stored?.reads) throw error
      console.warn(
        `Could not read the upcoming payments of ${smartAccountId}; serving the round of ledger ${stored.reads.ledger}.`,
        error
      )
      return { status: 'ready', facts: toFacts(stored.reads, orders) }
    }
  }
  const stored = await getUpcomingRound(smartAccountId)
  if (stored?.reads) {
    return { status: 'ready', facts: toFacts(stored.reads, orders) }
  }
  const claimEnds = (stored?.claimedAt.getTime() ?? now) + UPCOMING_ROUND_MS
  return {
    status: 'loading',
    retryAfterSeconds: Math.max(1, Math.ceil((claimEnds - now) / 1000)),
  }
}
