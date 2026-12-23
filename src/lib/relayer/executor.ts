import { Keypair, rpc } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import {
  findEvent,
  isChildExecuted,
  parseContractEvents,
  prepareRelayerExecution,
  readScheduledIntent,
} from 'sta-sdk'
import type { NetworkConfig } from 'sta-sdk'

import { STELLAR_CONFIG, toNetworkConfig } from '@/config'
import { errorMessage } from '@/lib/errorMessage'
import { describeSimulationFailure, truncateAddress } from '@/lib/format'
import {
  childPastGrace,
  plannedReleaseAt,
  recordRelayerOutcome,
} from '@/lib/payments/relayerRecords'
import type { RelayerOutcome } from '@/lib/payments/relayerRecords'
import { sendRelayerAlert } from '@/lib/relayer/alerts'
import { readExecutorBalanceXlm } from '@/lib/relayer/executorBalance'
import {
  isRelayerJobInFlight,
  isTerminalRelayerJob,
} from '@/lib/relayer/jobStatus'
import {
  RelayerConfigError,
  readRelayerLimits,
  relayerServesInterval,
} from '@/lib/relayer/limits'
import type { RelayerLimits } from '@/lib/relayer/limits'
import { queueRefusal } from '@/lib/relayer/queueRefusal'
import { readIntentRegistryExecutor } from '@/lib/relayer/registryExecutor'
import { dueLedgerFor } from '@/lib/relayer/schedule'
import {
  expiredJobs,
  retryBackoffMs,
  selectRunnableJobs,
  stalledJobs,
} from '@/lib/relayer/selection'
import {
  countActiveRelayerJobsForTreasury,
  createRelayerJob,
  getRelayerJob,
  listActiveRelayerJobs,
  tryUpdateRelayerJob,
  updateRelayerJob,
} from '@/lib/relayer/store'
import type {
  CreateRelayerJobInput,
  RelayerJobRecord,
  RelayerRunError,
  RelayerRunResult,
} from '@/lib/relayer/types'
import { resolveTreasuryContracts } from '@/lib/treasuryRegistry/resolveContracts'

type IntentRegistryState = {
  cancelled?: boolean
  end_ledger?: number
  endLedger?: number
  execution_count?: number
  executionCount?: number
  intent_id?: unknown
  intentId?: unknown
  interval_ledgers?: number
  intervalLedgers?: number
  max_executions?: number
  maxExecutions?: number
  start_ledger?: number
  startLedger?: number
}

function intentIdBytes(hex: string): Buffer {
  const bytes = Buffer.from(hex.replace(/^0x/i, ''), 'hex')
  if (bytes.length !== 32) {
    throw new Error('Intent ID must be 32 bytes encoded as 64 hex characters.')
  }
  return bytes
}

export function getExecutorKeypair() {
  const secret = process.env.RELAYER_EXECUTOR_SECRET
  if (!secret) {
    throw new RelayerConfigError('RELAYER_EXECUTOR_SECRET is not configured.')
  }
  try {
    return Keypair.fromSecret(secret)
  } catch {
    // Not the decoder's own message: nothing near the secret may reach a
    // route's response.
    throw new RelayerConfigError(
      'RELAYER_EXECUTOR_SECRET is not a valid secret key.'
    )
  }
}

function numeric(value: unknown, fallback: number) {
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string') return Number(value)
  return fallback
}

async function readIntentState(
  net: NetworkConfig,
  sourceAddress: string,
  job: RelayerJobRecord
) {
  const intentId = intentIdBytes(job.intentId)
  const intent = (await readScheduledIntent(
    net,
    sourceAddress,
    intentId
  )) as IntentRegistryState | null
  const childExecuted = await isChildExecuted(
    net,
    sourceAddress,
    intentId,
    job.childSequence
  )

  return {
    cancelled: Boolean(intent?.cancelled),
    childExecuted,
    executionCount: numeric(
      intent?.execution_count ?? intent?.executionCount,
      job.executionCount
    ),
    maxExecutions: numeric(
      intent?.max_executions ?? intent?.maxExecutions,
      job.maxExecutions
    ),
    intervalLedgers: numeric(
      intent?.interval_ledgers ?? intent?.intervalLedgers,
      job.intervalLedgers
    ),
  }
}

export async function readQueueableScheduledIntent(
  smartAccountId: string,
  intentId: string
): Promise<CreateRelayerJobInput> {
  const contracts = await resolveTreasuryContracts(smartAccountId)
  const executor = getExecutorKeypair()
  const intent = (await readScheduledIntent(
    toNetworkConfig(contracts),
    executor.publicKey(),
    intentIdBytes(intentId)
  )) as IntentRegistryState | null

  if (!intent) {
    throw queueRefusal('Scheduled intent was not found on-chain.')
  }
  if (intent.cancelled) {
    throw queueRefusal('Scheduled intent is cancelled on-chain.')
  }

  const startLedger = numeric(intent.start_ledger ?? intent.startLedger, 0)
  const maxExecutions = numeric(
    intent.max_executions ?? intent.maxExecutions,
    0
  )
  const intervalLedgers = numeric(
    intent.interval_ledgers ?? intent.intervalLedgers,
    0
  )

  // The shared relayer pays every fee. With no interval (or a tiny one) a
  // recurring schedule's children are all due at once, and the contract's
  // cadence check is skipped altogether at 0 (F10).
  const { minIntervalLedgers } = readRelayerLimits()
  if (
    !relayerServesInterval(
      { maxExecutions, intervalLedgers },
      minIntervalLedgers
    )
  ) {
    throw queueRefusal(
      `A recurring schedule's payments must be at least ${minIntervalLedgers} ledgers apart (about ${Math.round((minIntervalLedgers * 5) / 60)} minutes) for the shared relayer; this one's interval is ${intervalLedgers}.`
    )
  }
  const registryExecutor = await readIntentRegistryExecutor(
    contracts.intentRegistry
  )
  if (registryExecutor !== executor.publicKey()) {
    throw queueRefusal(
      `This treasury's intent_registry executor is ${registryExecutor ?? 'unset'}, not this relayer's (${executor.publicKey()}), so the relayer could never execute its payments.`
    )
  }

  return {
    smartAccountId,
    intentId,
    startLedger,
    endLedger: numeric(intent.end_ledger ?? intent.endLedger, 0),
    maxExecutions,
    intervalLedgers,
    // Child 1 is due at the start ledger, whatever the interval.
    nextDueLedger: startLedger,
    consecutiveFailures: 0,
  }
}

/**
 * Queues a scheduled intent for the relayer, as the chain describes it.
 *
 * Idempotent: an intent already queued answers with its job, before any
 * limit is counted, so a repeated click is never refused by the cap its own
 * job fills. A new job is refused once its treasury has
 * `maxActiveJobsPerTreasury` jobs not yet terminal (F10).
 *
 * That cap is best effort: the count and the insert are separate
 * statements (the Neon HTTP driver has no interactive transactions, and a
 * conditional INSERT is just as racy under READ COMMITTED), so simultaneous
 * queues can all pass the count. The bound that holds is applied at run
 * time: `runDueRelayerJobs` starts at most `maxExecutionsPerTreasuryPerRun`
 * jobs of any one treasury, however many it has queued.
 */
export async function enqueueRelayerJob(
  smartAccountId: string,
  intentId: string
) {
  const existing = await getRelayerJob(smartAccountId, intentId)
  if (existing) return existing

  const input = await readQueueableScheduledIntent(smartAccountId, intentId)
  const { maxActiveJobsPerTreasury } = readRelayerLimits()
  const active = await countActiveRelayerJobsForTreasury(smartAccountId)
  if (active >= maxActiveJobsPerTreasury) {
    throw queueRefusal(
      `This treasury already has ${active} active relayer jobs, the most the shared relayer serves per treasury (${maxActiveJobsPerTreasury}). Wait for one to finish, or cancel one.`
    )
  }
  return createRelayerJob(input)
}

function describeExecution(
  result: rpc.Api.GetSuccessfulTransactionResponse
): string {
  const eventsForOp = result.events?.contractEventsXdr?.[0]
  const executed = eventsForOp
    ? findEvent(parseContractEvents(eventsForOp), 'auto_ok')
    : undefined
  return executed
    ? `Executed child ${executed.child_sequence}: ${executed.amount.toString()} base units of ${truncateAddress(executed.asset)} to ${truncateAddress(executed.destination)}.`
    : 'Scheduled payment executed exactly once for the consumed child sequence.'
}

/**
 * A failure's effect on the retry state: one more in a row, and the scheduled
 * run waits out the backoff before trying again. `now` is taken by the
 * caller, outside the store callback, which may run more than once.
 */
function failureFields(current: RelayerJobRecord, now: number) {
  const consecutiveFailures = current.consecutiveFailures + 1
  return {
    consecutiveFailures,
    nextAttemptAt: new Date(
      now + retryBackoffMs(consecutiveFailures)
    ).toISOString(),
  }
}

/** Progress on chain ends a failure streak. */
const SUCCESS_FIELDS = { consecutiveFailures: 0, nextAttemptAt: undefined }

/**
 * Writes `update` only while the store still holds the child sequence this
 * run acted on, and returns the job as the store then holds it.
 *
 * Once another run has recorded that child -- executed it, or found it
 * consumed -- what this run learned about it is stale, and writing it would
 * undo the other run's record: a refused duplicate turning `executed` into
 * `failed`, or the child sequence advancing twice.
 */
async function updateForChild(
  job: RelayerJobRecord,
  update: (current: RelayerJobRecord) => RelayerJobRecord
) {
  const { job: current } = await tryUpdateRelayerJob(
    job.smartAccountId,
    job.intentId,
    (current) =>
      current.childSequence === job.childSequence ? update(current) : null
  )
  return current
}

/**
 * Tells the payment records what a job update just did, after the update
 * and never inside its callback. `recordRelayerOutcome` catches its own
 * failures, so the job's outcome is the update's, whatever happens there.
 */
async function thenRecord<T>(update: Promise<T>, outcome: RelayerOutcome) {
  const result = await update
  await recordRelayerOutcome(outcome)
  return result
}

function paidOutcome(
  job: RelayerJobRecord,
  txHash: string,
  result: rpc.Api.GetSuccessfulTransactionResponse
): RelayerOutcome {
  return {
    type: 'child_paid',
    job,
    txHash,
    ledger: result.ledger,
    closedAt: new Date(result.createdAt * 1000),
  }
}

/** How soon a child whose plan could not be read is tried again. */
const PLAN_RETRY_MS = 60_000

/**
 * Records one successful on-chain execution: the child sequence advances,
 * and the job is `executed` once the execution count meets the lower of the
 * local and (when known) on-chain limits, `ready` otherwise.
 *
 * The next child's due ledger is recorded with it, so the scheduled run
 * leaves the job alone until the chain would accept that child. Before it
 * did, the next run claimed the job a minute later, simulation was refused
 * as too early, and the job was stranded holding this child's hash (F1).
 * A job whose interval was never read from chain (due ledger unknown) keeps
 * it unknown, for the next touch to derive.
 */
function recordExecution(
  job: RelayerJobRecord,
  txHash: string,
  note: string,
  maxExecutionsOnChain?: number
) {
  return updateForChild(job, (current) => {
    const executionCount = current.executionCount + 1
    const childSequence = current.childSequence + 1
    const limit = Math.min(
      current.maxExecutions,
      maxExecutionsOnChain ?? current.maxExecutions
    )
    return {
      ...current,
      // Past the last child the job is done, even when a child skipped
      // past its grace window leaves the count short of the limit.
      status:
        executionCount >= limit || childSequence > limit ? 'executed' : 'ready',
      executionCount,
      childSequence,
      ...SUCCESS_FIELDS,
      nextDueLedger:
        current.nextDueLedger === null
          ? null
          : dueLedgerFor(
              current.startLedger,
              current.intervalLedgers,
              childSequence
            ),
      note,
      txHash,
    }
  })
}

function recordFailedExecution(
  job: RelayerJobRecord,
  txHash: string,
  note: string
) {
  const now = Date.now()
  return updateForChild(job, (current) => ({
    ...current,
    status: 'failed',
    note,
    txHash,
    ...failureFields(current, now),
  }))
}

/**
 * Settles a submission an earlier run made but never got to record.
 *
 * Returns the updated job when the RPC knows the outcome, and `null` when it
 * does not: every executor transaction carries `setTimeout(120)`, so a hash
 * the RPC no longer knows once the lease has expired cannot be included any
 * more, and the caller proceeds with the normal path -- whose on-chain
 * `is_child_executed` read is the final authority either way.
 *
 * A successful hash only counts once the chain confirms the job's current
 * child is executed. Rows written before the claim cleared `txHash` can hold
 * the previous child's hash -- a success, but for another child -- and
 * recording that again is exactly how a schedule got counted twice (F1).
 */
async function settleInterruptedSubmission(
  server: rpc.Server,
  net: NetworkConfig,
  sourceAddress: string,
  job: RelayerJobRecord,
  txHash: string
) {
  const result = await server.getTransaction(txHash)
  if (result.status === 'SUCCESS') {
    const childExecuted = await isChildExecuted(
      net,
      sourceAddress,
      intentIdBytes(job.intentId),
      job.childSequence
    )
    if (!childExecuted) {
      await updateForChild(job, (current) => ({
        ...current,
        status: 'ready',
        note: `Transaction ${truncateAddress(txHash)} succeeded, but its hash belonged to an earlier child: child ${current.childSequence} is not executed on chain. Hash cleared.`,
        txHash: undefined,
      }))
      return null
    }
    return thenRecord(
      recordExecution(
        job,
        txHash,
        `Settled after an interrupted run. ${describeExecution(result)}`
      ),
      paidOutcome(job, txHash, result)
    )
  }
  if (result.status === 'FAILED') {
    return thenRecord(
      recordFailedExecution(
        job,
        txHash,
        'Executor transaction failed on-chain (settled after an interrupted run). Child sequence was not advanced.'
      ),
      { type: 'child_failed', job, txHash, detail: 'Refused on chain.' }
    )
  }
  return null
}

/**
 * Leaves the job for a later run: its current child is not due on chain yet.
 *
 * The interval and due ledger are persisted as the chain gave them, which is
 * how a job queued before they were stored learns them. The hash is cleared:
 * whatever it was, it does not belong to the child now waiting.
 */
function waitForDueLedger(
  job: RelayerJobRecord,
  latestLedger: number,
  nextDueLedger: number,
  intervalLedgers: number
) {
  return updateForChild(job, (current) => ({
    ...current,
    status: 'ready',
    intervalLedgers,
    nextDueLedger,
    note: `Child ${current.childSequence} is due at ledger ${nextDueLedger} (latest ledger ${latestLedger}).`,
    txHash: undefined,
  }))
}

/** The RPC refusing a transaction for its sequence number. */
function isBadSequence(sent: rpc.Api.SendTransactionResponse) {
  return (
    sent.status === 'ERROR' &&
    sent.errorResult?.result().switch().name === 'txBadSeq'
  )
}

/**
 * The claim handed back after the payment could not be prepared. A
 * contract refusal in simulation is this child's outcome, told in plain
 * words. Anything else (an RPC hiccup, an unreadable answer) never got to
 * the payment: the job backs off, the records show nothing.
 */
function releasePreparation(job: RelayerJobRecord, error: unknown) {
  const simulation = describeSimulationFailure(errorMessage(error))
  if (!simulation.rejectedByContract) return releaseClaim(job, error)
  return thenRecord(releaseClaim(job, error), {
    type: 'child_failed',
    job,
    txHash: null,
    detail: simulation.detail,
  })
}

/**
 * Hands a claimed job back after something between the claim and the
 * submission threw -- in practice the SDK's simulation, which refuses a
 * payment the contracts would reject. Nothing was sent, so nothing can land.
 *
 * Without this the job stayed `executing` until its lease expired, still
 * holding whatever hash it had, and the next run settled that hash (F1).
 */
function releaseClaim(job: RelayerJobRecord, error: unknown) {
  const message = errorMessage(error)
  const now = Date.now()
  return updateForChild(job, (current) => ({
    ...current,
    status: 'failed',
    note: message,
    txHash: undefined,
    ...failureFields(current, now),
  }))
}

export async function executeRelayerJob(job: RelayerJobRecord) {
  // Another run -- the scheduled one, or a console Execute -- is executing
  // this job right now. Leave it be: its transaction may still be pending,
  // so the RPC would not know the hash yet and the child would read as not
  // consumed, which is exactly how a second submission used to get through.
  if (isRelayerJobInFlight(job)) return job

  const server = new rpc.Server(STELLAR_CONFIG.rpcUrl)
  const contracts = await resolveTreasuryContracts(job.smartAccountId)
  const executor = getExecutorKeypair()
  const sourceAddress = executor.publicKey()
  const net = toNetworkConfig(contracts)

  // A job still marked `executing` with a hash, past its lease, is a run
  // that was interrupted between submission and outcome. Settle that first:
  // nothing below may submit again while the earlier transaction could have
  // landed.
  if (job.status === 'executing' && job.txHash) {
    const settled = await settleInterruptedSubmission(
      server,
      net,
      sourceAddress,
      job,
      job.txHash
    )
    if (settled) return settled
  }
  const latestLedger = await server.getLatestLedger()

  if (job.executionCount >= job.maxExecutions) {
    return updateRelayerJob(job.smartAccountId, job.intentId, (current) => ({
      ...current,
      status: 'blocked',
      note: 'Execution limit reached.',
    }))
  }
  // Every child was paid or skipped past its grace window: none is left,
  // whatever the count says.
  if (job.childSequence > job.maxExecutions) {
    return updateForChild(job, (current) => ({
      ...current,
      status: 'executed',
      note: 'No child left to pay.',
    }))
  }
  if (latestLedger.sequence < job.startLedger) {
    return updateRelayerJob(job.smartAccountId, job.intentId, (current) => ({
      ...current,
      status: 'scheduled',
      note: `Execution window opens at ledger ${job.startLedger}.`,
    }))
  }
  if (latestLedger.sequence > job.endLedger) {
    return thenRecord(
      updateRelayerJob(job.smartAccountId, job.intentId, (current) => ({
        ...current,
        status: 'blocked',
        note: 'Execution window expired.',
      })),
      { type: 'window_closed', job }
    )
  }
  // The stored due ledger spares a chain read. It is only a shortcut: the
  // due ledger is recomputed from the chain's own interval below, before
  // anything is claimed.
  if (job.nextDueLedger !== null && latestLedger.sequence < job.nextDueLedger) {
    return waitForDueLedger(
      job,
      latestLedger.sequence,
      job.nextDueLedger,
      job.intervalLedgers
    )
  }

  const intentState = await readIntentState(net, sourceAddress, job)

  if (intentState.cancelled) {
    return thenRecord(
      updateRelayerJob(job.smartAccountId, job.intentId, (current) => ({
        ...current,
        status: 'blocked',
        executionCount: intentState.executionCount,
        note: CANCELLED_ON_CHAIN,
      })),
      { type: 'cancelled', job }
    )
  }
  if (intentState.childExecuted) {
    const advanced = updateForChild(job, (current) => ({
      ...current,
      childSequence: current.childSequence + 1,
      intervalLedgers: intentState.intervalLedgers,
      nextDueLedger: dueLedgerFor(
        current.startLedger,
        intentState.intervalLedgers,
        current.childSequence + 1
      ),
      executionCount: Math.max(
        current.executionCount,
        intentState.executionCount
      ),
      ...SUCCESS_FIELDS,
      status:
        intentState.executionCount >=
          Math.min(current.maxExecutions, intentState.maxExecutions) ||
        current.childSequence + 1 >
          Math.min(current.maxExecutions, intentState.maxExecutions)
          ? 'executed'
          : 'ready',
      note: 'Child sequence was already consumed on-chain; local relayer state was advanced.',
    }))
    return thenRecord(advanced, { type: 'child_paid', job, txHash: null })
  }

  // The chain's interval decides, not the row: a row queued before the
  // interval was stored carries 0, and the contract refuses a child before
  // this ledger with ExecutionTooEarly.
  const nextDueLedger = dueLedgerFor(
    job.startLedger,
    intentState.intervalLedgers,
    job.childSequence
  )
  if (latestLedger.sequence < nextDueLedger) {
    return waitForDueLedger(
      job,
      latestLedger.sequence,
      nextDueLedger,
      intentState.intervalLedgers
    )
  }

  // A schedule made on the calendar pays each child within 7 days of its
  // planned 00:00 New York; its chain window, projected at the fastest
  // close time, can stay open months longer. Past that grace the child is
  // not paid: the job moves to the next child (the registry pays children
  // in any order) and the records show it missed.
  //
  // Due on chain, but a schedule made on the calendar pays each child at
  // its planned 00:00 New York, which the chain's due ledger precedes. Held,
  // not failed: the scheduled run skips the job until `nextAttemptAt`, and
  // `plannedReleaseAt` never holds past the window.
  //
  // When the plan cannot be read, the child is neither paid nor skipped on
  // a guess: it is tried again shortly.
  let pastGrace = false
  let holdUntil: Date | null = null
  let planUnreadable = false
  try {
    pastGrace = await childPastGrace(job)
    holdUntil = pastGrace
      ? null
      : await plannedReleaseAt(job, latestLedger.sequence)
  } catch (error) {
    console.warn(
      `Could not read the plan of intent ${job.intentId}; child ${job.childSequence} is tried again shortly.`,
      error
    )
    planUnreadable = true
  }
  const executionCount = Math.max(
    job.executionCount,
    intentState.executionCount
  )
  const lastChild =
    job.childSequence >= Math.min(job.maxExecutions, intentState.maxExecutions)

  // The claim. Everything above worked from the job as this run read it;
  // another run may have claimed it since. The condition is decided on the
  // store's current state at the moment of the write, so of two runs that
  // got this far, exactly one goes on to submit -- the other returns the
  // job as the winner left it. A skip past the grace window and a hold are
  // decided in the same write, so neither can revive a job cancelled or
  // blocked meanwhile, nor touch a child another run has in flight.
  //
  // It clears `txHash`: from here on the job's hash can only be this
  // child's own submission, so no later run can settle an earlier child's
  // success as this one (F1).
  const claim = await tryUpdateRelayerJob(
    job.smartAccountId,
    job.intentId,
    (current): RelayerJobRecord | null => {
      if (
        isTerminalRelayerJob(current) ||
        isRelayerJobInFlight(current) ||
        current.childSequence !== job.childSequence
      ) {
        return null
      }
      if (pastGrace) {
        return {
          ...current,
          ...SUCCESS_FIELDS,
          status: lastChild ? 'blocked' : 'ready',
          txHash: undefined,
          childSequence: current.childSequence + 1,
          intervalLedgers: intentState.intervalLedgers,
          nextDueLedger: dueLedgerFor(
            current.startLedger,
            intentState.intervalLedgers,
            current.childSequence + 1
          ),
          executionCount,
          note: `Child ${current.childSequence} passed its 7-day grace window and was not paid.`,
        }
      }
      if (planUnreadable) {
        return {
          ...current,
          status: 'ready',
          intervalLedgers: intentState.intervalLedgers,
          nextDueLedger,
          nextAttemptAt: new Date(Date.now() + PLAN_RETRY_MS).toISOString(),
          note: `Could not read the plan of child ${current.childSequence}; tried again shortly.`,
        }
      }
      if (holdUntil) {
        return {
          ...current,
          status: 'ready',
          intervalLedgers: intentState.intervalLedgers,
          nextDueLedger,
          nextAttemptAt: holdUntil.toISOString(),
          note: `Child ${current.childSequence} is planned for ${holdUntil.toISOString()}; held until then.`,
        }
      }
      return {
        ...current,
        status: 'executing',
        note: 'Submitting executor-signed scheduled payment.',
        txHash: undefined,
        intervalLedgers: intentState.intervalLedgers,
        nextDueLedger,
      }
    }
  )
  if (!claim.applied) return claim.job
  if (pastGrace) {
    await recordRelayerOutcome({
      type: 'child_missed',
      job: { ...job, executionCount },
    })
    return claim.job
  }
  if (holdUntil || planUnreadable) return claim.job

  // execute_scheduled_payment has no require_auth() of its own -- it is
  // deliberately permissionless. The only real authorization check in the
  // whole call graph is intent_registry.mark_child_executed's
  // executor.require_auth(), two levels deep, which the SDK's
  // prepareRelayerExecution signs as its own explicit classic-account entry
  // (see buildExecutorAuthEntry there) -- an envelope signature alone covers
  // only a root-level require_auth(). It also bids the market inclusion fee;
  // BASE_FEE is what mainnet refused with txInsufficientFee.
  const prepareAndSend = async () => {
    let prepared: Awaited<ReturnType<typeof prepareRelayerExecution>>
    try {
      prepared = await prepareRelayerExecution({
        net,
        intentId: intentIdBytes(job.intentId),
        childSequence: job.childSequence,
        executorAddress: sourceAddress,
        sign: executor,
      })
      prepared.sign(executor)
    } catch (error) {
      return {
        kind: 'released' as const,
        job: await releasePreparation(job, error),
      }
    }
    return {
      kind: 'sent' as const,
      sent: await server.sendTransaction(prepared),
    }
  }

  // Another transaction from the executor account (a TTL extension, a
  // parallel run) can take the sequence number between the preparation
  // and the send: the RPC answers txBadSeq, and nothing was sent. Prepared
  // again once, with a fresh sequence; a second one hands the job back to
  // the next run, counting no failure and recording nothing.
  let attempt = await prepareAndSend()
  if (attempt.kind === 'sent' && isBadSequence(attempt.sent)) {
    attempt = await prepareAndSend()
    if (attempt.kind === 'sent' && isBadSequence(attempt.sent)) {
      return updateForChild(job, (current) => ({
        ...current,
        status: 'ready',
        txHash: undefined,
        note: "The executor account's sequence moved twice during submission; tried again next run.",
      }))
    }
  }
  if (attempt.kind === 'released') return attempt.job
  const { sent } = attempt

  if (sent.status === 'ERROR') {
    const now = Date.now()
    return thenRecord(
      updateForChild(job, (current) => ({
        ...current,
        status: 'failed',
        note: 'RPC rejected the executor transaction.',
        txHash: sent.hash,
        ...failureFields(current, now),
      })),
      // Refused before inclusion: no transaction on chain to point to.
      {
        type: 'child_failed',
        job,
        txHash: null,
        detail: 'RPC rejected the executor transaction.',
      }
    )
  }
  if (sent.status === 'TRY_AGAIN_LATER') {
    return updateForChild(job, (current) => ({
      ...current,
      status: 'ready',
      note: 'RPC asked the relayer to retry later. Child sequence was not advanced.',
    }))
  }
  if (sent.status === 'DUPLICATE') {
    return updateForChild(job, (current) => ({
      ...current,
      status: 'ready',
      note: 'RPC reported a duplicate submission. Child sequence will be rechecked before retry.',
      txHash: sent.hash,
    }))
  }

  // Record the hash before polling. A run killed during the poll must leave
  // enough behind for the next run to settle the outcome instead of
  // guessing -- see `settleInterruptedSubmission`.
  await updateForChild(job, (current) => ({
    ...current,
    status: 'executing',
    note: 'Submitted, awaiting inclusion.',
    txHash: sent.hash,
  }))

  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const result = await server.getTransaction(sent.hash)
    if (result.status === 'SUCCESS') {
      return thenRecord(
        recordExecution(
          job,
          sent.hash,
          describeExecution(result),
          intentState.maxExecutions
        ),
        paidOutcome(job, sent.hash, result)
      )
    }
    if (result.status === 'FAILED') {
      return thenRecord(
        recordFailedExecution(
          job,
          sent.hash,
          'Executor transaction failed on-chain. Child sequence was not advanced.'
        ),
        {
          type: 'child_failed',
          job,
          txHash: sent.hash,
          detail: 'Refused on chain.',
        }
      )
    }
  }

  return updateForChild(job, (current) => ({
    ...current,
    status: 'ready',
    note: 'Transaction submitted and still pending. Child sequence was not advanced.',
    txHash: sent.hash,
  }))
}

export async function executeRelayerJobById(
  smartAccountId: string,
  intentId: string
) {
  const job = await getRelayerJob(smartAccountId, intentId)
  if (!job) {
    throw new Error('Relayer job not found.')
  }
  return executeRelayerJob(job)
}

/**
 * Records a failure that escaped `executeRelayerJob` (an unregistered
 * treasury, an RPC read that threw), so the job backs off instead of heading
 * the next run's queue again. Nothing tried to pay, so the payment records
 * show nothing.
 *
 * An `executing` job is left exactly as it is: it may hold a submitted
 * transaction's hash, which only the settle path may resolve once its lease
 * expires. A terminal one is not reopened.
 */
async function recordThrownFailure(job: RelayerJobRecord, message: string) {
  const now = Date.now()
  const { job: current } = await tryUpdateRelayerJob(
    job.smartAccountId,
    job.intentId,
    (current) =>
      current.status === 'executing' || isTerminalRelayerJob(current)
        ? null
        : {
            ...current,
            status: 'failed',
            note: message,
            ...failureFields(current, now),
          }
  )
  return current
}

function runError(job: RelayerJobRecord, message: string): RelayerRunError {
  return {
    smartAccountId: job.smartAccountId,
    intentId: job.intentId,
    message,
  }
}

/**
 * Checks the executor can still pay fees, at the start of every run. Below
 * the minimum it warns in the run's result and alerts (throttled). A balance
 * that cannot be read is a warning too, never a reason to fail the run.
 */
async function checkExecutorBalance(limits: RelayerLimits, executor: string) {
  const warnings: string[] = []
  try {
    const balanceXlm = await readExecutorBalanceXlm(executor)
    if (balanceXlm < limits.executorMinBalanceXlm) {
      warnings.push(
        `Executor ${executor} holds ${balanceXlm} XLM, below the ${limits.executorMinBalanceXlm} XLM minimum: top it up before it can no longer pay fees.`
      )
      await sendRelayerAlert(
        { kind: 'executor_low_balance', balanceXlm, executor },
        limits.alertWebhookUrl
      )
    }
  } catch (error) {
    warnings.push(
      `Could not read the executor's XLM balance: ${errorMessage(error)}`
    )
  }
  return warnings
}

export type RunDueRelayerJobsOptions = {
  /** Most jobs one run starts. */
  limit?: number
  /**
   * No job starts once this much time has passed since the run began. Jobs
   * run one after another -- one executor account has one sequence number,
   * so parallel submissions would collide -- and each can poll its
   * transaction for 30 s, so this keeps a run inside the route's
   * `maxDuration` (300 s).
   */
  budgetMs?: number
}

/**
 * Closes a job whose window has passed without being executed by a run.
 * Declines (returns the job as stored) if another run got to it first.
 */
async function closeExpiredJob(job: RelayerJobRecord) {
  const { job: current, applied } = await tryUpdateRelayerJob(
    job.smartAccountId,
    job.intentId,
    (current) =>
      isTerminalRelayerJob(current) || current.status === 'executing'
        ? null
        : { ...current, status: 'blocked', note: 'Execution window expired.' }
  )
  if (applied)
    await recordRelayerOutcome({ type: 'window_closed', job: current })
  return current
}

const CANCELLED_ON_CHAIN = 'Scheduled intent is cancelled on-chain.'

/**
 * Blocks a job as soon as its intent's cancellation is verified on chain
 * (the payment records' cancel route), rather than at the relayer's next
 * on-chain read. Declines a job in flight -- the run holding it settles it
 * -- or already terminal, as `closeExpiredJob` does. A schedule that was
 * never queued has no job: null.
 */
export async function blockCancelledRelayerJob(
  smartAccountId: string,
  intentId: string
) {
  if (!(await getRelayerJob(smartAccountId, intentId))) return null
  const { job } = await tryUpdateRelayerJob(
    smartAccountId,
    intentId,
    (current) =>
      isTerminalRelayerJob(current) || current.status === 'executing'
        ? null
        : { ...current, status: 'blocked', note: CANCELLED_ON_CHAIN }
  )
  return job
}

/**
 * The scheduled run: executes the runnable jobs, round-robin across
 * treasuries (see `selectRunnableJobs`) and at most
 * `RELAYER_MAX_EXECUTIONS_PER_TREASURY_PER_RUN` per treasury, until the
 * limit or the budget.
 *
 * Each job is isolated: one that throws is reported in `errors`, gets a
 * failure recorded, and the run moves on. Before, the first throw failed the
 * whole run and every job behind it waited for the next minute -- where the
 * same job, now the most recently touched, came first again.
 */
export async function runDueRelayerJobs({
  limit = 25,
  budgetMs = 240_000,
}: RunDueRelayerJobsOptions = {}): Promise<RelayerRunResult> {
  const startedAt = Date.now()
  const limits = readRelayerLimits()
  const { maxAutoAttempts } = limits
  // Resolved here, outside every catch: a missing or invalid secret is the
  // run's configuration error (the route's generic 503), not a failure of
  // each job.
  const executor = getExecutorKeypair().publicKey()
  const warnings = await checkExecutorBalance(limits, executor)
  const server = new rpc.Server(STELLAR_CONFIG.rpcUrl)
  const latestLedger = await server.getLatestLedger()
  const jobs = await listActiveRelayerJobs()
  const updated: RelayerJobRecord[] = []
  const errors: RelayerRunError[] = []

  // Close what can no longer run before choosing what will. A job left
  // `executing` with a hash goes through the executor, which settles that
  // submission before closing the window; the rest are closed in place.
  const expired = expiredJobs(jobs, latestLedger.sequence, startedAt)
  for (const job of expired) {
    try {
      updated.push(
        job.status === 'executing'
          ? await executeRelayerJob(job)
          : await closeExpiredJob(job)
      )
    } catch (error) {
      if (error instanceof RelayerConfigError) throw error
      errors.push(runError(job, errorMessage(error)))
    }
  }

  const stalled = stalledJobs(jobs, latestLedger.sequence, maxAutoAttempts)
  if (stalled.length > 0) {
    await sendRelayerAlert(
      {
        kind: 'relayer_jobs_stalled',
        jobs: stalled.map((job) => ({
          smartAccountId: job.smartAccountId,
          intentId: job.intentId,
          consecutiveFailures: job.consecutiveFailures,
          note: job.note,
        })),
      },
      limits.alertWebhookUrl
    )
  }

  const runnable = selectRunnableJobs(jobs, {
    latestLedger: latestLedger.sequence,
    now: startedAt,
    maxAutoAttempts,
  })
  const startedPerTreasury = new Map<string, number>()
  let started = 0

  for (const job of runnable) {
    if (started >= limit || Date.now() - startedAt >= budgetMs) break
    // The hard per-treasury bound, whatever the queue-time cap let through:
    // the rest of this treasury's jobs wait for the next run.
    const treasuryStarts = startedPerTreasury.get(job.smartAccountId) ?? 0
    if (treasuryStarts >= limits.maxExecutionsPerTreasuryPerRun) continue
    startedPerTreasury.set(job.smartAccountId, treasuryStarts + 1)
    started += 1
    try {
      const result = await executeRelayerJob(job)
      updated.push(result)
      if (result.status === 'failed') errors.push(runError(job, result.note))
    } catch (error) {
      // Configuration breaks every job alike: fail the run, charge no job.
      if (error instanceof RelayerConfigError) throw error
      const message = errorMessage(error)
      try {
        updated.push(await recordThrownFailure(job, message))
        errors.push(runError(job, message))
      } catch (writeError) {
        errors.push(
          runError(
            job,
            `${message} (recording the failure failed too: ${errorMessage(writeError)})`
          )
        )
      }
    }
  }

  if (errors.length > 0) {
    await sendRelayerAlert(
      { kind: 'relayer_run_failures', errors },
      limits.alertWebhookUrl
    )
  }

  return {
    checked: jobs.length,
    executed: updated.filter((job) => job.status === 'executed').length,
    failed: errors.length,
    skipped: runnable.length - started,
    expired: expired.length,
    stalled: stalled.length,
    updated,
    errors,
    warnings,
  }
}
