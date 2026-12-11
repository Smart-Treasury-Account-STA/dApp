export type RelayerJobRecord = {
  /**
   * Which treasury's intent_registry/smart_account this job belongs to.
   * Combined with `intentId` as the store's lookup/idempotency key — two
   * different treasuries can otherwise pick colliding random intent ids,
   * which a single-key model would silently merge.
   */
  smartAccountId: string
  intentId: string
  childSequence: number
  startLedger: number
  endLedger: number
  maxExecutions: number
  executionCount: number
  status:
    'scheduled' | 'ready' | 'executing' | 'executed' | 'blocked' | 'failed'
  note: string
  /** The submission for the current `childSequence`, if any. Cleared when a
   * run claims the job, so a hash from an earlier child can never be settled
   * as this child's outcome. */
  txHash?: string
  /** The intent's on-chain `interval_ledgers`. */
  intervalLedgers: number
  /** The ledger at which `childSequence` is due on chain (see
   * `dueLedgerFor`), or null when not known yet: the executor then derives
   * it from chain on its next touch and persists it. */
  nextDueLedger: number | null
  /** Failures in a row since the last success. */
  consecutiveFailures: number
  /** When the scheduled run may retry after a failure (ISO); absent when
   * nothing holds it back. */
  nextAttemptAt?: string
  createdAt: string
  updatedAt: string
}

export type CreateRelayerJobInput = {
  smartAccountId: string
  intentId: string
  startLedger: number
  endLedger: number
  maxExecutions: number
  intervalLedgers: number
  nextDueLedger: number | null
  consecutiveFailures: number
  nextAttemptAt?: string
}

/**
 * What the console posts to queue a job. The server reads the intent itself
 * from chain and stores that, so only the ids actually matter; the ledger
 * fields are what the console already shows the user.
 */
export type QueueRelayerJobRequest = Pick<
  CreateRelayerJobInput,
  'smartAccountId' | 'intentId' | 'startLedger' | 'endLedger' | 'maxExecutions'
>

export type RelayerRunError = {
  smartAccountId: string
  intentId: string
  message: string
}

export type RelayerRunResult = {
  /** Non-terminal jobs the run looked at. */
  checked: number
  /** Jobs this run left `executed` (every approved child paid). */
  executed: number
  /** Jobs that failed in this run: `errors.length`. Non-zero is the run's
   * failure signal now that one job's error no longer fails the whole run. */
  failed: number
  /** Runnable jobs not started because the run hit its job limit, its time
   * budget, or a treasury's per-run bound; the next run picks them up. */
  skipped: number
  updated: RelayerJobRecord[]
  /** One entry per failed job: one that threw, or one left `failed`. */
  errors: RelayerRunError[]
  /** Jobs this run closed because their window had passed. */
  expired: number
  /** Jobs inside their window that the scheduled run no longer retries
   * (attempt cap reached); alerted on, throttled to once an hour. */
  stalled: number
  /** Conditions that threaten every job, not one: an executor low on XLM,
   * or a balance that could not be read. */
  warnings: string[]
}
