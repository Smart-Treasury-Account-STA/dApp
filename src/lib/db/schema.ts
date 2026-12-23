import { sql } from 'drizzle-orm'
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import type {
  ActivityKind,
  ActivityStatus,
  ActivityStream,
  OrderStatus,
  PaymentKind,
  PaymentRecipient,
  PlanFrequency,
  StoredIntentReads,
} from '@/lib/payments/types'
import type { RelayerJobRecord } from '@/lib/relayer/types'

/**
 * The two persisted stores, as Drizzle tables.
 *
 * This file is the single source of truth for the database shape: migrations
 * are generated from it (`pnpm db:generate`) and the stores query through it,
 * so a column can no longer exist in one place and not the other. Before it,
 * the DDL lived only in the Neon console and a new database came up empty --
 * which is how production started answering
 * `relation "treasuries" does not exist`.
 *
 * Constraint and index names are pinned to the ones already live on both
 * branches, so generating from this schema describes the existing databases
 * rather than proposing to rename half of them.
 */

/** Treasuries registered through the deploy wizard. */
export const treasuries = pgTable(
  'treasuries',
  {
    smartAccountId: text('smart_account_id').primaryKey(),
    policyEngineId: text('policy_engine_id').notNull(),
    intentRegistryId: text('intent_registry_id').notNull(),
    recoveryManagerId: text('recovery_manager_id').notNull(),
    transferAdapterId: text('transfer_adapter_id').notNull(),
    splitAdapterId: text('split_adapter_id').notNull(),
    ownerAddress: text('owner_address').notNull(),
    executorAddress: text('executor_address').notNull(),
    deployTxHash: text('deploy_tx_hash').notNull(),
    // Off-chain display name; the contract has no such field. NULL until the
    // owner names the treasury.
    name: text('name'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Covers the only filtered read the API makes.
    //
    // `nullsFirst` is Postgres's own default for DESC, so it renders back as
    // a plain `DESC` and matches the indexes already live on both branches.
    // Drizzle would otherwise emit `DESC NULLS LAST`, a different index on
    // paper -- harmless here, since the column is NOT NULL, but enough to
    // make every schema diff report drift forever.
    index('treasuries_owner_address_created_at_idx').on(
      table.ownerAddress,
      table.createdAt.desc().nullsFirst()
    ),
  ]
)

/**
 * Scheduled-payment jobs the relayer executes.
 *
 * The primary key is composite because a job's identity is
 * (smart_account_id, intent_id): two treasuries can pick colliding intent ids,
 * and a single-key model would silently merge them.
 *
 * Ledger numbers are `integer`, not `bigint`, on purpose. A Stellar ledger
 * sequence is a u32, and the driver hands back int8 as a string, which would
 * break the `number`-typed fields these columns feed.
 */
export const relayerJobs = pgTable(
  'relayer_jobs',
  {
    smartAccountId: text('smart_account_id').notNull(),
    intentId: text('intent_id').notNull(),
    childSequence: integer('child_sequence').notNull(),
    startLedger: integer('start_ledger').notNull(),
    endLedger: integer('end_ledger').notNull(),
    maxExecutions: integer('max_executions').notNull(),
    executionCount: integer('execution_count').notNull().default(0),
    // Typed against the record the API exposes, and constrained in the
    // database by the CHECK below, so an unknown status cannot be stored
    // whether it arrives through this app or any other client.
    status: text('status').$type<RelayerJobRecord['status']>().notNull(),
    note: text('note').notNull(),
    txHash: text('tx_hash'),
    // The intent's `interval_ledgers`, as read from chain at queue time. The
    // default 0 is what every row written before this column existed gets,
    // which is not the truth for an interval schedule -- hence the NULL due
    // ledger below on those rows.
    intervalLedgers: integer('interval_ledgers').notNull().default(0),
    // The ledger at which `child_sequence` becomes due on chain:
    // start + interval x (child - 1), the contract's own formula. NULL means
    // "not known yet": the executor derives it from chain on its next touch
    // and persists it.
    nextDueLedger: integer('next_due_ledger'),
    // Failures in a row since the last success, and when the scheduled run
    // may try again. Both drive the run's retry backoff and attempt cap.
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Drives the optimistic concurrency in `updateRelayerJob`: the UPDATE
    // matches on the version it read, so a writer overtaken by another
    // serverless instance updates no row and re-applies instead of losing an
    // execution.
    version: integer('version').notNull().default(0),
  },
  (table) => [
    primaryKey({
      name: 'relayer_jobs_pkey',
      columns: [table.smartAccountId, table.intentId],
    }),
    check(
      'relayer_jobs_status_check',
      sql`${table.status} = ANY (ARRAY['scheduled'::text, 'ready'::text, 'executing'::text, 'executed'::text, 'blocked'::text, 'failed'::text])`
    ),
    index('relayer_jobs_updated_at_idx').on(
      table.updatedAt.desc().nullsFirst()
    ),
    // The scheduled run picks the job whose child fell due first.
    index('relayer_jobs_next_due_ledger_idx').on(table.nextDueLedger),
  ]
)

/**
 * When each relayer alert was last sent, so a condition that persists --
 * an executor low on XLM, a job failing every minute -- posts to the
 * webhook at most once an hour rather than once a run.
 */
export const relayerAlerts = pgTable('relayer_alerts', {
  key: text('key').primaryKey(),
  lastSentAt: timestamp('last_sent_at', { withTimezone: true }).notNull(),
})

/**
 * Names attached to addresses of a treasury, stored off-chain: the contracts
 * keep only the addresses. One address can hold several roles in the same
 * treasury, hence the role in the key.
 */
export const treasuryContacts = pgTable(
  'treasury_contacts',
  {
    smartAccountId: text('smart_account_id').notNull(),
    address: text('address').notNull(),
    role: text('role').$type<'guardian' | 'signer' | 'beneficiary'>().notNull(),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'treasury_contacts_pkey',
      columns: [table.smartAccountId, table.address, table.role],
    }),
    // Named explicitly: the generated default is 65 characters, over
    // Postgres's 63-character identifier limit, and would be truncated.
    foreignKey({
      name: 'treasury_contacts_treasury_fk',
      columns: [table.smartAccountId],
      foreignColumns: [treasuries.smartAccountId],
    }).onDelete('cascade'),
    check(
      'treasury_contacts_role_check',
      sql`${table.role} = ANY (ARRAY['guardian'::text, 'signer'::text, 'beneficiary'::text])`
    ),
  ]
)

/**
 * One row per payment order the treasury approved: a pay-now transfer or
 * split, or a scheduled intent (deferred: one execution; recurring: more).
 *
 * Every column but `reference`, the plan and `created_by` comes from the
 * chain: decoded from the signed envelope, a transaction, an event or
 * `get_intent`. Each writer upserts on the chain's own key -- the nonce of a
 * pay-now, the intent id of a schedule -- so the dApp, the relayer and the
 * indexer writing the same fact converge on one row.
 *
 * Amounts are i128 base units in `numeric(39,0)`: `bigint` (int8) cannot
 * hold an i128, and Drizzle hands numerics back as strings.
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    smartAccountId: text('smart_account_id').notNull(),
    kind: text('kind').$type<PaymentKind>().notNull(),
    asset: text('asset').notNull(),
    recipients: jsonb('recipients').$type<PaymentRecipient[]>().notNull(),
    amount: numeric('amount', { precision: 39, scale: 0 }).notNull(),
    // Off-chain, set by the treasury creator only, read by the creator only.
    reference: text('reference'),
    intentId: text('intent_id'),
    nonce: numeric('nonce', { precision: 20, scale: 0 }),
    startLedger: integer('start_ledger'),
    endLedger: integer('end_ledger'),
    intervalLedgers: integer('interval_ledgers'),
    maxExecutions: integer('max_executions'),
    // The calendar plan of a schedule made in the app: payments at 00:00
    // New York, `max_executions` of them from `plan_first_date`. NULL for a
    // schedule made elsewhere, which then only has ledger estimates.
    planFrequency: text('plan_frequency').$type<PlanFrequency>(),
    planFirstDate: date('plan_first_date', { mode: 'string' }),
    status: text('status').$type<OrderStatus>().notNull(),
    // NULL for an order backfilled from a relayer job or an event that
    // carried no hash.
    createdTxHash: text('created_tx_hash'),
    // The signed envelope's `maxTime`: past it, a hash the RPC does not
    // know with the nonce unused was never included.
    validUntil: timestamp('valid_until', { withTimezone: true }),
    // The session subject that recorded the order; NULL when backfilled.
    createdBy: text('created_by'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    // When a schedule's round of chain reads found nothing left to pay:
    // every child paid, its window closed, or its intent gone. A live
    // schedule has neither this nor `cancelled_at`.
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    cancelTxHash: text('cancel_tx_hash'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'payments_treasury_fk',
      columns: [table.smartAccountId],
      foreignColumns: [treasuries.smartAccountId],
    }).onDelete('cascade'),
    check(
      'payments_kind_check',
      sql`${table.kind} = ANY (ARRAY['transfer'::text, 'split'::text, 'deferred'::text, 'recurring'::text])`
    ),
    check(
      'payments_status_check',
      sql`${table.status} = ANY (ARRAY['pending'::text, 'validated'::text, 'failed'::text])`
    ),
    check(
      'payments_plan_frequency_check',
      sql`${table.planFrequency} IS NULL OR ${table.planFrequency} = ANY (ARRAY['once'::text, 'weekly'::text, 'monthly'::text])`
    ),
    // One row per transaction and nonce or intent: two envelopes for one
    // nonce or intent never block each other, and a transaction that pays
    // twice (through another contract) keeps both payments.
    uniqueIndex('payments_tx_nonce_key')
      .on(table.smartAccountId, table.createdTxHash, table.nonce)
      .where(
        sql`${table.createdTxHash} IS NOT NULL AND ${table.nonce} IS NOT NULL`
      ),
    uniqueIndex('payments_tx_intent_key')
      .on(table.smartAccountId, table.createdTxHash, table.intentId)
      .where(
        sql`${table.createdTxHash} IS NOT NULL AND ${table.intentId} IS NOT NULL`
      ),
    // The chain uses a nonce (`consume_nonce`) or an intent id once: at
    // most one confirmed order each.
    uniqueIndex('payments_nonce_key')
      .on(table.smartAccountId, table.nonce)
      .where(sql`${table.nonce} IS NOT NULL AND ${table.status} = 'validated'`),
    uniqueIndex('payments_intent_key')
      .on(table.smartAccountId, table.intentId)
      .where(
        sql`${table.intentId} IS NOT NULL AND ${table.status} = 'validated'`
      ),
    // Upcoming reads the live schedules of one treasury.
    index('payments_live_schedules_idx')
      .on(table.smartAccountId)
      .where(
        sql`${table.kind} IN ('deferred', 'recurring') AND ${table.cancelledAt} IS NULL`
      ),
    // Settlement walks the orders still pending.
    index('payments_pending_idx')
      .on(table.smartAccountId)
      .where(sql`${table.status} = 'pending'`),
  ]
)

/**
 * One row per thing that happened to a treasury: a payment (a pay-now, or
 * one child of a schedule), a deposit, a schedule's cancellation, or a
 * change to its members or security. Activity and Recent activity read it.
 *
 * Each kind upserts on its own chain key (the partial unique indexes
 * below), and an upsert never downgrades a `validated` row: a stale relayer
 * run or a late pending re-post cannot undo a confirmed fact.
 */
export const treasuryActivity = pgTable(
  'treasury_activity',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    smartAccountId: text('smart_account_id').notNull(),
    kind: text('kind').$type<ActivityKind>().notNull(),
    paymentId: uuid('payment_id'),
    // A scheduled child, 1-based as the contract counts them. NULL for a
    // pay-now row and for a schedule's order-level `missed` row.
    childSequence: integer('child_sequence'),
    status: text('status').$type<ActivityStatus>().notNull(),
    action: text('action'),
    asset: text('asset'),
    amount: numeric('amount', { precision: 39, scale: 0 }),
    // The destination of a payment, the depositor of a deposit, the address
    // a change is about.
    counterparty: text('counterparty'),
    // NULL for a relayer refusal that never reached the chain.
    txHash: text('tx_hash'),
    ledger: integer('ledger'),
    // The ledger's close time when known, never a ledger-clock estimate.
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    effectiveLedger: integer('effective_ledger'),
    // A failure reason, or "{n} of {m} not paid" on a missed row.
    detail: text('detail'),
    // `{tx hash}:{operation index}:{event index}` of the event the row
    // comes from (`chainEventId`): the key of change rows, informational
    // on the others.
    eventId: text('event_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'treasury_activity_treasury_fk',
      columns: [table.smartAccountId],
      foreignColumns: [treasuries.smartAccountId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'treasury_activity_payment_fk',
      columns: [table.paymentId],
      foreignColumns: [payments.id],
    }).onDelete('cascade'),
    check(
      'treasury_activity_kind_check',
      sql`${table.kind} = ANY (ARRAY['payment'::text, 'deposit'::text, 'cancellation'::text, 'change'::text])`
    ),
    check(
      'treasury_activity_status_check',
      sql`${table.status} = ANY (ARRAY['pending'::text, 'validated'::text, 'failed'::text, 'missed'::text, 'cancelled'::text])`
    ),
    // A pay-now's row, or a schedule's order-level (missed) row.
    uniqueIndex('treasury_activity_order_key')
      .on(table.paymentId)
      .where(sql`${table.kind} = 'payment' AND ${table.childSequence} IS NULL`),
    // One row per scheduled child, which a later success flips from
    // `failed` to `validated`.
    uniqueIndex('treasury_activity_child_key')
      .on(table.paymentId, table.childSequence)
      .where(
        sql`${table.kind} = 'payment' AND ${table.childSequence} IS NOT NULL`
      ),
    uniqueIndex('treasury_activity_cancellation_key')
      .on(table.paymentId)
      .where(sql`${table.kind} = 'cancellation'`),
    // A payment the chain shows but whose terms could not be read (a split
    // paid through another contract): no order, one row per event.
    uniqueIndex('treasury_activity_unread_payment_key')
      .on(table.smartAccountId, table.eventId)
      .where(sql`${table.kind} = 'payment' AND ${table.paymentId} IS NULL`),
    // One row per asset a transaction brought in.
    uniqueIndex('treasury_activity_deposit_key')
      .on(table.smartAccountId, table.txHash, table.asset)
      .where(sql`${table.kind} = 'deposit'`),
    // One row per event: one call may make two changes of one kind (two
    // guardians added), and Activity is the audit trail.
    uniqueIndex('treasury_activity_change_key')
      .on(table.smartAccountId, table.eventId)
      .where(sql`${table.kind} = 'change'`),
    index('treasury_activity_occurred_at_idx').on(
      table.smartAccountId,
      table.occurredAt.desc().nullsFirst()
    ),
  ]
)

/**
 * How far the indexer has read each treasury's events, per stream (see
 * `ActivityStream`): every ledger through `ledger` is done and, when a
 * ledger held more than a page of events, `paging_cursor` is the RPC event
 * id of the last one recorded in the next ledger. The RPC keeps events
 * about 7 days, so a cursor that falls behind its oldest ledger means
 * events were lost.
 */
export const activityCursors = pgTable(
  'activity_cursors',
  {
    smartAccountId: text('smart_account_id').notNull(),
    stream: text('stream').$type<ActivityStream>().notNull(),
    ledger: integer('ledger').notNull(),
    pagingCursor: text('paging_cursor'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // When a pass last started reading the stream, whatever came of it:
    // the least recently visited go first, so a failing or flooded stream
    // cannot keep the others from their turn.
    visitedAt: timestamp('visited_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: 'activity_cursors_pkey',
      columns: [table.smartAccountId, table.stream],
    }),
    check(
      'activity_cursors_stream_check',
      sql`${table.stream} = ANY (ARRAY['contract'::text, 'transfer'::text])`
    ),
    check(
      'activity_cursors_paging_cursor_check',
      sql`${table.pagingCursor} ~ '^[0-9]{19}-[0-9]{10}$'`
    ),
    foreignKey({
      name: 'activity_cursors_treasury_fk',
      columns: [table.smartAccountId],
      foreignColumns: [treasuries.smartAccountId],
    }).onDelete('cascade'),
  ]
)

/**
 * The last round of chain reads behind a treasury's Upcoming: the ledger
 * clock and its schedules' `get_intent` reads. Anyone may open Upcoming,
 * so the chain is read at most once a minute per treasury: the request
 * that claims the round (`claimed_at` a minute old or more) reads, every
 * other one is served this row.
 */
export const upcomingReads = pgTable(
  'upcoming_reads',
  {
    smartAccountId: text('smart_account_id').primaryKey(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }).notNull(),
    ledger: integer('ledger'),
    closeTime: timestamp('close_time', { withTimezone: true }),
    intents: jsonb('intents').$type<StoredIntentReads>(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: 'upcoming_reads_treasury_fk',
      columns: [table.smartAccountId],
      foreignColumns: [treasuries.smartAccountId],
    }).onDelete('cascade'),
  ]
)

/**
 * Each address's wallet session epoch. A session cookie carries the epoch
 * its address had when it signed in, and is accepted only while that is
 * still the current one: signing out moves it on, which ends every session
 * of the address, copies included. No row is epoch 0.
 */
export const sessionEpochs = pgTable('session_epochs', {
  address: text('address').primaryKey(),
  epoch: integer('epoch').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
})
