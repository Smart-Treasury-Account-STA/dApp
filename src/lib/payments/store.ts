import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

import { getDb, toIsoString } from '@/lib/db'
import {
  activityCursors,
  payments,
  relayerJobs,
  treasuryActivity,
  upcomingReads,
} from '@/lib/db/schema'
import type {
  ActivityCursor,
  ActivityKind,
  ActivityRecord,
  ActivityStatus,
  ActivityStream,
  OrderStatus,
  PaymentKind,
  PaymentRecipient,
  PaymentRecord,
  StoredIntentReads,
  StoredPlan,
} from '@/lib/payments/types'

/**
 * The payment records store: orders (`payments`), what happened
 * (`treasury_activity`) and the indexer's cursor.
 *
 * Every write is an `INSERT ... ON CONFLICT` on a chain key -- the Neon
 * HTTP driver has no transactions -- so the dApp, the relayer and the
 * indexer writing the same fact, in any order and any number of times,
 * converge on one row. Two rules hold across every upsert:
 *
 * - a `validated` row is never downgraded, and a `pending` re-post never
 *   reopens a row that has settled;
 * - a writer that knows less never erases what another knew: hashes,
 *   ledgers, the reference and the plan are only filled, never nulled.
 *
 * Orders come in two forms. A claim is a signed envelope someone posted:
 * one row per envelope hash, `pending` until its own transaction settles,
 * so two claims for one nonce or intent never block each other. An order
 * the chain confirmed is `validated`, and there is at most one per nonce
 * or intent id: the chain uses each once.
 */

/** What a writer knows of an order; how it is written is up to the
 * function it goes through. */
export type OrderInput = {
  smartAccountId: string
  kind: PaymentKind
  asset: string
  recipients: PaymentRecipient[]
  amount: bigint
  reference?: string | null
  intentId?: string | null
  nonce?: bigint | null
  startLedger?: number | null
  endLedger?: number | null
  intervalLedgers?: number | null
  maxExecutions?: number | null
  plan?: StoredPlan | null
  createdTxHash?: string | null
  validUntil?: Date | null
  createdBy?: string | null
}

/** An order with the transaction it is (or claims to be) made by. */
export type LandedOrderInput = OrderInput & { createdTxHash: string }

export type ActivityInput = {
  smartAccountId: string
  kind: ActivityKind
  paymentId?: string | null
  childSequence?: number | null
  status: ActivityStatus
  action?: string | null
  asset?: string | null
  amount?: bigint | null
  counterparty?: string | null
  txHash?: string | null
  ledger?: number | null
  occurredAt: Date
  effectiveLedger?: number | null
  detail?: string | null
  eventId?: string | null
}

/** What Activity shows of the order a row belongs to. */
export type ActivityOrderSummary = {
  kind: PaymentKind
  reference: string | null
  recipientCount: number
  intentId: string | null
  maxExecutions: number | null
  planFrequency: StoredPlan['frequency'] | null
  /** A schedule's planned date: its plan's first payment date (a one-off's
   * date), New York calendar; null without a plan. */
  planFirstDate: string | null
  /** A schedule's first child's due ledger, the estimate when there is no
   * plan; null for a pay-now order. */
  startLedger: number | null
}

export type ActivityListing = ActivityRecord & {
  payment: ActivityOrderSummary | null
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function normalizeIntentId(intentId: string) {
  return intentId.replace(/^0x/i, '').toLowerCase()
}

type PaymentRow = typeof payments.$inferSelect
type ActivityRow = typeof treasuryActivity.$inferSelect

function optionalIso(value: Date | string | null) {
  return value === null ? null : toIsoString(value)
}

function toPaymentRecord(row: PaymentRow): PaymentRecord {
  return {
    id: row.id,
    smartAccountId: row.smartAccountId,
    kind: row.kind,
    asset: row.asset,
    recipients: row.recipients,
    amount: row.amount,
    reference: row.reference,
    intentId: row.intentId,
    nonce: row.nonce,
    startLedger: row.startLedger,
    endLedger: row.endLedger,
    intervalLedgers: row.intervalLedgers,
    maxExecutions: row.maxExecutions,
    plan:
      row.planFrequency !== null && row.planFirstDate !== null
        ? { frequency: row.planFrequency, firstDate: row.planFirstDate }
        : null,
    status: row.status,
    createdTxHash: row.createdTxHash,
    validUntil: optionalIso(row.validUntil),
    createdBy: row.createdBy,
    cancelledAt: optionalIso(row.cancelledAt),
    cancelTxHash: row.cancelTxHash,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  }
}

function toActivityRecord(row: ActivityRow): ActivityRecord {
  return {
    id: row.id,
    smartAccountId: row.smartAccountId,
    kind: row.kind,
    paymentId: row.paymentId,
    childSequence: row.childSequence,
    status: row.status,
    action: row.action,
    asset: row.asset,
    amount: row.amount,
    counterparty: row.counterparty,
    txHash: row.txHash,
    ledger: row.ledger,
    occurredAt: toIsoString(row.occurredAt),
    effectiveLedger: row.effectiveLedger,
    detail: row.detail,
    eventId: row.eventId,
  }
}

function orderValues(input: OrderInput, status: OrderStatus) {
  const intentId =
    input.intentId === null || input.intentId === undefined
      ? null
      : normalizeIntentId(input.intentId)
  const nonce = input.nonce ?? null
  if ((intentId === null) === (nonce === null)) {
    throw new Error('An order needs its nonce or its intent id.')
  }
  return {
    smartAccountId: input.smartAccountId,
    kind: input.kind,
    asset: input.asset,
    recipients: input.recipients,
    amount: input.amount.toString(),
    reference: input.reference ?? null,
    intentId,
    nonce: nonce === null ? null : nonce.toString(),
    startLedger: input.startLedger ?? null,
    endLedger: input.endLedger ?? null,
    intervalLedgers: input.intervalLedgers ?? null,
    maxExecutions: input.maxExecutions ?? null,
    planFrequency: input.plan?.frequency ?? null,
    planFirstDate: input.plan?.firstDate ?? null,
    status,
    createdTxHash: input.createdTxHash ?? null,
    validUntil: input.validUntil ?? null,
    createdBy: input.createdBy ?? null,
  }
}

const excluded = (name: string) => sql.raw(`excluded.${name}`)
const fillColumn = (column: AnyPgColumn, name: string) =>
  sql`COALESCE(${column}, ${excluded(name)})`
// The plan is one fact in two columns: both come from the same writer.
const planColumns = {
  planFrequency: sql`CASE WHEN ${payments.planFrequency} IS NULL THEN excluded.plan_frequency ELSE ${payments.planFrequency} END`,
  planFirstDate: sql`CASE WHEN ${payments.planFrequency} IS NULL THEN excluded.plan_first_date ELSE ${payments.planFirstDate} END`,
}

/** The row of one transaction's payment: its hash, with its nonce or
 * intent id, since a transaction can make several payments. */
function byTxHash(values: { nonce: string | null }) {
  return values.nonce !== null
    ? {
        target: [
          payments.smartAccountId,
          payments.createdTxHash,
          payments.nonce,
        ],
        targetWhere: sql`${payments.createdTxHash} IS NOT NULL AND ${payments.nonce} IS NOT NULL`,
      }
    : {
        target: [
          payments.smartAccountId,
          payments.createdTxHash,
          payments.intentId,
        ],
        targetWhere: sql`${payments.createdTxHash} IS NOT NULL AND ${payments.intentId} IS NOT NULL`,
      }
}

type OrderKey = { nonce?: bigint | null; intentId?: string | null }

function keyMatch(key: OrderKey) {
  return key.intentId !== null && key.intentId !== undefined
    ? eq(payments.intentId, normalizeIntentId(key.intentId))
    : key.nonce !== null && key.nonce !== undefined
      ? eq(payments.nonce, key.nonce.toString())
      : null
}

/**
 * Records a claim: an envelope a signer posted before it landed. One row
 * per envelope hash; posting the same envelope again only fills what the
 * row lacks. Another envelope for the same nonce or intent gets its own
 * row: whichever lands is confirmed, the others fail.
 */
export async function recordClaim(
  input: LandedOrderInput
): Promise<PaymentRecord> {
  const values = orderValues(input, 'pending')
  const [row] = await getDb()
    .insert(payments)
    .values(values)
    .onConflictDoUpdate({
      ...byTxHash(values),
      set: {
        reference: fillColumn(payments.reference, 'reference'),
        ...planColumns,
        createdBy: fillColumn(payments.createdBy, 'created_by'),
        validUntil: fillColumn(payments.validUntil, 'valid_until'),
      },
    })
    .returning()
  return toPaymentRecord(row)
}

/**
 * The order the chain confirmed for a nonce or intent id, if any: at most
 * one, since the chain uses each once.
 */
export async function getOrderByKey(smartAccountId: string, key: OrderKey) {
  const match = keyMatch(key)
  if (match === null) return null
  const rows = await getDb()
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.smartAccountId, smartAccountId),
        eq(payments.status, 'validated'),
        match
      )
    )
  return rows.length > 0 ? toPaymentRecord(rows[0]) : null
}

/** The order recorded with this transaction for a nonce or intent id: a
 * claim or a confirmed one. */
export async function getOrderByTxHash(
  smartAccountId: string,
  txHash: string,
  key: OrderKey
) {
  const match = keyMatch(key)
  if (match === null) return null
  const rows = await getDb()
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.smartAccountId, smartAccountId),
        eq(payments.createdTxHash, txHash),
        match
      )
    )
  return rows.length > 0 ? toPaymentRecord(rows[0]) : null
}

/** The claims still pending for a nonce or intent id, other than the
 * envelope `except`. */
export async function listRivalClaims(
  smartAccountId: string,
  key: OrderKey,
  except: string
) {
  const match = keyMatch(key)
  if (match === null) return []
  const rows = await getDb()
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.smartAccountId, smartAccountId),
        eq(payments.status, 'pending'),
        match,
        sql`${payments.createdTxHash} IS DISTINCT FROM ${except}`
      )
    )
    .orderBy(asc(payments.createdAt))
  return rows.map(toPaymentRecord)
}

/**
 * Records that the chain made an order with transaction
 * `input.createdTxHash`, with the chain's terms.
 *
 * - The claim posted with that very envelope becomes the order: its
 *   reference, plan and author stay (it is what landed), its terms are the
 *   chain's, and a failure wrongly concluded earlier is undone.
 * - With no such claim, a new confirmed order is recorded; claims of other
 *   envelopes are left for the caller to fail.
 * - An order already confirmed for the key keeps its facts; one read from
 *   `get_intent` without a hash takes this hash and the landed claim's
 *   reference, plan and author, and the claim row goes.
 */
export async function confirmOrder(
  input: LandedOrderInput
): Promise<PaymentRecord> {
  try {
    return await confirmOnce(input)
  } catch (error) {
    // Another writer confirmed the key between the read and the write (a
    // `get_intent` backfill, most likely): read again, and merge.
    if (isUniqueViolation(error)) return confirmOnce(input)
    throw error
  }
}

/** Postgres' unique_violation, on the error or the driver's cause. */
function isUniqueViolation(error: unknown, depth = 0): boolean {
  if (typeof error !== 'object' || error === null || depth > 3) return false
  if ((error as { code?: unknown }).code === '23505') return true
  return isUniqueViolation((error as { cause?: unknown }).cause, depth + 1)
}

async function confirmOnce(input: LandedOrderInput): Promise<PaymentRecord> {
  const values = orderValues(input, 'validated')
  const confirmed = await getOrderByKey(input.smartAccountId, input)
  if (confirmed && confirmed.createdTxHash !== null) {
    return confirmed.createdTxHash === input.createdTxHash
      ? fillConfirmed(confirmed.id, values)
      : confirmed
  }
  if (confirmed) {
    const claim = await getOrderByTxHash(
      input.smartAccountId,
      input.createdTxHash,
      input
    )
    // Fill first, delete next, take the hash last: a pass cut short in
    // between converges on the next one.
    await fillConfirmed(confirmed.id, {
      ...values,
      reference: values.reference ?? claim?.reference ?? null,
      planFrequency: values.planFrequency ?? claim?.plan?.frequency ?? null,
      planFirstDate: values.planFirstDate ?? claim?.plan?.firstDate ?? null,
      createdBy: values.createdBy ?? claim?.createdBy ?? null,
      validUntil: values.validUntil ?? toDate(claim?.validUntil),
      createdTxHash: null,
    })
    if (claim && claim.id !== confirmed.id) {
      await getDb().delete(payments).where(eq(payments.id, claim.id))
    }
    return fillConfirmed(confirmed.id, values)
  }

  const [row] = await getDb()
    .insert(payments)
    .values(values)
    .onConflictDoUpdate({
      ...byTxHash(values),
      set: {
        status: sql`'validated'`,
        kind: excluded('kind'),
        asset: excluded('asset'),
        recipients: excluded('recipients'),
        amount: excluded('amount'),
        startLedger: sql`COALESCE(excluded.start_ledger, ${payments.startLedger})`,
        endLedger: sql`COALESCE(excluded.end_ledger, ${payments.endLedger})`,
        intervalLedgers: sql`COALESCE(excluded.interval_ledgers, ${payments.intervalLedgers})`,
        maxExecutions: sql`COALESCE(excluded.max_executions, ${payments.maxExecutions})`,
        validUntil: fillColumn(payments.validUntil, 'valid_until'),
        reference: fillColumn(payments.reference, 'reference'),
        ...planColumns,
        createdBy: fillColumn(payments.createdBy, 'created_by'),
        updatedAt: sql`now()`,
      },
    })
    .returning()
  return toPaymentRecord(row)
}

function toDate(value: string | null | undefined) {
  return value ? new Date(value) : null
}

/** Fills a confirmed order's gaps; its terms and hash are never replaced. */
async function fillConfirmed(
  paymentId: string,
  values: ReturnType<typeof orderValues>
) {
  const [row] = await getDb()
    .update(payments)
    .set({
      createdTxHash: sql`COALESCE(${payments.createdTxHash}, ${values.createdTxHash})`,
      startLedger: sql`COALESCE(${payments.startLedger}, ${values.startLedger})`,
      endLedger: sql`COALESCE(${payments.endLedger}, ${values.endLedger})`,
      intervalLedgers: sql`COALESCE(${payments.intervalLedgers}, ${values.intervalLedgers})`,
      maxExecutions: sql`COALESCE(${payments.maxExecutions}, ${values.maxExecutions})`,
      validUntil: sql`COALESCE(${payments.validUntil}, ${values.validUntil})`,
      reference: sql`COALESCE(${payments.reference}, ${values.reference})`,
      planFrequency: sql`CASE WHEN ${payments.planFrequency} IS NULL THEN ${values.planFrequency} ELSE ${payments.planFrequency} END`,
      planFirstDate: sql`CASE WHEN ${payments.planFrequency} IS NULL THEN ${values.planFirstDate}::date ELSE ${payments.planFirstDate} END`,
      createdBy: sql`COALESCE(${payments.createdBy}, ${values.createdBy})`,
      updatedAt: sql`now()`,
    })
    .where(eq(payments.id, paymentId))
    .returning()
  return toPaymentRecord(row)
}

/**
 * Records a schedule read from `get_intent`, with no transaction to point
 * to (a job queued before this slice, an intent made outside the app). It
 * exists on chain, so it is confirmed; a later confirmation brings its
 * hash.
 */
export async function recordChainOrder(
  input: OrderInput & { intentId: string }
): Promise<PaymentRecord> {
  const [row] = await getDb()
    .insert(payments)
    .values(orderValues({ ...input, createdTxHash: null }, 'validated'))
    .onConflictDoUpdate({
      target: [payments.smartAccountId, payments.intentId],
      targetWhere: sql`${payments.intentId} IS NOT NULL AND ${payments.status} = 'validated'`,
      set: {
        startLedger: fillColumn(payments.startLedger, 'start_ledger'),
        endLedger: fillColumn(payments.endLedger, 'end_ledger'),
        intervalLedgers: fillColumn(
          payments.intervalLedgers,
          'interval_ledgers'
        ),
        maxExecutions: fillColumn(payments.maxExecutions, 'max_executions'),
      },
    })
    .returning()
  return toPaymentRecord(row)
}

export async function getOrder(smartAccountId: string, paymentId: string) {
  if (!UUID_PATTERN.test(paymentId)) return null
  const rows = await getDb()
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.smartAccountId, smartAccountId),
        eq(payments.id, paymentId)
      )
    )
  return rows.length > 0 ? toPaymentRecord(rows[0]) : null
}

/** The confirmed order of a schedule, if any. */
export function getOrderByIntent(smartAccountId: string, intentId: string) {
  return getOrderByKey(smartAccountId, { intentId })
}

/** One treasury's orders, newest first. */
export async function listOrders(smartAccountId: string, limit: number) {
  const rows = await getDb()
    .select()
    .from(payments)
    .where(eq(payments.smartAccountId, smartAccountId))
    .orderBy(desc(payments.createdAt))
    .limit(limit)
  return rows.map(toPaymentRecord)
}

/** Orders whose creating transaction has no known outcome yet, least
 * recently looked at first, for one treasury or all of them. */
export async function listPendingOrders({
  limit,
  smartAccountId,
}: {
  limit: number
  smartAccountId?: string
}) {
  const rows = await getDb()
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.status, 'pending'),
        smartAccountId === undefined
          ? undefined
          : eq(payments.smartAccountId, smartAccountId)
      )
    )
    .orderBy(asc(payments.updatedAt), asc(payments.createdAt))
    .limit(limit)
  return rows.map(toPaymentRecord)
}

/** The schedule's relayer job, when it has one. */
const scheduleJob = and(
  eq(relayerJobs.smartAccountId, payments.smartAccountId),
  eq(relayerJobs.intentId, payments.intentId)
)

/**
 * Schedules that may still pay: confirmed on chain, neither cancelled nor
 * found finished by a round of reads, and not given up by the relayer (a
 * blocked or executed job: every child paid, the window closed, the last
 * child past its grace window). Needs `scheduleJob` joined.
 */
function liveSchedule(...conditions: (SQL | undefined)[]) {
  return and(
    inArray(payments.kind, ['deferred', 'recurring']),
    eq(payments.status, 'validated'),
    isNull(payments.cancelledAt),
    isNull(payments.finishedAt),
    or(
      isNull(relayerJobs.status),
      notInArray(relayerJobs.status, ['blocked', 'executed'])
    ),
    ...conditions
  )
}

/**
 * A treasury's live schedules, soonest due first (the relayer's next due
 * ledger, else the first child's), at most `limit`. The chain still
 * decides whether each is finished: callers hydrate them with
 * `get_intent`, and mark the finished ones (`markSchedulesFinished`).
 */
export async function listLiveScheduleOrders(
  smartAccountId: string,
  limit: number
) {
  const rows = await getDb()
    .select({ payment: payments })
    .from(payments)
    .leftJoin(relayerJobs, scheduleJob)
    .where(liveSchedule(eq(payments.smartAccountId, smartAccountId)))
    .orderBy(
      sql`COALESCE(${relayerJobs.nextDueLedger}, ${payments.startLedger}) ASC NULLS LAST`,
      asc(payments.createdAt)
    )
    .limit(limit)
  return rows.map(({ payment }) => toPaymentRecord(payment))
}

/**
 * Sets a schedule's plan, replacing any it had. Only for a plan its
 * verified author or the treasury's owner sent (`records.ts`): every other
 * write of a plan only fills an empty one.
 */
export async function setOrderPlan(paymentId: string, plan: StoredPlan) {
  const [row] = await getDb()
    .update(payments)
    .set({
      planFrequency: plan.frequency,
      planFirstDate: plan.firstDate,
      updatedAt: sql`now()`,
    })
    .where(eq(payments.id, paymentId))
    .returning()
  return toPaymentRecord(row)
}

/** Marks schedules a round of chain reads found finished. */
export async function markSchedulesFinished(paymentIds: string[], at: Date) {
  if (paymentIds.length === 0) return
  await getDb()
    .update(payments)
    .set({ finishedAt: at })
    .where(and(inArray(payments.id, paymentIds), isNull(payments.finishedAt)))
}

export type TtlCandidate = {
  smartAccountId: string
  intentId: string
  /** A live relayer job will pay it. */
  queued: boolean
}

/**
 * Every treasury's live schedules whose window is still open at
 * `latestLedger`, the ones a live relayer job pays first: the intents
 * whose TTL may need extending. A page of `limit` from `offset`.
 */
export async function listTtlCandidates(
  latestLedger: number,
  limit: number,
  offset: number
): Promise<TtlCandidate[]> {
  const rows = await getDb()
    .select({
      smartAccountId: payments.smartAccountId,
      intentId: payments.intentId,
      jobStatus: relayerJobs.status,
    })
    .from(payments)
    .leftJoin(relayerJobs, scheduleJob)
    .where(
      liveSchedule(
        isNotNull(payments.intentId),
        or(isNull(payments.endLedger), gte(payments.endLedger, latestLedger))
      )
    )
    .orderBy(
      sql`${relayerJobs.status} IS NULL`,
      asc(payments.createdAt),
      asc(payments.id)
    )
    .limit(limit)
    .offset(offset)
  return rows.flatMap(({ smartAccountId, intentId, jobStatus }) =>
    intentId ? [{ smartAccountId, intentId, queued: jobStatus !== null }] : []
  )
}

/** Drops the marked row the split of event `eventId` got while its terms
 * could not be read, once it is recorded with them. Only that split's: a
 * transaction can make several. */
export async function dropUnreadPayment(
  smartAccountId: string,
  eventId: string
) {
  await getDb()
    .delete(treasuryActivity)
    .where(
      and(
        eq(treasuryActivity.smartAccountId, smartAccountId),
        eq(treasuryActivity.eventId, eventId),
        eq(treasuryActivity.kind, 'payment'),
        isNull(treasuryActivity.paymentId)
      )
    )
}

/** The treasuries with pending orders, the one whose least recently
 * looked-at order has waited longest first. */
export async function listTreasuriesToSettle() {
  const rows = await getDb()
    .select({ smartAccountId: payments.smartAccountId })
    .from(payments)
    .where(eq(payments.status, 'pending'))
    .groupBy(payments.smartAccountId)
    .orderBy(sql`MIN(${payments.updatedAt}) ASC`)
  return rows.map(({ smartAccountId }) => smartAccountId)
}

/** Notes that a pending order was looked at and its outcome is still
 * unknown, so the next pass turns to the others first. */
export async function noteOrderUnsettled(paymentId: string) {
  await getDb()
    .update(payments)
    .set({ updatedAt: sql`now()` })
    .where(and(eq(payments.id, paymentId), eq(payments.status, 'pending')))
}

/**
 * Fails an order from what the chain says of its own transaction. A
 * validated order stays so; a confirmation goes through `confirmOrder`.
 */
export async function setOrderStatus(paymentId: string, status: 'failed') {
  await getDb()
    .update(payments)
    .set({ status, updatedAt: sql`now()` })
    .where(
      and(eq(payments.id, paymentId), sql`${payments.status} <> 'validated'`)
    )
}

/** Records a schedule's cancellation; the first time and hash learnt stay. */
export async function markOrderCancelled(
  paymentId: string,
  { at, txHash }: { at: Date; txHash: string | null }
) {
  await getDb()
    .update(payments)
    .set({
      cancelledAt: sql`COALESCE(${payments.cancelledAt}, ${at.toISOString()}::timestamptz)`,
      cancelTxHash: sql`COALESCE(${payments.cancelTxHash}, ${txHash})`,
      updatedAt: sql`now()`,
    })
    .where(eq(payments.id, paymentId))
}

/** The partial unique index each kind of row is keyed on. */
function activityTarget(input: ActivityInput) {
  switch (input.kind) {
    case 'payment':
      if (!input.paymentId) {
        return {
          target: [treasuryActivity.smartAccountId, treasuryActivity.eventId],
          targetWhere: sql`${treasuryActivity.kind} = 'payment' AND ${treasuryActivity.paymentId} IS NULL`,
        }
      }
      return input.childSequence === null || input.childSequence === undefined
        ? {
            target: [treasuryActivity.paymentId],
            targetWhere: sql`${treasuryActivity.kind} = 'payment' AND ${treasuryActivity.childSequence} IS NULL`,
          }
        : {
            target: [
              treasuryActivity.paymentId,
              treasuryActivity.childSequence,
            ],
            targetWhere: sql`${treasuryActivity.kind} = 'payment' AND ${treasuryActivity.childSequence} IS NOT NULL`,
          }
    case 'cancellation':
      return {
        target: [treasuryActivity.paymentId],
        targetWhere: sql`${treasuryActivity.kind} = 'cancellation'`,
      }
    case 'deposit':
      return {
        target: [
          treasuryActivity.smartAccountId,
          treasuryActivity.txHash,
          treasuryActivity.asset,
        ],
        targetWhere: sql`${treasuryActivity.kind} = 'deposit'`,
      }
    case 'change':
      return {
        target: [treasuryActivity.smartAccountId, treasuryActivity.eventId],
        targetWhere: sql`${treasuryActivity.kind} = 'change'`,
      }
  }
}

function requireKey(input: ActivityInput) {
  // A payment the chain shows but whose terms cannot be read has no order:
  // it is kept by the event that shows it.
  if (input.kind === 'payment' && !input.paymentId && !input.eventId) {
    throw new Error('A payment row needs its order or its event id.')
  }
  if (input.kind === 'cancellation' && !input.paymentId) {
    throw new Error('A cancellation row needs its order.')
  }
  if ((input.kind === 'deposit' || input.kind === 'change') && !input.txHash) {
    throw new Error(`A ${input.kind} row needs its transaction hash.`)
  }
  if (input.kind === 'deposit' && !input.asset) {
    throw new Error('A deposit row needs its asset.')
  }
  if (input.kind === 'change' && !input.action) {
    throw new Error('A change row needs its action.')
  }
  if (input.kind === 'change' && !input.eventId) {
    throw new Error('A change row needs its event id.')
  }
}

/**
 * Records one thing that happened, or merges it into the row already kept
 * for the same chain key.
 *
 * The stored row's facts stand -- only its gaps are filled -- when it is
 * `validated` or when this writer brings only `pending`: a claim never
 * reopens a failed row. Otherwise this writer's facts replace the stored
 * ones (a failed child that later paid).
 * The ledger close time replaces an earlier estimate as soon as a ledger is
 * known.
 */
export async function upsertActivity(
  input: ActivityInput
): Promise<ActivityRecord> {
  requireKey(input)
  const t = treasuryActivity
  const keep = sql`(${t.status} = 'validated' OR excluded.status = 'pending')`
  const fact = (column: AnyPgColumn, name: string) =>
    sql`CASE WHEN ${keep} THEN COALESCE(${column}, excluded.${sql.raw(name)}) ELSE COALESCE(excluded.${sql.raw(name)}, ${column}) END`

  const [row] = await getDb()
    .insert(t)
    .values({
      smartAccountId: input.smartAccountId,
      kind: input.kind,
      paymentId: input.paymentId ?? null,
      childSequence: input.childSequence ?? null,
      status: input.status,
      action: input.action ?? null,
      asset: input.asset ?? null,
      amount:
        input.amount === null || input.amount === undefined
          ? null
          : input.amount.toString(),
      counterparty: input.counterparty ?? null,
      txHash: input.txHash ?? null,
      ledger: input.ledger ?? null,
      occurredAt: input.occurredAt,
      effectiveLedger: input.effectiveLedger ?? null,
      detail: input.detail ?? null,
      eventId: input.eventId ?? null,
    })
    .onConflictDoUpdate({
      ...activityTarget(input),
      set: {
        status: sql`CASE WHEN ${keep} THEN ${t.status} ELSE excluded.status END`,
        asset: fact(t.asset, 'asset'),
        amount: fact(t.amount, 'amount'),
        counterparty: fact(t.counterparty, 'counterparty'),
        txHash: fact(t.txHash, 'tx_hash'),
        ledger: fact(t.ledger, 'ledger'),
        effectiveLedger: fact(t.effectiveLedger, 'effective_ledger'),
        eventId: sql`COALESCE(${t.eventId}, excluded.event_id)`,
        occurredAt: sql`CASE WHEN ${keep} AND NOT (${t.ledger} IS NULL AND excluded.ledger IS NOT NULL) THEN ${t.occurredAt} ELSE excluded.occurred_at END`,
        detail: sql`CASE WHEN ${t.status} = 'validated' THEN ${t.detail} WHEN ${keep} THEN COALESCE(${t.detail}, excluded.detail) ELSE excluded.detail END`,
        updatedAt: sql`now()`,
      },
    })
    .returning()
  return toActivityRecord(row)
}

/**
 * One treasury's activity, newest first, each row with a summary of its
 * order. `before` is the last row of the previous page: rows strictly
 * older (ties broken by id) come next.
 */
export async function listActivity(
  smartAccountId: string,
  {
    limit,
    kinds,
    before,
  }: {
    limit: number
    kinds?: readonly ActivityKind[]
    before?: { occurredAt: string; id: string }
  }
): Promise<ActivityListing[]> {
  const t = treasuryActivity
  const rows = await getDb()
    .select({ activity: t, payment: payments })
    .from(t)
    .leftJoin(payments, eq(payments.id, t.paymentId))
    .where(
      and(
        eq(t.smartAccountId, smartAccountId),
        kinds === undefined ? undefined : inArray(t.kind, [...kinds]),
        before === undefined
          ? undefined
          : or(
              lt(t.occurredAt, new Date(before.occurredAt)),
              and(
                eq(t.occurredAt, new Date(before.occurredAt)),
                lt(t.id, before.id)
              )
            )
      )
    )
    .orderBy(desc(t.occurredAt), desc(t.id))
    .limit(limit)

  return rows.map(({ activity, payment }) => ({
    ...toActivityRecord(activity),
    payment:
      payment === null
        ? null
        : {
            kind: payment.kind,
            reference: payment.reference,
            recipientCount: payment.recipients.length,
            intentId: payment.intentId,
            maxExecutions: payment.maxExecutions,
            planFrequency: payment.planFrequency,
            planFirstDate: payment.planFirstDate,
            startLedger: payment.startLedger,
          },
  }))
}

/** How far the indexer has read each of a treasury's streams. */
export async function getActivityCursors(
  smartAccountId: string
): Promise<Record<ActivityStream, ActivityCursor | null>> {
  const rows = await getDb()
    .select()
    .from(activityCursors)
    .where(eq(activityCursors.smartAccountId, smartAccountId))
  const cursorOf = (stream: ActivityStream) => {
    const row = rows.find((candidate) => candidate.stream === stream)
    return row ? { ledger: row.ledger, pagingCursor: row.pagingCursor } : null
  }
  return { contract: cursorOf('contract'), transfer: cursorOf('transfer') }
}

/**
 * Notes that a pass started reading a stream. A stream without a cursor
 * gets one just before `startLedger`, where it would start anyway, so a
 * stream that fails on its first page is noted too.
 */
export async function markStreamVisited(
  smartAccountId: string,
  stream: ActivityStream,
  startLedger: number,
  at: Date
) {
  await getDb()
    .insert(activityCursors)
    .values({
      smartAccountId,
      stream,
      ledger: startLedger - 1,
      pagingCursor: null,
      visitedAt: at,
    })
    .onConflictDoUpdate({
      target: [activityCursors.smartAccountId, activityCursors.stream],
      set: { visitedAt: at },
    })
}

/** When each treasury's streams were last visited, by treasury. */
export async function getStreamVisits() {
  const rows = await getDb()
    .select({
      smartAccountId: activityCursors.smartAccountId,
      stream: activityCursors.stream,
      visitedAt: activityCursors.visitedAt,
    })
    .from(activityCursors)
  const visits = new Map<string, Partial<Record<ActivityStream, Date>>>()
  for (const { smartAccountId, stream, visitedAt } of rows) {
    if (!visitedAt) continue
    visits.set(smartAccountId, {
      ...visits.get(smartAccountId),
      [stream]: visitedAt,
    })
  }
  return visits
}

/**
 * Moves a stream's cursor forward, never back, so two overlapping passes
 * cannot rewind each other. Within a ledger, RPC event ids are fixed-width
 * digits, so byte order is event order.
 */
export async function saveActivityCursor(
  smartAccountId: string,
  stream: ActivityStream,
  cursor: ActivityCursor
) {
  await getDb()
    .insert(activityCursors)
    .values({ smartAccountId, stream, ...cursor })
    .onConflictDoUpdate({
      target: [activityCursors.smartAccountId, activityCursors.stream],
      set: {
        ledger: sql`excluded.ledger`,
        pagingCursor: sql`excluded.paging_cursor`,
        updatedAt: sql`now()`,
      },
      setWhere: sql`excluded.ledger > ${activityCursors.ledger}
        OR (excluded.ledger = ${activityCursors.ledger}
          AND excluded.paging_cursor IS NOT NULL
          AND (${activityCursors.pagingCursor} IS NULL
            OR excluded.paging_cursor COLLATE "C" >= ${activityCursors.pagingCursor} COLLATE "C"))`,
    })
}

/**
 * Claims the treasury's next round of Upcoming chain reads: true for the
 * one caller whose write lands when there is no round yet or the last one
 * was claimed `roundMs` ago or more. Decided in one conditional upsert, so
 * of concurrent callers at most one reads the chain.
 */
export async function claimUpcomingRound(
  smartAccountId: string,
  now: Date,
  roundMs: number
): Promise<boolean> {
  const claimed = await getDb()
    .insert(upcomingReads)
    .values({ smartAccountId, claimedAt: now })
    .onConflictDoUpdate({
      target: upcomingReads.smartAccountId,
      set: { claimedAt: now },
      setWhere: lte(upcomingReads.claimedAt, new Date(now.getTime() - roundMs)),
    })
    .returning({ smartAccountId: upcomingReads.smartAccountId })
  return claimed.length > 0
}

/** Stores a round's reads, unless a later round already stored newer. */
export async function saveUpcomingRound(
  smartAccountId: string,
  round: { ledger: number; closeTime: Date; intents: StoredIntentReads },
  now: Date
) {
  await getDb()
    .update(upcomingReads)
    .set({ ...round, fetchedAt: now })
    .where(
      and(
        eq(upcomingReads.smartAccountId, smartAccountId),
        or(
          isNull(upcomingReads.ledger),
          lte(upcomingReads.ledger, round.ledger)
        )
      )
    )
}

export type StoredUpcomingRound = {
  claimedAt: Date
  /** The last round's reads; null until a round succeeds. */
  reads: {
    ledger: number
    closeTime: Date
    intents: StoredIntentReads
    fetchedAt: Date
  } | null
}

export async function getUpcomingRound(
  smartAccountId: string
): Promise<StoredUpcomingRound | null> {
  const [row] = await getDb()
    .select()
    .from(upcomingReads)
    .where(eq(upcomingReads.smartAccountId, smartAccountId))
  if (!row) return null
  return {
    claimedAt: row.claimedAt,
    reads:
      row.ledger !== null &&
      row.closeTime !== null &&
      row.intents !== null &&
      row.fetchedAt !== null
        ? {
            ledger: row.ledger,
            closeTime: row.closeTime,
            intents: row.intents,
            fetchedAt: row.fetchedAt,
          }
        : null,
  }
}
