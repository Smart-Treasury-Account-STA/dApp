import {
  isRelayerJobInFlight,
  isTerminalRelayerJob,
} from '@/lib/relayer/jobStatus'
import type { RelayerJobRecord } from '@/lib/relayer/types'

const MINUTE_MS = 60_000
const MAX_BACKOFF_MS = 60 * MINUTE_MS

/**
 * How long the scheduled run leaves a job alone after its
 * `consecutiveFailures`-th failure in a row: 2^n minutes, at most an hour.
 * The first failure waits 2 minutes, past the executor transaction's
 * 120-second timeout, so a retry never overlaps a submission that might
 * still land.
 */
export function retryBackoffMs(consecutiveFailures: number): number {
  return Math.min(2 ** consecutiveFailures * MINUTE_MS, MAX_BACKOFF_MS)
}

export type RunnableJobOptions = {
  latestLedger: number
  now: number
  /** Failures in a row after which only a console Execute retries a job. */
  maxAutoAttempts: number
}

function isRunnable(
  job: RelayerJobRecord,
  { latestLedger, now, maxAutoAttempts }: RunnableJobOptions
) {
  return (
    !isTerminalRelayerJob(job) &&
    !isRelayerJobInFlight(job, now) &&
    job.executionCount < job.maxExecutions &&
    job.consecutiveFailures < maxAutoAttempts &&
    (job.nextAttemptAt === undefined || Date.parse(job.nextAttemptAt) <= now) &&
    latestLedger >= job.startLedger &&
    latestLedger <= job.endLedger &&
    // Unknown (null) is runnable: the executor derives it from chain.
    (job.nextDueLedger === null || latestLedger >= job.nextDueLedger)
  )
}

/** Due ledger ascending, unknown first; then the job untouched longest. */
function byDueThenOldest(a: RelayerJobRecord, b: RelayerJobRecord) {
  if (a.nextDueLedger !== b.nextDueLedger) {
    if (a.nextDueLedger === null) return -1
    if (b.nextDueLedger === null) return 1
    return a.nextDueLedger - b.nextDueLedger
  }
  return Date.parse(a.updatedAt) - Date.parse(b.updatedAt)
}

/**
 * The jobs the scheduled run should execute, in the order it should try them.
 *
 * Every treasury shares one relayer, so the order is round-robin: the
 * earliest-due job of each treasury, then each one's second, and so on. One
 * treasury queueing many jobs can then delay others by at most one job per
 * pass. Within that, a job that fell due earlier goes first, and among equals
 * the one untouched longest -- the reverse of the old `updatedAt DESC`, which
 * kept a failing job, freshly touched by its own failure, at the head of
 * every run.
 *
 * The backoff and the attempt cap apply here only: a console Execute calls
 * the executor directly and is never held back by them.
 */
export function selectRunnableJobs(
  jobs: readonly RelayerJobRecord[],
  options: RunnableJobOptions
): RelayerJobRecord[] {
  const byTreasury = new Map<string, RelayerJobRecord[]>()
  for (const job of jobs
    .filter((job) => isRunnable(job, options))
    .sort(byDueThenOldest)) {
    const queue = byTreasury.get(job.smartAccountId)
    if (queue) queue.push(job)
    else byTreasury.set(job.smartAccountId, [job])
  }

  const order: RelayerJobRecord[] = []
  const queues = [...byTreasury.values()]
  for (let pass = 0; order.length < jobs.length; pass += 1) {
    const before = order.length
    for (const queue of queues) {
      if (pass < queue.length) order.push(queue[pass])
    }
    if (order.length === before) break
  }
  return order
}

/**
 * Jobs whose execution window has closed but that were never closed
 * themselves. The run only selects jobs inside their window, so without this
 * pass such a job would stay `ready` or `failed` forever, still counting
 * toward its treasury's active-job cap. A job some run is executing right
 * now is left to that run.
 */
export function expiredJobs(
  jobs: readonly RelayerJobRecord[],
  latestLedger: number,
  now: number
): RelayerJobRecord[] {
  return jobs.filter(
    (job) =>
      !isTerminalRelayerJob(job) &&
      !isRelayerJobInFlight(job, now) &&
      latestLedger > job.endLedger
  )
}

/**
 * Jobs the scheduled run has given up on: inside their window, not done,
 * and at the attempt cap. Only a console Execute retries them, so nobody
 * would notice them without an alert -- an RPC outage longer than the
 * backoff schedule leaves every due job here.
 */
export function stalledJobs(
  jobs: readonly RelayerJobRecord[],
  latestLedger: number,
  maxAutoAttempts: number
): RelayerJobRecord[] {
  return jobs.filter(
    (job) =>
      !isTerminalRelayerJob(job) &&
      job.consecutiveFailures >= maxAutoAttempts &&
      latestLedger <= job.endLedger
  )
}
