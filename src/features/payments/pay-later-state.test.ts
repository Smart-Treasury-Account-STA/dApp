import { describe, expect, it } from 'vitest'

import {
  buildPlan,
  earliestPlanDate,
  formatPlanDate,
  frequencyLabel,
  planSummary,
} from '@/features/payments/pay-later-state'

// 2026-12-22 00:00 in New York (EST, UTC-5).
const NY_MIDNIGHT_DEC_22 = Date.parse('2026-12-22T05:00:00Z')

describe('earliestPlanDate', () => {
  it('is tomorrow in New York', () => {
    expect(earliestPlanDate(new Date('2026-12-22T15:00:00Z'))).toBe(
      '2026-12-23'
    )
  })

  it('reads the day in New York, not in UTC', () => {
    // 02:00 UTC on the 23rd is still the 22nd, 21:00, in New York.
    expect(earliestPlanDate(new Date('2026-12-23T02:00:00Z'))).toBe(
      '2026-12-23'
    )
  })

  it('skips a midnight less than 15 minutes away', () => {
    const lead = 15 * 60_000
    // 23:45 exactly: tomorrow's midnight is 15 minutes away, still allowed.
    expect(earliestPlanDate(new Date(NY_MIDNIGHT_DEC_22 - lead))).toBe(
      '2026-12-22'
    )
    // One second later it is too close: the day after.
    expect(earliestPlanDate(new Date(NY_MIDNIGHT_DEC_22 - lead + 1000))).toBe(
      '2026-12-23'
    )
  })
})

describe('buildPlan', () => {
  it('makes a scheduled payment a one-off with no end date', () => {
    expect(
      buildPlan({
        kind: 'scheduled',
        frequency: 'monthly',
        firstDate: '2027-01-15',
        endDate: '2027-06-01',
      })
    ).toEqual({ frequency: 'once', firstDate: '2027-01-15', endDate: null })
  })

  it('keeps the frequency and the end date of a recurring payment', () => {
    expect(
      buildPlan({
        kind: 'recurring',
        frequency: 'weekly',
        firstDate: '2027-01-01',
        endDate: '2027-12-01',
      })
    ).toEqual({
      frequency: 'weekly',
      firstDate: '2027-01-01',
      endDate: '2027-12-01',
    })
  })
})

describe('planSummary', () => {
  const now = new Date('2026-12-22T15:00:00Z')
  const units = 1_500_0000000n // 1,500.00 with 7 decimals

  it('counts the mockup monthly schedule: 12 payments, last on Dec 1', () => {
    expect(
      planSummary({
        plan: {
          frequency: 'monthly',
          firstDate: '2027-01-01',
          endDate: '2027-12-01',
        },
        amount: units,
        now,
      })
    ).toEqual({
      ok: true,
      count: 12,
      lastDate: '2027-12-01',
      total: 18_000_0000000n,
    })
  })

  it('counts the mockup weekly schedule: 48 payments, last on Nov 26', () => {
    expect(
      planSummary({
        plan: {
          frequency: 'weekly',
          firstDate: '2027-01-01',
          endDate: '2027-12-01',
        },
        amount: units,
        now,
      })
    ).toEqual({
      ok: true,
      count: 48,
      lastDate: '2027-11-26',
      total: 72_000_0000000n,
    })
  })

  it('includes an end date that falls on a payment date', () => {
    const summary = planSummary({
      plan: {
        frequency: 'weekly',
        firstDate: '2027-01-01',
        endDate: '2027-01-15',
      },
      amount: null,
      now,
    })
    expect(summary).toEqual({
      ok: true,
      count: 3,
      lastDate: '2027-01-15',
      total: null,
    })
  })

  it('clamps a monthly payment on the 31st to the end of shorter months', () => {
    const summary = planSummary({
      plan: {
        frequency: 'monthly',
        firstDate: '2027-01-31',
        endDate: '2027-02-28',
      },
      amount: null,
      now,
    })
    expect(summary).toEqual({
      ok: true,
      count: 2,
      lastDate: '2027-02-28',
      total: null,
    })
  })

  it('makes a scheduled payment one payment on its date', () => {
    expect(
      planSummary({
        plan: { frequency: 'once', firstDate: '2027-01-15', endDate: null },
        amount: units,
        now,
      })
    ).toEqual({ ok: true, count: 1, lastDate: '2027-01-15', total: units })
  })

  it('asks for the date of a scheduled payment', () => {
    expect(
      planSummary({
        plan: { frequency: 'once', firstDate: '', endDate: null },
        amount: units,
        now,
      })
    ).toEqual({
      ok: false,
      field: 'firstDate',
      reason: 'Choose the payment date.',
    })
  })

  it('asks for the first date of a recurring payment', () => {
    expect(
      planSummary({
        plan: { frequency: 'weekly', firstDate: '', endDate: '2027-02-01' },
        amount: units,
        now,
      })
    ).toEqual({
      ok: false,
      field: 'firstDate',
      reason: 'Choose the first payment date.',
    })
  })

  it('refuses a date before the earliest one, naming it', () => {
    expect(
      planSummary({
        plan: { frequency: 'once', firstDate: '2026-12-22', endDate: null },
        amount: units,
        now,
      })
    ).toEqual({
      ok: false,
      field: 'firstDate',
      reason:
        'Choose Dec 23, 2026 or later: payments are sent at 00:00 New York time.',
    })
  })

  it('accepts the earliest date itself', () => {
    expect(
      planSummary({
        plan: { frequency: 'once', firstDate: '2026-12-23', endDate: null },
        amount: null,
        now,
      })
    ).toMatchObject({ ok: true, count: 1 })
  })

  it('refuses a date that is not a calendar date', () => {
    expect(
      planSummary({
        plan: { frequency: 'once', firstDate: '2027-02-30', endDate: null },
        amount: null,
        now,
      })
    ).toEqual({ ok: false, field: 'firstDate', reason: 'Choose a valid date.' })
  })

  it('asks for the end date of a recurring payment', () => {
    expect(
      planSummary({
        plan: { frequency: 'monthly', firstDate: '2027-01-01', endDate: null },
        amount: null,
        now,
      })
    ).toEqual({ ok: false, field: 'endDate', reason: 'Choose the end date.' })
  })

  it('refuses an end date before the first payment', () => {
    expect(
      planSummary({
        plan: {
          frequency: 'monthly',
          firstDate: '2027-03-01',
          endDate: '2027-02-28',
        },
        amount: null,
        now,
      })
    ).toEqual({
      ok: false,
      field: 'endDate',
      reason: 'The end date must not be before the first payment.',
    })
  })

  it('refuses a recurring payment that would pay only once', () => {
    expect(
      planSummary({
        plan: {
          frequency: 'weekly',
          firstDate: '2027-01-01',
          endDate: '2027-01-07',
        },
        amount: null,
        now,
      })
    ).toEqual({
      ok: false,
      field: 'endDate',
      reason:
        'This makes a single payment. Choose a later end date, or use Scheduled payment.',
    })
  })

  it('refuses more payments than a schedule can make', () => {
    expect(
      planSummary({
        plan: {
          frequency: 'weekly',
          firstDate: '2027-01-01',
          endDate: '2037-12-31',
        },
        amount: null,
        now,
      })
    ).toEqual({
      ok: false,
      field: 'endDate',
      reason: 'A schedule can make at most 520 payments.',
    })
  })
})

describe('formatPlanDate', () => {
  it('writes a calendar date as the mockup does, whatever the time zone', () => {
    expect(formatPlanDate('2027-01-01')).toBe('Jan 1, 2027')
    expect(formatPlanDate('2027-12-31')).toBe('Dec 31, 2027')
  })
})

describe('frequencyLabel', () => {
  it('names each frequency as the Summary does', () => {
    expect(frequencyLabel('weekly')).toBe('Every week')
    expect(frequencyLabel('monthly')).toBe('Every month')
  })
})
