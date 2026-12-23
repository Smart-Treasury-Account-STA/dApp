/**
 * Payment records: what the chain lacks and the dApp keeps beside it.
 *
 * The chain decides every status; these records add the reference, the
 * calendar plan, per-child history past the RPC's ~7 day event window, the
 * failures the relayer saw, and the list of schedules the intent registry
 * cannot enumerate. Plain types only, so client code can import them
 * without pulling in the database driver.
 */

/** `deferred` is a schedule with one execution, `recurring` one with more. */
export type PaymentKind = 'transfer' | 'split' | 'deferred' | 'recurring'

/** The order's creating transaction: submitted, confirmed or refused. */
export type OrderStatus = 'pending' | 'validated' | 'failed'

export type ActivityKind = 'payment' | 'deposit' | 'cancellation' | 'change'

/** The indexer reads a treasury's own contracts' events (`contract`) and the
 * token transfers into it (`transfer`) separately, so a flood of deposits
 * cannot hold back payments, schedules and changes. */
export type ActivityStream = 'contract' | 'transfer'

/**
 * The `get_intent` reads of an Upcoming round, by intent id, as stored in
 * JSON: a bigint as `{ bigint: "…" }`; null when the registry has none.
 */
export type StoredIntentReads = Record<string, Record<string, unknown> | null>

/** How far the indexer has read one stream: every ledger through `ledger`,
 * and in the next ledger every event through `pagingCursor` (the RPC event
 * id of the last event recorded) when a ledger held more than a page. */
export type ActivityCursor = { ledger: number; pagingCursor: string | null }

/**
 * - `pending`: submitted, outcome unknown;
 * - `validated`: confirmed on chain;
 * - `failed`: refused on chain, never included, or a scheduled child's
 *   attempt the relayer saw fail (a later success flips it);
 * - `missed`: children of a schedule left unpaid, once its window closed
 *   or, for a planned schedule, once a child passed its 7-day grace window
 *   (one row per order);
 * - `cancelled`: a schedule cancelled on chain (the cancellation row).
 */
export type ActivityStatus =
  'pending' | 'validated' | 'failed' | 'missed' | 'cancelled'

/** How often a calendar schedule pays, at 00:00 New York time. */
export type PlanFrequency = 'once' | 'weekly' | 'monthly'

/** One recipient of an order; the amount is i128 base units as a decimal
 * string, as JSON cannot carry a bigint. */
export type PaymentRecipient = { address: string; amount: string }

/** A calendar schedule as stored: the count is the intent's
 * `max_executions`, so only the frequency and the first date are kept. */
export type StoredPlan = { frequency: PlanFrequency; firstDate: string }

export type PaymentRecord = {
  id: string
  smartAccountId: string
  kind: PaymentKind
  asset: string
  recipients: PaymentRecipient[]
  /** Per execution for a single payment or a schedule; the total of a
   * split. Base units, decimal string. */
  amount: string
  reference: string | null
  intentId: string | null
  nonce: string | null
  startLedger: number | null
  endLedger: number | null
  intervalLedgers: number | null
  maxExecutions: number | null
  plan: StoredPlan | null
  status: OrderStatus
  createdTxHash: string | null
  validUntil: string | null
  createdBy: string | null
  cancelledAt: string | null
  cancelTxHash: string | null
  createdAt: string
  updatedAt: string
}

export type ActivityRecord = {
  id: string
  smartAccountId: string
  kind: ActivityKind
  paymentId: string | null
  childSequence: number | null
  status: ActivityStatus
  /** For `change` rows: what changed (`ChangeAction` in `treasuryEvents.ts`). */
  action: string | null
  asset: string | null
  amount: string | null
  counterparty: string | null
  txHash: string | null
  ledger: number | null
  occurredAt: string
  /** For a change that takes effect later (a guardian removal, a threshold
   * change): the ledger it becomes applicable at. */
  effectiveLedger: number | null
  detail: string | null
  eventId: string | null
}
