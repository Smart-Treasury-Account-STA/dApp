import { LEDGER_CLOSE_SECONDS } from '@/lib/constants'
import { formatTokenAmount } from '@/lib/display'
import type { StoredPlan } from '@/lib/payments/types'
import type {
  UpcomingOccurrence,
  UpcomingSchedule,
  UpcomingView,
} from '@/lib/payments/upcoming'

/**
 * What Overview and Upcoming payments show from the `upcoming` route, as
 * `Main.dc.html` and `OverviewUpcoming.dc.html` draw it. Pure.
 *
 * The route already lists the occurrences (overdue first, then by date)
 * and the committed totals of queued schedules; these functions add the
 * low-balance flags, the shortfall banners, the three cards, the labels
 * and the search.
 */

/** A token's balance by asset id; null when it could not be read, which
 * is never compared as 0. */
export type Balances = Readonly<Record<string, bigint | null | undefined>>

export type FlaggedOccurrence = UpcomingOccurrence & {
  /** The running total of the token's payments up to this one is above
   * its balance today: "Projected balance too low". */
  lowBalance: boolean
}

/**
 * Flags each payment the balance would not cover if nothing came in: a
 * running total per token, in the order the route lists them. A payment
 * nothing will pay ("Not queued") counts toward nothing and is never
 * flagged; an unread balance flags nothing.
 */
export function flagLowBalance(
  occurrences: readonly UpcomingOccurrence[],
  balances: Balances
): FlaggedOccurrence[] {
  const running = new Map<string, bigint>()
  return occurrences.map((row) => {
    const balance = balances[row.asset]
    if (!row.queued || balance === null || balance === undefined) {
      return { ...row, lowBalance: false }
    }
    const total = (running.get(row.asset) ?? 0n) + BigInt(row.amount)
    running.set(row.asset, total)
    return { ...row, lowBalance: total > balance }
  })
}

export type Shortfall = {
  asset: string
  committed: bigint
  available: bigint
  needed: bigint
}

/** The tokens whose committed payments of the next 30 days are above the
 * balance: one banner each, "{needed} {TOKEN} needed for upcoming
 * payments". */
export function shortfalls(
  committed: readonly { asset: string; amount: string }[],
  balances: Balances
): Shortfall[] {
  return committed.flatMap(({ asset, amount }) => {
    const available = balances[asset]
    const total = BigInt(amount)
    if (available === null || available === undefined || total <= available) {
      return []
    }
    return [{ asset, committed: total, available, needed: total - available }]
  })
}

/** The committed total of one token, 0 when nothing is committed. */
export function committedFor(
  committed: readonly { asset: string; amount: string }[],
  asset: string
): bigint {
  const row = committed.find((entry) => entry.asset === asset)
  return row ? BigInt(row.amount) : 0n
}

function byNextDate(a: UpcomingSchedule, b: UpcomingSchedule) {
  return Date.parse(a.next.at) - Date.parse(b.next.at)
}

/** Upcoming payments' three cards: deferred payments, schedules, and the
 * next 30 days of the schedules (recurring only). */
export function upcomingCards(view: UpcomingView) {
  const recurring = new Set(
    view.schedules
      .filter((row) => row.kind === 'recurring')
      .map((row) => row.paymentId)
  )
  return {
    deferred: view.schedules
      .filter((row) => row.kind !== 'recurring')
      .sort(byNextDate),
    schedules: view.schedules
      .filter((row) => row.kind === 'recurring')
      .sort(byNextDate),
    nextOccurrences: view.occurrences.filter((row) =>
      recurring.has(row.paymentId)
    ),
  }
}

function approximateDays(intervalLedgers: number) {
  return Math.max(
    1,
    Math.round((intervalLedgers * LEDGER_CLOSE_SECONDS) / 86_400)
  )
}

/** "every week", "every month", or the ledger estimate of a schedule
 * without a calendar plan. */
function every(schedule: Pick<UpcomingSchedule, 'plan' | 'intervalLedgers'>) {
  if (schedule.plan?.frequency === 'weekly') return 'every week'
  if (schedule.plan?.frequency === 'monthly') return 'every month'
  return `every ≈${approximateDays(schedule.intervalLedgers)} days`
}

/** The Schedules card's Frequency: "Every week · 4 of 11 paid". */
export function scheduleFrequencyText(schedule: UpcomingSchedule): string {
  const text = every(schedule)
  return `${text[0].toUpperCase()}${text.slice(1)} · ${schedule.executionCount} of ${schedule.maxExecutions} paid`
}

/**
 * The note under a schedule's row when Upcoming cannot show it whole: the
 * relayer does not pay it (its payments are closer than it allows), or its
 * list stops at a cap (`listed`, the payments listed). Null otherwise.
 */
export function scheduleNote(
  schedule: Pick<UpcomingSchedule, 'notServed' | 'truncated'>,
  listed: number
): string | null {
  const notes = [
    schedule.notServed ? "Not paid by this app's relayer" : null,
    schedule.truncated ? `Only the first ${listed} payments are listed` : null,
  ].filter((note) => note !== null)
  return notes.length > 0 ? notes.join(' · ') : null
}

/** The next-30-days card's Payment: "Weekly · 5 of 11". */
export function occurrencePaymentText(
  occurrence: Pick<UpcomingOccurrence, 'sequence'>,
  schedule: Pick<UpcomingSchedule, 'plan' | 'maxExecutions'>
): string {
  const frequency =
    schedule.plan?.frequency === 'weekly'
      ? 'Weekly'
      : schedule.plan?.frequency === 'monthly'
        ? 'Monthly'
        : 'Recurring'
  return `${frequency} · ${occurrence.sequence} of ${schedule.maxExecutions}`
}

const SHORT_DATE = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'short',
  day: 'numeric',
})

const LONG_DATE = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})

/**
 * A payment's date, read in New York, where planned payments are sent at
 * 00:00: "Jan 1", or "Jan 1, 2027" with the year. A ledger estimate is
 * marked "≈".
 */
export function upcomingDate(
  at: string,
  estimated: boolean,
  { year = false }: { year?: boolean } = {}
): string {
  const text = (year ? LONG_DATE : SHORT_DATE).format(new Date(at))
  return estimated ? `≈ ${text}` : text
}

/** The Date column's width in px: the mockup's 72 holds "Dec 15" (and
 * "≈ Dec 15"), not a date with its year, which then gets the room for
 * "≈ Jan 15, 2027". */
export function dateColumnWidth(dates: readonly string[]): number {
  return dates.some((date) => /\d{4}/.test(date)) ? 112 : 72
}

const NEW_YORK_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/New_York',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** A payment's time in New York, marked so: "00:00 ET". */
export function upcomingTime(at: string): string {
  return `${NEW_YORK_TIME.format(new Date(at))} ET`
}

export function countLabel(
  card: 'deferred' | 'schedules' | 'next',
  count: number
): string {
  if (card === 'deferred') return `${count} scheduled`
  if (card === 'schedules') return `${count} active`
  return `${count} payment${count === 1 ? '' : 's'}`
}

/** A status pill's tone: a `Badge` variant. `muted` is the mockup's
 * Cancelled (#59627F on #EEF1F6). */
export type StatusTone =
  'neutral' | 'warning' | 'success' | 'info' | 'danger' | 'muted'

/** The status pill of an upcoming payment or schedule. */
export function upcomingStatus({
  overdue,
  queued,
}: {
  overdue: boolean
  queued: boolean
}): { label: string; tone: StatusTone } {
  if (!queued) return { label: 'Not queued', tone: 'warning' }
  if (overdue) return { label: 'Overdue', tone: 'warning' }
  return { label: 'Scheduled', tone: 'neutral' }
}

/** A case-insensitive search over the texts a row shows. */
export function matchesSearch(
  fields: readonly (string | null | undefined)[],
  query: string
): boolean {
  const wanted = query.trim().toLowerCase()
  if (wanted === '') return true
  return fields.some((field) => field?.toLowerCase().includes(wanted) ?? false)
}

/** The Cancel dialog's warning box. */
export function cancelWarning(
  input:
    | { kind: 'deferred'; name: string; amount: string; date: string }
    | {
        kind: 'recurring'
        name: string
        amount: string
        schedule: Pick<
          UpcomingSchedule,
          'plan' | 'intervalLedgers' | 'executionCount' | 'maxExecutions'
        >
      }
): string {
  if (input.kind === 'deferred') {
    return `${input.name} will not receive ${input.amount} on ${input.date}.`
  }
  const left = input.schedule.maxExecutions - input.schedule.executionCount
  return `All remaining payments to ${input.name} will be cancelled: ${input.amount} ${every(input.schedule)}, ${left} left.`
}

export type TokenUnit = { symbol: string; decimals: number }

/** An amount as the pages show it: cut to the cent, with its token. */
export function amountLabel(
  amount: string | bigint,
  unit: TokenUnit | null
): string {
  return unit
    ? `${formatTokenAmount(BigInt(amount), unit.decimals)} ${unit.symbol}`
    : `${amount} base units`
}

/**
 * What Queue says of a schedule. With saved dates (its calendar plan), the
 * relayer holds each payment to its date. Without (its plan never reached
 * the records), it pays each one as soon as the chain allows, which can be
 * days before the dates shown: the person is told before it is queued.
 */
export function queueWording(plan: StoredPlan | null): {
  warning: string | null
  success: string
} {
  return plan
    ? { warning: null, success: 'The relayer sends it at the planned time.' }
    : {
        warning:
          'This schedule has no saved dates: the relayer will send each payment as soon as the network allows, which can be a few days before the dates shown.',
        success:
          'The relayer sends each payment as soon as the network allows.',
      }
}
