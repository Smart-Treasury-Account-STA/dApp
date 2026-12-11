/**
 * Schedule arithmetic shared by the executor and the reconcile script.
 *
 * Free of imports on purpose: `scripts/reconcile-relayer-jobs.mjs` loads this
 * file directly with Node's type stripping, outside the Next.js build and its
 * `@/` aliases.
 */

/**
 * The ledger at which `childSequence` becomes due on chain:
 * `start + interval x (child - 1)`.
 *
 * This is `intent_registry.mark_child_executed`'s own formula
 * (`contracts/intent_registry/src/lib.rs`), which refuses an earlier call with
 * `ExecutionTooEarly`. Child sequences are 1-based there, and 0 is rejected
 * outright. With no interval every child is due from the start ledger.
 */
export function dueLedgerFor(
  startLedger: number,
  intervalLedgers: number,
  childSequence: number
): number {
  if (!Number.isInteger(childSequence) || childSequence < 1) {
    throw new Error(
      `Child sequences are 1-based; got ${childSequence}, which the contract rejects.`
    )
  }
  return startLedger + intervalLedgers * (childSequence - 1)
}

/** The job fields reconciliation reads. A structural subset of
 * `RelayerJobRecord`, declared here so this file stays import-free. */
export type ReconcilableJob = {
  status:
    'scheduled' | 'ready' | 'executing' | 'executed' | 'blocked' | 'failed'
  childSequence: number
  executionCount: number
  startLedger: number
  endLedger: number
  maxExecutions: number
  intervalLedgers: number
  nextDueLedger: number | null
}

/** What the chain says about one intent: `get_intent`, plus the lowest child
 * sequence `is_child_executed` reports as not executed. */
export type ChainSchedule = {
  cancelled: boolean
  startLedger: number
  endLedger: number
  intervalLedgers: number
  maxExecutions: number
  executionCount: number
  firstUnexecutedChild: number
}

export type ReconcilePatch = Partial<
  Pick<
    ReconcilableJob,
    | 'status'
    | 'childSequence'
    | 'executionCount'
    | 'maxExecutions'
    | 'intervalLedgers'
    | 'nextDueLedger'
  >
> & { note?: string }

export type Reconciliation =
  | { action: 'none' }
  | { action: 'skip'; reason: string }
  | { action: 'update'; patch: ReconcilePatch; reasons: string[] }

/**
 * Brings a relayer job row back in line with the chain.
 *
 * F1 let rows drift ahead of the chain: a child counted twice, the child
 * sequence advanced past an unpaid child, a job `executed` (or `blocked` on
 * its execution limit) after fewer payments than approved. The row is never
 * trusted: the count comes from `execution_count`, the child from
 * `is_child_executed`, the interval from `get_intent`. A terminal job the
 * chain says is unfinished is reopened while its window is open, and blocked
 * with its true count once the window has closed.
 *
 * `executing` jobs are skipped: a run may hold them, and an expired one is
 * the executor's to settle.
 */
export function reconcileJob(
  job: ReconcilableJob,
  chain: ChainSchedule,
  latestLedger: number
): Reconciliation {
  if (job.status === 'executing') {
    return {
      action: 'skip',
      reason: 'executing: a run may hold it; the executor settles it',
    }
  }

  const patch: ReconcilePatch = {}
  const reasons: string[] = []
  const set = <K extends keyof ReconcilePatch>(
    key: K,
    value: ReconcilePatch[K],
    reason: string
  ) => {
    if ((job as ReconcilePatch)[key] !== value) {
      patch[key] = value
      reasons.push(reason)
    }
  }

  const child = chain.firstUnexecutedChild
  set(
    'executionCount',
    chain.executionCount,
    `execution count ${job.executionCount} -> ${chain.executionCount}`
  )
  set('childSequence', child, `child ${job.childSequence} -> ${child}`)
  set(
    'maxExecutions',
    chain.maxExecutions,
    `max executions ${job.maxExecutions} -> ${chain.maxExecutions}`
  )
  set(
    'intervalLedgers',
    chain.intervalLedgers,
    `interval ${job.intervalLedgers} -> ${chain.intervalLedgers}`
  )
  const due = dueLedgerFor(chain.startLedger, chain.intervalLedgers, child)
  set('nextDueLedger', due, `due ledger ${job.nextDueLedger} -> ${due}`)

  const terminal = job.status === 'executed' || job.status === 'blocked'
  const finished = chain.executionCount >= chain.maxExecutions
  if (chain.cancelled) {
    set('status', 'blocked', 'cancelled on chain')
  } else if (finished) {
    set(
      'status',
      'executed',
      `all ${chain.maxExecutions} executions done on chain`
    )
  } else if (terminal && latestLedger <= chain.endLedger) {
    set(
      'status',
      'ready',
      `reopened: ${chain.executionCount} of ${chain.maxExecutions} executions on chain`
    )
  } else if (job.status === 'executed') {
    set(
      'status',
      'blocked',
      `window closed after ${chain.executionCount} of ${chain.maxExecutions} executions`
    )
  }

  if (reasons.length === 0) return { action: 'none' }
  patch.note = `Reconciled from chain: ${reasons.join('; ')}.`
  return { action: 'update', patch, reasons }
}
