import { describe, expect, it } from 'vitest'

import {
  monthCoverWarning,
  newYorkMonthEnd,
} from '@/features/payments/month-cover'
import type { UpcomingOccurrence, UpcomingView } from '@/lib/payments/upcoming'

const USDC = 'CUSDC'
const XLM = 'CXLM'
/** Dec 22, 2026, 10:00 in New York (EST, UTC-5). */
const NOW = new Date('2026-12-22T15:00:00.000Z')
/** Jan 1, 2027, 00:00 in New York. */
const MONTH_END = '2027-01-01T05:00:00.000Z'

function occurrence(
  overrides: Partial<UpcomingOccurrence> = {}
): UpcomingOccurrence {
  return {
    paymentId: 'p1',
    sequence: 1,
    at: '2026-12-28T05:00:00.000Z',
    estimated: false,
    overdue: false,
    asset: USDC,
    amount: '600',
    destination: 'GDEST',
    queued: true,
    ...overrides,
  }
}

function view(occurrences: UpcomingOccurrence[]): UpcomingView {
  return {
    asOf: { ledger: 1, closeTime: NOW.toISOString() },
    schedules: [],
    occurrences,
    committed: [],
  }
}

const WARNING =
  "After this payment, scheduled USDC payments due this month won't be covered."

function warn(
  overrides: Partial<Parameters<typeof monthCoverWarning>[0]> = {}
) {
  return monthCoverWarning({
    amount: 400n,
    asset: USDC,
    balance: 1000n,
    now: NOW,
    symbol: 'USDC',
    upcoming: view([occurrence()]),
    ...overrides,
  })
}

describe('newYorkMonthEnd', () => {
  it('is 00:00 New York on the first of next month', () => {
    expect(newYorkMonthEnd(NOW).toISOString()).toBe(MONTH_END)
  })

  it('reads the month in New York, not in UTC', () => {
    // Dec 1, 03:00 UTC is still Nov 30, 22:00 in New York.
    expect(
      newYorkMonthEnd(new Date('2026-12-01T03:00:00.000Z')).toISOString()
    ).toBe('2026-12-01T05:00:00.000Z')
  })

  it('follows daylight saving time', () => {
    // Mar 2027 ends in EDT (UTC-4).
    expect(
      newYorkMonthEnd(new Date('2027-03-15T12:00:00.000Z')).toISOString()
    ).toBe('2027-04-01T04:00:00.000Z')
  })
})

describe('monthCoverWarning', () => {
  it('stays quiet when the balance after equals what is due: covered', () => {
    expect(warn()).toBeNull()
  })

  it('warns when the balance after is one unit short', () => {
    expect(warn({ balance: 999n })).toBe(WARNING)
  })

  it('counts a payment due one instant before the month ends', () => {
    const lastInstant = new Date(Date.parse(MONTH_END) - 1).toISOString()
    expect(
      warn({ upcoming: view([occurrence({ at: lastInstant, amount: '601' })]) })
    ).toBe(WARNING)
  })

  it('leaves out a payment due when the next month starts', () => {
    expect(
      warn({ upcoming: view([occurrence({ at: MONTH_END, amount: '601' })]) })
    ).toBeNull()
  })

  it('counts an overdue payment, still to be paid', () => {
    expect(
      warn({
        upcoming: view([
          occurrence(),
          occurrence({
            paymentId: 'p2',
            at: '2026-12-20T05:00:00.000Z',
            overdue: true,
            amount: '1',
          }),
        ]),
      })
    ).toBe(WARNING)
  })

  it('leaves out a payment no relayer job will make (not queued)', () => {
    expect(
      warn({ upcoming: view([occurrence({ amount: '601', queued: false })]) })
    ).toBeNull()
  })

  it("leaves out another token's payments", () => {
    expect(
      warn({ upcoming: view([occurrence({ amount: '601', asset: XLM })]) })
    ).toBeNull()
  })

  it('never warns without the upcoming data: loading, retrying or failed', () => {
    expect(warn({ balance: 0n, upcoming: null })).toBeNull()
  })

  it('never warns while the balance is unknown or nothing is typed', () => {
    expect(warn({ balance: null })).toBeNull()
    expect(warn({ amount: null, balance: 0n })).toBeNull()
  })

  it('never warns when nothing is due this month', () => {
    expect(warn({ balance: 0n, upcoming: view([]) })).toBeNull()
  })
})
