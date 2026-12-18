import { formatTokenAmount } from '@/lib/display'
import { estimateLedgerTime } from '@/lib/ledgerClock'
import type { LedgerClock } from '@/lib/ledgerClock'
import { isTerminalRelayerJob } from '@/lib/relayer/jobStatus'
import type { RelayerJobRecord } from '@/lib/relayer/types'
import type { ScheduledIntentRecord } from '@/lib/scheduledIntents'
import type { Token } from '@/lib/tokens'

type Read<T> = {
  status: 'pending' | 'error' | 'success'
  data: T | undefined
}

export type FooterJob = Pick<
  RelayerJobRecord,
  'intentId' | 'nextDueLedger' | 'status'
>

/** What the footer knows of the next payment's amount. */
export type FooterPayment =
  | { kind: 'loading' }
  /** The job is still queued, but its intent was cancelled on-chain. */
  | { kind: 'cancelled' }
  /** No amount to print: the date stands alone. */
  | { kind: 'unknown' }
  | { kind: 'amount'; units: bigint; decimals: number; symbol: string }

/** The statuses of a job that still has a payment to make. `failed` is not
 * one of them: the relayer retries it, but its due ledger is already past. */
const UPCOMING_STATUSES: readonly RelayerJobRecord['status'][] = [
  'scheduled',
  'ready',
  'executing',
]

/**
 * The relayer job whose payment comes next: the one due first among the
 * scheduled, ready and executing ones.
 *
 * A job with no due ledger goes first, as in the relayer's own selection
 * (`byDueThenOldest`): it runs as soon as the relayer derives its ledger
 * from the chain. Two jobs due on the same ledger keep the order given.
 */
export function nextPaymentJob<T extends FooterJob>(
  jobs: readonly T[]
): T | null {
  let next: T | null = null
  for (const job of jobs) {
    if (!UPCOMING_STATUSES.includes(job.status)) continue
    if (next === null) {
      next = job
    } else if (
      next.nextDueLedger !== null &&
      (job.nextDueLedger === null || job.nextDueLedger < next.nextDueLedger)
    ) {
      next = job
    }
  }
  return next
}

/**
 * The amount of the next payment, from its intent as `get_intent` returns
 * it. The symbol comes from the app's own token list and the decimals from
 * the token's own read (`decimals`, by contract id), so a token the app does
 * not list, or one whose unit is unreadable, gets no amount.
 */
export function footerPayment(
  intent: Read<ScheduledIntentRecord>,
  tokens: readonly Pick<Token, 'contractId' | 'symbol'>[],
  decimals: Readonly<Record<string, Read<number>>>
): FooterPayment {
  if (intent.status === 'error') return { kind: 'unknown' }
  if (intent.data === undefined) return { kind: 'loading' }
  if (intent.data.cancelled) return { kind: 'cancelled' }

  const { amount, asset } = intent.data
  const token = tokens.find((candidate) => candidate.contractId === asset)
  if (amount === null || token === undefined) return { kind: 'unknown' }
  if (!Object.hasOwn(decimals, token.contractId)) return { kind: 'unknown' }

  const unit = decimals[token.contractId]
  if (unit.status === 'error') return { kind: 'unknown' }
  if (unit.data === undefined) return { kind: 'loading' }
  return {
    kind: 'amount',
    units: amount,
    decimals: unit.data,
    symbol: token.symbol,
  }
}

/**
 * A date as the footer prints it: `Dec 5`, with the year (`Jan 5, 2027`)
 * when it is not the current one. `now` and `timeZone` are arguments so the
 * result does not depend on the machine's clock or zone; without `timeZone`
 * the viewer's own is used.
 */
export function formatFooterDate(
  at: Date,
  now: Date,
  timeZone?: string
): string {
  const year = new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone })
  const sameYear = year.format(at) === year.format(now)
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: sameYear ? undefined : 'numeric',
    timeZone,
  }).format(at)
}

/**
 * The line at the foot of a My treasuries card, or null for no line.
 *
 * First match: `Frozen`, `Paused`, the next payment, `No payments
 * scheduled`. The line only states what a read answered: an unknown status,
 * a failed or pending job read, and a job whose intent is cancelled all give
 * no line, and `No payments scheduled` needs a job read that came back with
 * nothing left to pay (a failed job, which the relayer retries, is something
 * left to pay). The date is an estimate from the ledger clock; without a
 * usable clock or a due ledger the line says only `Payment scheduled`. A job
 * past its window needs no check here: the relayer's scheduled run closes it
 * as `blocked`.
 */
export function cardFooterLine({
  status,
  jobs,
  clock,
  payment,
  now,
  timeZone,
}: {
  status: Read<{ paused: boolean; frozen: boolean }>
  jobs: Read<readonly FooterJob[]>
  clock: Read<LedgerClock>
  payment: FooterPayment
  now: Date
  timeZone?: string
}): string | null {
  if (status.status === 'error' || status.data === undefined) return null
  if (status.data.frozen) return 'Frozen'
  if (status.data.paused) return 'Paused'

  if (jobs.status === 'error' || jobs.data === undefined) return null
  const job = nextPaymentJob(jobs.data)
  if (job === null) {
    return jobs.data.every(isTerminalRelayerJob)
      ? 'No payments scheduled'
      : null
  }

  // Before any wording: a job whose intent is cancelled pays nothing, and
  // until the intent is read nobody knows that it is not.
  if (payment.kind === 'loading' || payment.kind === 'cancelled') return null

  if (job.nextDueLedger === null || clock.status === 'error') {
    return 'Payment scheduled'
  }
  if (clock.data === undefined) return null
  const due = estimateLedgerTime(job.nextDueLedger, clock.data)
  if (due === null) return 'Payment scheduled'

  const date = formatFooterDate(due, now, timeZone)
  return payment.kind === 'amount'
    ? `Next payment · ${date} · ${formatTokenAmount(payment.units, payment.decimals)} ${payment.symbol}`
    : `Next payment · ${date}`
}
