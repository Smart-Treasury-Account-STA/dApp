import { describe, expect, it } from 'vitest'

import {
  END_GRACE_SECONDS,
  FASTEST_CLOSE_SECONDS,
  SLOWEST_CLOSE_SECONDS,
  checkScheduleAgainstPlan,
  countPlannedPayments,
  newYorkMidnight,
  plannedDate,
  plannedInstant,
  projectSchedule,
} from '@/lib/calendarSchedule'
import type { CalendarPlan, LedgerClockReading } from '@/lib/calendarSchedule'

const CLOCK: LedgerClockReading = {
  ledger: 1_000,
  closeTime: new Date('2027-01-01T00:00:00Z'),
}

/** When ledger `target` closes if every ledger from the clock on takes
 * `seconds`. */
function arrival(target: number, seconds: number, clock = CLOCK) {
  return clock.closeTime.getTime() + (target - clock.ledger) * seconds * 1000
}

describe('newYorkMidnight', () => {
  it('is 05:00 UTC in winter and 04:00 UTC in summer', () => {
    expect(newYorkMidnight('2027-01-04').toISOString()).toBe(
      '2027-01-04T05:00:00.000Z'
    )
    expect(newYorkMidnight('2027-07-05').toISOString()).toBe(
      '2027-07-05T04:00:00.000Z'
    )
  })

  it('uses the offset in force at midnight on the days the clocks change', () => {
    // 2027-03-14 and 2027-11-07: the change happens at 02:00, after midnight.
    expect(newYorkMidnight('2027-03-14').toISOString()).toBe(
      '2027-03-14T05:00:00.000Z'
    )
    expect(newYorkMidnight('2027-03-15').toISOString()).toBe(
      '2027-03-15T04:00:00.000Z'
    )
    expect(newYorkMidnight('2027-11-07').toISOString()).toBe(
      '2027-11-07T04:00:00.000Z'
    )
    expect(newYorkMidnight('2027-11-08').toISOString()).toBe(
      '2027-11-08T05:00:00.000Z'
    )
  })

  it.each(['2027-02-30', '2027-13-01', '27-01-01', '2027-1-1', ''])(
    'refuses %j',
    (value) => {
      expect(() => newYorkMidnight(value)).toThrow(
        'Dates must be real calendar dates written YYYY-MM-DD.'
      )
    }
  )
})

describe('plannedDate', () => {
  it('steps weekly by seven calendar days', () => {
    const plan = { frequency: 'weekly' as const, firstDate: '2027-12-27' }
    expect([0, 1, 2].map((index) => plannedDate(plan, index))).toEqual([
      '2027-12-27',
      '2028-01-03',
      '2028-01-10',
    ])
  })

  it('clamps a monthly day 29 to 31 to the end of shorter months, from the original day', () => {
    const plan = { frequency: 'monthly' as const, firstDate: '2027-01-31' }
    expect([0, 1, 2, 3].map((index) => plannedDate(plan, index))).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ])
    expect(
      plannedDate({ frequency: 'monthly', firstDate: '2027-12-29' }, 2)
    ).toBe('2028-02-29')
  })

  it('places each payment at 00:00 New York', () => {
    const plan = { frequency: 'weekly' as const, firstDate: '2027-03-08' }
    expect(plannedInstant(plan, 0).toISOString()).toBe(
      '2027-03-08T05:00:00.000Z'
    )
    expect(plannedInstant(plan, 1).toISOString()).toBe(
      '2027-03-15T04:00:00.000Z'
    )
  })
})

describe('countPlannedPayments', () => {
  it('counts one payment for a one-off', () => {
    expect(
      countPlannedPayments({
        frequency: 'once',
        firstDate: '2027-01-04',
        endDate: null,
      })
    ).toBe(1)
  })

  it('includes the end date when a payment falls on it', () => {
    const weekly = { frequency: 'weekly' as const, firstDate: '2027-01-04' }
    expect(countPlannedPayments({ ...weekly, endDate: '2027-01-25' })).toBe(4)
    expect(countPlannedPayments({ ...weekly, endDate: '2027-01-24' })).toBe(3)
    expect(countPlannedPayments({ ...weekly, endDate: '2027-01-04' })).toBe(1)

    const monthly = { frequency: 'monthly' as const, firstDate: '2027-01-31' }
    expect(countPlannedPayments({ ...monthly, endDate: '2027-04-30' })).toBe(4)
    expect(countPlannedPayments({ ...monthly, endDate: '2027-04-29' })).toBe(3)
  })

  it('refuses an end date before the first date', () => {
    expect(() =>
      countPlannedPayments({
        frequency: 'weekly',
        firstDate: '2027-01-04',
        endDate: '2027-01-03',
      })
    ).toThrow('The end date must not be before the first payment date.')
  })

  it('refuses a recurring plan without an end date, and a one-off with another date', () => {
    expect(() =>
      countPlannedPayments({
        frequency: 'monthly',
        firstDate: '2027-01-04',
        endDate: null,
      })
    ).toThrow('A recurring schedule needs an end date.')
    expect(() =>
      countPlannedPayments({
        frequency: 'once',
        firstDate: '2027-01-04',
        endDate: '2027-01-05',
      })
    ).toThrow('A one-off payment has no end date.')
  })

  it('caps the number of payments', () => {
    const weekly = { frequency: 'weekly' as const, firstDate: '2027-01-04' }
    // 520 weekly payments: 2027-01-04 + 519 weeks.
    expect(countPlannedPayments({ ...weekly, endDate: '2036-12-15' })).toBe(520)
    expect(() =>
      countPlannedPayments({ ...weekly, endDate: '2036-12-22' })
    ).toThrow('A schedule can make at most 520 payments.')
  })
})

describe('projectSchedule', () => {
  const weekly: CalendarPlan = {
    frequency: 'weekly',
    firstDate: '2027-03-01',
    endDate: '2027-03-22',
  }

  it('maps a calendar plan to one intent', () => {
    const projection = projectSchedule(weekly, CLOCK)
    expect(projection.maxExecutions).toBe(4)
    expect(projection.instants.map((instant) => instant.toISOString())).toEqual(
      [
        '2027-03-01T05:00:00.000Z',
        '2027-03-08T05:00:00.000Z',
        '2027-03-15T04:00:00.000Z',
        '2027-03-22T04:00:00.000Z',
      ]
    )
    // The shortest gap is the week the clocks spring forward: 7 d - 1 h.
    expect(projection.intervalLedgers).toBe(
      Math.floor((7 * 86_400 - 3_600) / SLOWEST_CLOSE_SECONDS)
    )
  })

  it.each([
    ['the slowest close time', SLOWEST_CLOSE_SECONDS],
    ['the measured close time', 5],
    ['the fastest close time', FASTEST_CLOSE_SECONDS],
  ])(
    'makes every child due before its date and keeps the window open past the last date plus grace, at %s',
    (_label, seconds) => {
      for (const plan of [
        weekly,
        {
          frequency: 'monthly',
          firstDate: '2027-01-31',
          endDate: '2027-12-31',
        },
        { frequency: 'once', firstDate: '2027-06-15', endDate: null },
      ] satisfies CalendarPlan[]) {
        const projection = projectSchedule(plan, CLOCK)
        projection.instants.forEach((instant, index) => {
          const due =
            projection.startLedger + index * projection.intervalLedgers
          expect(arrival(due, seconds)).toBeLessThanOrEqual(instant.getTime())
        })
        const last = projection.instants[projection.instants.length - 1]
        expect(arrival(projection.endLedger, seconds)).toBeGreaterThanOrEqual(
          last.getTime() + END_GRACE_SECONDS * 1000
        )
      }
    }
  )

  it('gives a one-off no interval', () => {
    const projection = projectSchedule(
      { frequency: 'once', firstDate: '2027-01-04', endDate: null },
      CLOCK
    )
    expect(projection.intervalLedgers).toBe(0)
    expect(projection.maxExecutions).toBe(1)
  })

  it('refuses a first payment that is not after the latest ledger', () => {
    // 2027-01-01 00:00 New York is 05:00 UTC.
    const atFirst = {
      ledger: 1_000,
      closeTime: new Date('2027-01-01T05:00:00Z'),
    }
    const plan: CalendarPlan = {
      frequency: 'once',
      firstDate: '2027-01-01',
      endDate: null,
    }
    expect(() => projectSchedule(plan, atFirst)).toThrow(
      'The first payment date must be in the future.'
    )
    const justBefore = {
      ledger: 1_000,
      closeTime: new Date('2027-01-01T04:59:59Z'),
    }
    expect(projectSchedule(plan, justBefore).startLedger).toBe(1_000)
  })
})

describe('checkScheduleAgainstPlan', () => {
  const plan: CalendarPlan = {
    frequency: 'weekly',
    firstDate: '2027-03-01',
    endDate: '2027-03-22',
  }
  const projection = projectSchedule(plan, CLOCK)
  const intent = {
    startLedger: projection.startLedger,
    intervalLedgers: projection.intervalLedgers,
    maxExecutions: projection.maxExecutions,
    endLedger: projection.endLedger,
  }
  // Read later, at a ledger that closed 5 s apart as measured.
  const later = {
    ledger: CLOCK.ledger + 720,
    closeTime: new Date(CLOCK.closeTime.getTime() + 720 * 5_000),
  }

  it('accepts the intent the plan projects to, read from a later ledger', () => {
    expect(checkScheduleAgainstPlan(plan, intent, later)).toBeNull()
  })

  it('refuses a plan whose count differs from max_executions', () => {
    expect(
      checkScheduleAgainstPlan(plan, { ...intent, maxExecutions: 5 }, later)
    ).toBe('The plan makes 4 payments; the intent allows 5.')
  })

  it('refuses an intent whose window closes before the last date', () => {
    const last = projection.instants[3].getTime()
    const tooEarly =
      later.ledger +
      Math.floor(
        (last - later.closeTime.getTime()) / 1000 / FASTEST_CLOSE_SECONDS
      ) -
      1
    expect(
      checkScheduleAgainstPlan(plan, { ...intent, endLedger: tooEarly }, later)
    ).toBe('The intent window may close before the last planned payment.')
  })

  it('refuses an intent whose child may come due after its date', () => {
    expect(
      checkScheduleAgainstPlan(
        plan,
        { ...intent, startLedger: intent.startLedger + 20_000 },
        later
      )
    ).toBe('Payment 1 may come due on chain after its planned date.')
  })

  it('refuses an invalid plan with its own message', () => {
    expect(
      checkScheduleAgainstPlan(
        { ...plan, endDate: '2027-02-01' },
        intent,
        later
      )
    ).toBe('The end date must not be before the first payment date.')
  })
})

describe('checkScheduleAgainstPlan: the plan is pinned to its intent', () => {
  // Read at the projection clock, then landing minutes later on ledgers
  // that closed 5 s apart, and 2.5 s apart (the fastest).
  const readings = (clock: LedgerClockReading) => [
    clock,
    {
      ledger: clock.ledger + 120,
      closeTime: new Date(clock.closeTime.getTime() + 120 * 5_000),
    },
    {
      ledger: clock.ledger + 360,
      closeTime: new Date(clock.closeTime.getTime() + 360 * 2_500),
    },
  ]
  const intentOf = (projection: ReturnType<typeof projectSchedule>) => ({
    startLedger: projection.startLedger,
    intervalLedgers: projection.intervalLedgers,
    maxExecutions: projection.maxExecutions,
    endLedger: projection.endLedger,
  })
  const plans: [string, CalendarPlan][] = [
    [
      'a one-off',
      { frequency: 'once', firstDate: '2027-01-20', endDate: null },
    ],
    [
      'a weekly plan across the spring DST change',
      { frequency: 'weekly', firstDate: '2027-03-01', endDate: '2027-03-29' },
    ],
    [
      'a monthly plan over 12 months',
      { frequency: 'monthly', firstDate: '2027-01-31', endDate: '2027-12-31' },
    ],
  ]

  it.each(plans)(
    'accepts %s as projected, read then and minutes later',
    (_, plan) => {
      const intent = intentOf(projectSchedule(plan, CLOCK))
      for (const reading of readings(CLOCK)) {
        expect(checkScheduleAgainstPlan(plan, intent, reading)).toBeNull()
      }
    }
  )

  const movedADay: CalendarPlan[] = [
    { frequency: 'once', firstDate: '2027-01-21', endDate: null },
    { frequency: 'weekly', firstDate: '2027-03-02', endDate: '2027-03-30' },
    { frequency: 'monthly', firstDate: '2027-02-01', endDate: '2028-01-01' },
  ]

  it.each(plans.map(([name, plan], index) => [name, plan, movedADay[index]]))(
    'refuses %s moved a day later, read then and minutes later',
    (_, plan, moved) => {
      const intent = intentOf(projectSchedule(plan, CLOCK))
      for (const reading of readings(CLOCK)) {
        expect(checkScheduleAgainstPlan(moved, intent, reading)).toBe(
          'Payment 1 is planned more than 12 hours after it comes due on chain.'
        )
      }
    }
  )

  it('accepts the first date at the end of the slack, and refuses it a second later', () => {
    const plan: CalendarPlan = {
      frequency: 'once',
      firstDate: '2027-01-20',
      endDate: null,
    }
    const intent = intentOf(projectSchedule(plan, CLOCK))
    const firstDate = newYorkMidnight('2027-01-20').getTime()
    const startArrival = arrival(intent.startLedger, SLOWEST_CLOSE_SECONDS)
    const slack = 12 * 3_600_000
    // Read on a clock whose ledger arrival leaves exactly the slack.
    const atEdge = {
      ledger: CLOCK.ledger,
      closeTime: new Date(
        CLOCK.closeTime.getTime() + (firstDate - slack - startArrival)
      ),
    }
    expect(checkScheduleAgainstPlan(plan, intent, atEdge)).toBeNull()
    const pastEdge = {
      ledger: CLOCK.ledger,
      closeTime: new Date(atEdge.closeTime.getTime() - 1_000),
    }
    expect(checkScheduleAgainstPlan(plan, intent, pastEdge)).toBe(
      'Payment 1 is planned more than 12 hours after it comes due on chain.'
    )
  })

  it("refuses an intent whose interval is not the plan's", () => {
    const plan: CalendarPlan = {
      frequency: 'weekly',
      firstDate: '2027-03-01',
      endDate: '2027-03-29',
    }
    const projection = projectSchedule(plan, CLOCK)
    expect(
      checkScheduleAgainstPlan(
        plan,
        {
          ...intentOf(projection),
          intervalLedgers: projection.intervalLedgers - 1,
        },
        CLOCK
      )
    ).toBe(
      `The intent's payments are ${projection.intervalLedgers - 1} ledgers apart; the plan's dates need ${projection.intervalLedgers}.`
    )
  })
})
