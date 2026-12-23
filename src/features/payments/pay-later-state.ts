import {
  MAX_PLANNED_PAYMENTS,
  countPlannedPayments,
  newYorkMidnight,
  plannedDate,
} from '@/lib/calendarSchedule'
import type { CalendarPlan } from '@/lib/calendarSchedule'

/**
 * The calendar side of "Scheduled payment" and "Recurring payment", as
 * `NewPaymentScheduled.dc.html` and `NewPaymentRecurring.dc.html`: dates
 * are calendar days at 00:00 New York time, written `YYYY-MM-DD` as a
 * native date input gives them, and never turned into a local `Date`.
 * The occurrences themselves are `@/lib/calendarSchedule`'s, the same the
 * server checks the plan with.
 */

export type LaterKind = 'scheduled' | 'recurring'
export type RecurringFrequency = 'weekly' | 'monthly'

/**
 * The least time between now and the first payment's midnight. The plan
 * is checked again by the server once the wallet has signed, against the
 * chain's clock: a midnight that passed meanwhile would have the plan
 * refused after the signature. The server accepts an envelope that expires
 * within 15 minutes, so 15 minutes covers the whole signing.
 */
export const MIN_LEAD_MS = 15 * 60_000

const DAY_MS = 86_400_000

const newYorkDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const planDateFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})

function utcOf(date: string) {
  const [year, month, day] = date.split('-').map(Number)
  return Date.UTC(year, month - 1, day)
}

function addDays(date: string, days: number) {
  return new Date(utcOf(date) + days * DAY_MS).toISOString().slice(0, 10)
}

/** The first date a payment can be planned on: the next New York midnight
 * at least `MIN_LEAD_MS` away, so tomorrow most of the day. */
export function earliestPlanDate(now: Date): string {
  let candidate = newYorkDate.format(now)
  while (newYorkMidnight(candidate).getTime() - now.getTime() < MIN_LEAD_MS) {
    candidate = addDays(candidate, 1)
  }
  return candidate
}

/** The plan the form describes: a one-off for a scheduled payment, the
 * frequency and the inclusive end date for a recurring one. */
export function buildPlan({
  kind,
  frequency,
  firstDate,
  endDate,
}: {
  kind: LaterKind
  frequency: RecurringFrequency
  firstDate: string
  endDate: string
}): CalendarPlan {
  return kind === 'scheduled'
    ? { frequency: 'once', firstDate, endDate: null }
    : { frequency, firstDate, endDate: endDate === '' ? null : endDate }
}

export type PlanSummary =
  | {
      ok: true
      count: number
      lastDate: string
      /** `amount` × the count, or null while no amount is typed. */
      total: bigint | null
    }
  | { ok: false; field: 'firstDate' | 'endDate'; reason: string }

function isCalendarDate(date: string) {
  try {
    newYorkMidnight(date)
    return true
  } catch {
    return false
  }
}

/**
 * What the Summary shows for a plan (the number of payments, the last
 * date, the total), or the first reason the plan cannot be signed, by
 * the field that holds it.
 */
export function planSummary({
  plan,
  amount,
  now,
}: {
  plan: CalendarPlan
  amount: bigint | null
  now: Date
}): PlanSummary {
  const recurring = plan.frequency !== 'once'
  if (plan.firstDate === '') {
    return {
      ok: false,
      field: 'firstDate',
      reason: recurring
        ? 'Choose the first payment date.'
        : 'Choose the payment date.',
    }
  }
  if (!isCalendarDate(plan.firstDate)) {
    return { ok: false, field: 'firstDate', reason: 'Choose a valid date.' }
  }
  const earliest = earliestPlanDate(now)
  // YYYY-MM-DD dates compare in calendar order as strings.
  if (plan.firstDate < earliest) {
    return {
      ok: false,
      field: 'firstDate',
      reason: `Choose ${formatPlanDate(earliest)} or later: payments are sent at 00:00 New York time.`,
    }
  }

  if (recurring) {
    if (plan.endDate === null || plan.endDate === '') {
      return { ok: false, field: 'endDate', reason: 'Choose the end date.' }
    }
    if (!isCalendarDate(plan.endDate)) {
      return { ok: false, field: 'endDate', reason: 'Choose a valid date.' }
    }
    if (plan.endDate < plan.firstDate) {
      return {
        ok: false,
        field: 'endDate',
        reason: 'The end date must not be before the first payment.',
      }
    }
  }

  let count: number
  try {
    count = countPlannedPayments(plan)
  } catch {
    return {
      ok: false,
      field: 'endDate',
      reason: `A schedule can make at most ${MAX_PLANNED_PAYMENTS} payments.`,
    }
  }
  if (recurring && count < 2) {
    return {
      ok: false,
      field: 'endDate',
      reason:
        'This makes a single payment. Choose a later end date, or use Scheduled payment.',
    }
  }
  return {
    ok: true,
    count,
    lastDate: plannedDate(plan, count - 1),
    total: amount === null ? null : amount * BigInt(count),
  }
}

/** A calendar date as the mockup writes it: "Jan 1, 2027". */
export function formatPlanDate(date: string): string {
  return planDateFormat.format(new Date(utcOf(date)))
}

export function frequencyLabel(frequency: RecurringFrequency): string {
  return frequency === 'weekly' ? 'Every week' : 'Every month'
}
