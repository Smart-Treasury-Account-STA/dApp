import { newYorkMidnight } from '@/lib/calendarSchedule'
import type { UpcomingView } from '@/lib/payments/upcoming'

/**
 * The Summary's warning on a pay-now payment, as `NewPayment.dc.html`: the
 * payment would leave too little for the scheduled payments of the same
 * token due before the month ends, in New York time like every plan.
 * Only the queued ones count, as in Committed: a schedule no relayer job
 * runs will not be paid. Without the upcoming data (loading, retrying,
 * failed) or the balance, nothing is said: the warning never guesses.
 */

const newYorkMonth = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
})

/** 00:00 New York on the first day of the month after `now`'s. */
export function newYorkMonthEnd(now: Date): Date {
  const parts = Object.fromEntries(
    newYorkMonth.formatToParts(now).map((part) => [part.type, part.value])
  )
  const year = Number(parts.year)
  const month = Number(parts.month)
  const next =
    month === 12
      ? `${year + 1}-01-01`
      : `${year}-${String(month + 1).padStart(2, '0')}-01`
  return newYorkMidnight(next)
}

/** What the queued schedules of `asset` pay before the month ends,
 * overdue payments included. In base units. */
function dueThisMonth(upcoming: UpcomingView, asset: string, now: Date) {
  const end = newYorkMonthEnd(now).getTime()
  return upcoming.occurrences
    .filter(
      (row) => row.queued && row.asset === asset && Date.parse(row.at) < end
    )
    .reduce((sum, row) => sum + BigInt(row.amount), 0n)
}

export function monthCoverWarning({
  amount,
  asset,
  balance,
  now,
  symbol,
  upcoming,
}: {
  /** What this payment sends in total, in base units; null while empty. */
  amount: bigint | null
  asset: string
  /** The treasury's balance of `asset`; null while unknown. */
  balance: bigint | null
  now: Date
  symbol: string
  /** Null unless the upcoming read succeeded. */
  upcoming: UpcomingView | null
}): string | null {
  if (upcoming === null || balance === null || amount === null) return null
  const due = dueThisMonth(upcoming, asset, now)
  if (due === 0n || balance - amount >= due) return null
  return `After this payment, scheduled ${symbol} payments due this month won't be covered.`
}
