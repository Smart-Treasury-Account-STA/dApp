import type { PlanFrequency, StoredPlan } from '@/lib/payments/types'

/**
 * Calendar schedules: payments on dates at 00:00 New York time, mapped to
 * one scheduled intent counted in ledgers.
 *
 * The chain only knows ledgers, and a ledger's close time drifts, so the
 * intent is projected with two bounds on that close time:
 *
 * - `start_ledger` and `interval_ledgers` at the SLOWEST close time, so
 *   every child comes due on chain no later than its date (earlier, when
 *   ledgers close faster). The relayer holds each child until its planned
 *   instant, so coming due early moves no money early.
 * - `end_ledger` at the FASTEST close time, so the window stays open past
 *   the last date plus a grace period. A window that closes too early
 *   loses the last payments; one that closes late only leaves the window
 *   open longer after the last date.
 *
 * Ledger close times measured read-only on 2026-12-21 with `getLedgers`
 * and `getHealth` over each RPC's whole retention window (~7 days):
 *
 * | network | ledgers             | window average | hourly averages (167 × 720) | per ledger, last 2,000 |
 * |---------|---------------------|----------------|-----------------------------|------------------------|
 * | testnet | 6247609–6368568     | 5.0000 s       | 5.0000–5.0014 s             | 5–6 s, avg 5.0005 s    |
 * | mainnet | 65994099–66115058   | 5.0008 s       | 5.0000–5.0042 s             | 5–6 s, avg 5.0010 s    |
 *
 * Close times have one-second resolution, so single ledgers read 5 or 6 s.
 *
 * SLOWEST = 5.5 s sits 10% above the slowest hourly average. A week of
 * samples cannot see a network vote that changes the target close time,
 * which is what a twelve-month schedule has to survive, so the bounds are
 * set by the cost of being wrong rather than by the sample:
 *
 * - FASTEST = 2.5 s, half today's 5 s target. A faster network vote (the
 *   target is a network setting since protocol 23) would otherwise close
 *   the window of every long schedule before its last payments. The cost:
 *   at today's 5 s the on-chain window ends about twice as far out as the
 *   last date plus grace, so a child the relayer could not pay stays
 *   payable, and is reported missed, that much later.
 * - Close times slower than 5.5 s would make a child come due after its
 *   date: the relayer then pays it as soon as it is due, late.
 */
export const SLOWEST_CLOSE_SECONDS = 5.5
export const FASTEST_CLOSE_SECONDS = 2.5

/** How long the window stays open after the last planned date. */
export const END_GRACE_SECONDS = 7 * 86_400

/**
 * How much later than its first child can come due on chain a plan's first
 * date may be: room for the time between projecting a plan and checking
 * its landed intent (minutes, a few hours at most), and under half the
 * smallest move a plan can make (a day, 23 h across a DST change). With
 * the interval it must match exactly, a plan cannot be moved off the dates
 * its intent was projected from.
 */
export const PLAN_START_SLACK_SECONDS = 12 * 3_600

/** At most ten years of weekly payments. */
export const MAX_PLANNED_PAYMENTS = 520

/** A calendar schedule as the client asks for it. A recurring schedule
 * ends on `endDate`, inclusive; a one-off has none. */
export type CalendarPlan = {
  frequency: PlanFrequency
  firstDate: string
  endDate: string | null
}

/** A ledger and its close time, from `getLatestLedger` or a transaction. */
export type LedgerClockReading = { ledger: number; closeTime: Date }

export type ScheduleProjection = {
  startLedger: number
  intervalLedgers: number
  maxExecutions: number
  endLedger: number
  /** The planned instant of each payment, in order. */
  instants: Date[]
}

/** The ledger fields of a scheduled intent, as decoded from the chain. */
export type IntentWindow = {
  startLedger: number
  intervalLedgers: number
  maxExecutions: number
  endLedger: number
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const DAY_MS = 86_400_000

const newYorkClock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

function parseDate(value: string) {
  const match = DATE_PATTERN.exec(value)
  if (match) {
    const [year, month, day] = [
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
    ]
    const utc = new Date(Date.UTC(year, month - 1, day))
    if (
      utc.getUTCFullYear() === year &&
      utc.getUTCMonth() === month - 1 &&
      utc.getUTCDate() === day
    ) {
      return { year, month, day }
    }
  }
  throw new Error('Dates must be real calendar dates written YYYY-MM-DD.')
}

function formatDate(utcMs: number) {
  return new Date(utcMs).toISOString().slice(0, 10)
}

/** New York's offset from UTC at an instant, in milliseconds. */
function newYorkOffsetMs(instantMs: number) {
  const parts = Object.fromEntries(
    newYorkClock
      .formatToParts(new Date(instantMs))
      .map((part) => [part.type, Number(part.value)])
  )
  const wallClockAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  )
  return wallClockAsUtc - instantMs
}

/**
 * The instant it is 00:00 in New York on `date`. The clocks change at
 * 02:00 there, so midnight always exists once.
 */
export function newYorkMidnight(date: string) {
  const { year, month, day } = parseDate(date)
  const midnightAsUtc = Date.UTC(year, month - 1, day)
  const guess = midnightAsUtc - newYorkOffsetMs(midnightAsUtc)
  return new Date(midnightAsUtc - newYorkOffsetMs(guess))
}

/**
 * The date of the payment at `index` (0-based). Weekly steps by seven
 * calendar days; monthly keeps the first date's day, clamped to the end
 * of shorter months (31 January, 28 February, 31 March).
 */
export function plannedDate(plan: StoredPlan, index: number) {
  const { year, month, day } = parseDate(plan.firstDate)
  if (plan.frequency !== 'monthly') {
    return formatDate(Date.UTC(year, month - 1, day) + index * 7 * DAY_MS)
  }
  const monthIndex = month - 1 + index
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
  return formatDate(Date.UTC(year, monthIndex, Math.min(day, lastDay)))
}

export function plannedInstant(plan: StoredPlan, index: number) {
  return newYorkMidnight(plannedDate(plan, index))
}

/** The number of payments a plan makes; the intent's `max_executions`. */
export function countPlannedPayments(plan: CalendarPlan) {
  parseDate(plan.firstDate)
  if (plan.frequency === 'once') {
    if (plan.endDate !== null && plan.endDate !== plan.firstDate) {
      throw new Error('A one-off payment has no end date.')
    }
    return 1
  }
  if (plan.endDate === null) {
    throw new Error('A recurring schedule needs an end date.')
  }
  parseDate(plan.endDate)
  if (plan.endDate < plan.firstDate) {
    throw new Error('The end date must not be before the first payment date.')
  }

  // Dates written YYYY-MM-DD compare in calendar order as strings.
  let count = 0
  while (plannedDate(plan, count) <= plan.endDate) {
    count += 1
    if (count > MAX_PLANNED_PAYMENTS) {
      throw new Error(
        `A schedule can make at most ${MAX_PLANNED_PAYMENTS} payments.`
      )
    }
  }
  return count
}

function plannedInstants(plan: CalendarPlan, count: number) {
  return Array.from({ length: count }, (_, index) =>
    plannedInstant(plan, index)
  )
}

/** Whole ledgers that close within `ms` even at `seconds` per ledger. */
function ledgersWithin(ms: number, seconds: number) {
  return Math.floor(ms / 1000 / seconds)
}

/** The interval a plan's dates need: the ledgers that close within its
 * shortest gap even at the slowest close time; 0 for a single payment. */
function planIntervalLedgers(instants: Date[]) {
  if (instants.length < 2) return 0
  let shortestGapMs = Number.POSITIVE_INFINITY
  for (let index = 1; index < instants.length; index += 1) {
    shortestGapMs = Math.min(
      shortestGapMs,
      instants[index].getTime() - instants[index - 1].getTime()
    )
  }
  return ledgersWithin(shortestGapMs, SLOWEST_CLOSE_SECONDS)
}

/**
 * Projects a calendar plan to the intent to sign, from the latest ledger.
 * Throws when the plan is invalid or its first date is not in the future.
 */
export function projectSchedule(
  plan: CalendarPlan,
  clock: LedgerClockReading
): ScheduleProjection {
  const maxExecutions = countPlannedPayments(plan)
  const instants = plannedInstants(plan, maxExecutions)
  const now = clock.closeTime.getTime()
  if (instants[0].getTime() <= now) {
    throw new Error('The first payment date must be in the future.')
  }

  const startLedger =
    clock.ledger +
    ledgersWithin(instants[0].getTime() - now, SLOWEST_CLOSE_SECONDS)

  const intervalLedgers = planIntervalLedgers(instants)

  const last = instants[instants.length - 1].getTime()
  const endLedger =
    clock.ledger +
    Math.ceil(
      (last + END_GRACE_SECONDS * 1000 - now) / 1000 / FASTEST_CLOSE_SECONDS
    )

  return { startLedger, intervalLedgers, maxExecutions, endLedger, instants }
}

/**
 * Checks a plan sent beside a scheduled intent against that intent, read
 * at a ledger at or after the one the plan was projected from. Returns
 * null when the plan fits, otherwise the reason it does not.
 *
 * The plan decides when the relayer releases each child, so it must not
 * be able to hold a child past the window, nor promise a date the chain
 * cannot meet, nor be moved off the dates the intent was projected from:
 * the count must equal `max_executions` and the interval the one its dates
 * need (as `projectSchedule` derives it), each child must come due by its
 * date at the slowest close time, the first date must follow that by at
 * most `PLAN_START_SLACK_SECONDS`, and the window must stay open to the
 * last date at the fastest.
 */
export function checkScheduleAgainstPlan(
  plan: CalendarPlan,
  intent: IntentWindow,
  clock: LedgerClockReading
): string | null {
  let count: number
  try {
    count = countPlannedPayments(plan)
  } catch (error) {
    return error instanceof Error ? error.message : 'The plan is invalid.'
  }
  if (count !== intent.maxExecutions) {
    return `The plan makes ${count} payments; the intent allows ${intent.maxExecutions}.`
  }

  const now = clock.closeTime.getTime()
  const instants = plannedInstants(plan, count)
  const interval = planIntervalLedgers(instants)
  if (intent.intervalLedgers !== interval) {
    return `The intent's payments are ${intent.intervalLedgers} ledgers apart; the plan's dates need ${interval}.`
  }
  for (let index = 0; index < instants.length; index += 1) {
    const due = intent.startLedger + index * intent.intervalLedgers
    const latestArrival =
      now + Math.max(0, due - clock.ledger) * SLOWEST_CLOSE_SECONDS * 1000
    if (latestArrival > instants[index].getTime()) {
      return `Payment ${index + 1} may come due on chain after its planned date.`
    }
  }
  const firstArrival =
    now +
    Math.max(0, intent.startLedger - clock.ledger) *
      SLOWEST_CLOSE_SECONDS *
      1000
  if (instants[0].getTime() - firstArrival > PLAN_START_SLACK_SECONDS * 1000) {
    return 'Payment 1 is planned more than 12 hours after it comes due on chain.'
  }

  const earliestClose =
    now + (intent.endLedger - clock.ledger) * FASTEST_CLOSE_SECONDS * 1000
  if (earliestClose < instants[instants.length - 1].getTime()) {
    return 'The intent window may close before the last planned payment.'
  }
  return null
}
