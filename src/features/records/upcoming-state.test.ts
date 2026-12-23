import { describe, expect, it } from 'vitest'

import {
  amountLabel,
  cancelWarning,
  committedFor,
  countLabel,
  dateColumnWidth,
  flagLowBalance,
  matchesSearch,
  occurrencePaymentText,
  queueWording,
  scheduleFrequencyText,
  scheduleNote,
  shortfalls,
  upcomingCards,
  upcomingDate,
  upcomingStatus,
  upcomingTime,
} from '@/features/records/upcoming-state'
import type {
  UpcomingOccurrence,
  UpcomingSchedule,
  UpcomingView,
} from '@/lib/payments/upcoming'

const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const KOFI = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const ONE = 10_000_000n

function occurrence(
  day: string,
  amount: bigint,
  overrides: Partial<UpcomingOccurrence> = {}
): UpcomingOccurrence {
  return {
    paymentId: 'weekly',
    sequence: 1,
    at: `${day}T05:00:00.000Z`,
    estimated: false,
    overdue: false,
    asset: USDC,
    amount: (amount * ONE).toString(),
    destination: KOFI,
    queued: true,
    ...overrides,
  }
}

// The mockup's 30 days: four weekly 350.00, one 2,400.00 on Dec 15, one
// 1,500.00 on Jan 1, against 1,850.00 available.
const MOCKUP = [
  occurrence('2026-12-05', 350n),
  occurrence('2026-12-12', 350n),
  occurrence('2026-12-15', 2400n, { paymentId: 'deferred' }),
  occurrence('2026-12-19', 350n),
  occurrence('2026-12-26', 350n),
  occurrence('2027-01-01', 1500n, { paymentId: 'retainer' }),
]

function schedule(overrides: Partial<UpcomingSchedule> = {}): UpcomingSchedule {
  return {
    paymentId: 'weekly',
    intentId: 'cd'.repeat(32),
    kind: 'recurring',
    asset: USDC,
    amount: (350n * ONE).toString(),
    destination: KOFI,
    reference: null,
    plan: { frequency: 'weekly', firstDate: '2026-11-07' },
    executionCount: 4,
    maxExecutions: 11,
    intervalLedgers: 109_963,
    startLedger: 100,
    endLedger: 2_000_000,
    queued: true,
    notServed: false,
    truncated: false,
    next: { sequence: 5, at: '2026-12-05T05:00:00.000Z', estimated: false },
    ...overrides,
  }
}

describe('flagLowBalance', () => {
  it('flags the mockup from Dec 15 on, where the running total passes 1,850.00', () => {
    const flags = flagLowBalance(MOCKUP, { [USDC]: 1850n * ONE }).map(
      (row) => row.lowBalance
    )
    expect(flags).toEqual([false, false, true, true, true, true])
  })

  it('does not flag a running total exactly at the balance', () => {
    const rows = flagLowBalance(
      [occurrence('2026-12-05', 350n), occurrence('2026-12-12', 350n)],
      { [USDC]: 700n * ONE }
    )
    expect(rows.map((row) => row.lowBalance)).toEqual([false, false])
  })

  it('flags one unit above the balance', () => {
    const rows = flagLowBalance([occurrence('2026-12-05', 350n)], {
      [USDC]: 350n * ONE - 1n,
    })
    expect(rows[0].lowBalance).toBe(true)
  })

  it('keeps a running total per token', () => {
    const rows = flagLowBalance(
      [
        occurrence('2026-12-05', 350n),
        occurrence('2026-12-06', 100n, { asset: XLM }),
      ],
      { [USDC]: 400n * ONE, [XLM]: 50n * ONE }
    )
    expect(rows.map((row) => row.lowBalance)).toEqual([false, true])
  })

  it('leaves out a payment nothing will pay', () => {
    const rows = flagLowBalance(
      [
        occurrence('2026-12-05', 2400n, { queued: false }),
        occurrence('2026-12-12', 350n),
      ],
      { [USDC]: 1850n * ONE }
    )
    expect(rows.map((row) => row.lowBalance)).toEqual([false, false])
  })

  it('flags nothing against a balance it could not read', () => {
    const rows = flagLowBalance(MOCKUP, { [USDC]: null })
    expect(rows.some((row) => row.lowBalance)).toBe(false)
  })
})

describe('shortfalls', () => {
  it('finds the mockup banner: 3,450.00 USDC needed', () => {
    expect(
      shortfalls([{ asset: USDC, amount: (5300n * ONE).toString() }], {
        [USDC]: 1850n * ONE,
        [XLM]: 10n * ONE,
      })
    ).toEqual([
      {
        asset: USDC,
        committed: 5300n * ONE,
        available: 1850n * ONE,
        needed: 3450n * ONE,
      },
    ])
  })

  it('raises nothing when the balance covers exactly what is committed', () => {
    expect(
      shortfalls([{ asset: USDC, amount: (1850n * ONE).toString() }], {
        [USDC]: 1850n * ONE,
      })
    ).toEqual([])
  })

  it('raises nothing on a token with nothing committed or an unread balance', () => {
    expect(
      shortfalls([{ asset: USDC, amount: (5300n * ONE).toString() }], {
        [USDC]: null,
      })
    ).toEqual([])
    expect(shortfalls([], { [XLM]: 0n })).toEqual([])
  })
})

describe('committedFor', () => {
  it("reads one token's committed total, 0.00 when nothing is", () => {
    const committed = [{ asset: USDC, amount: (5300n * ONE).toString() }]
    expect(committedFor(committed, USDC)).toBe(5300n * ONE)
    expect(committedFor(committed, XLM)).toBe(0n)
  })
})

describe('upcomingCards', () => {
  const view: UpcomingView = {
    asOf: { ledger: 1, closeTime: '2026-12-01T00:00:00.000Z' },
    schedules: [
      schedule({
        paymentId: 'retainer',
        plan: { frequency: 'monthly', firstDate: '2027-01-01' },
        next: { sequence: 1, at: '2027-01-01T05:00:00.000Z', estimated: false },
      }),
      schedule({
        paymentId: 'deferred',
        kind: 'deferred',
        maxExecutions: 1,
        executionCount: 0,
        plan: { frequency: 'once', firstDate: '2026-12-15' },
        next: { sequence: 1, at: '2026-12-15T05:00:00.000Z', estimated: false },
      }),
      schedule(),
    ],
    occurrences: MOCKUP,
    committed: [],
  }

  it('splits one-off and recurring schedules, each by next date', () => {
    const cards = upcomingCards(view)
    expect(cards.deferred.map((row) => row.paymentId)).toEqual(['deferred'])
    expect(cards.schedules.map((row) => row.paymentId)).toEqual([
      'weekly',
      'retainer',
    ])
  })

  it('lists the next 30 days of recurring schedules only', () => {
    expect(
      upcomingCards(view).nextOccurrences.map((row) => row.paymentId)
    ).toEqual(['weekly', 'weekly', 'weekly', 'weekly', 'retainer'])
  })
})

describe('labels', () => {
  it('writes a schedule as the mockup: every week, paid so far', () => {
    expect(scheduleFrequencyText(schedule())).toBe('Every week · 4 of 11 paid')
    expect(
      scheduleFrequencyText(
        schedule({ plan: { frequency: 'monthly', firstDate: '2027-01-01' } })
      )
    ).toBe('Every month · 4 of 11 paid')
  })

  it('estimates the period of a schedule without a calendar plan', () => {
    // 120,960 ledgers at 5 s is 7 days.
    expect(
      scheduleFrequencyText(schedule({ plan: null, intervalLedgers: 120_960 }))
    ).toBe('Every ≈7 days · 4 of 11 paid')
  })

  it('numbers each payment of the next 30 days', () => {
    expect(
      occurrencePaymentText(occurrence('2026-12-05', 350n, { sequence: 5 }), {
        plan: { frequency: 'weekly', firstDate: '2026-11-07' },
        maxExecutions: 11,
      })
    ).toBe('Weekly · 5 of 11')
    expect(
      occurrencePaymentText(occurrence('2026-12-05', 350n, { sequence: 2 }), {
        plan: null,
        maxExecutions: 3,
      })
    ).toBe('Recurring · 2 of 3')
  })

  it('writes a planned date in New York, and marks an estimate', () => {
    expect(upcomingDate('2027-01-01T05:00:00.000Z', false)).toBe('Jan 1')
    expect(upcomingDate('2027-01-01T05:00:00.000Z', true)).toBe('≈ Jan 1')
    expect(
      upcomingDate('2027-01-01T05:00:00.000Z', false, { year: true })
    ).toBe('Jan 1, 2027')
  })

  it('counts each card as the mockup', () => {
    expect(countLabel('deferred', 1)).toBe('1 scheduled')
    expect(countLabel('schedules', 2)).toBe('2 active')
    expect(countLabel('next', 1)).toBe('1 payment')
    expect(countLabel('next', 5)).toBe('5 payments')
  })
})

describe('upcomingStatus', () => {
  it('reads a queued payment as Scheduled', () => {
    expect(upcomingStatus({ queued: true, overdue: false })).toEqual({
      label: 'Scheduled',
      tone: 'neutral',
    })
  })

  it('reads an overdue payment the relayer still retries as Overdue', () => {
    expect(upcomingStatus({ queued: true, overdue: true })).toEqual({
      label: 'Overdue',
      tone: 'warning',
    })
  })

  it('reads a payment no relayer job will pay as Not queued', () => {
    expect(upcomingStatus({ queued: false, overdue: true })).toEqual({
      label: 'Not queued',
      tone: 'warning',
    })
  })
})

describe('matchesSearch', () => {
  it('matches a case-insensitive part of any field', () => {
    expect(matchesSearch(['Kofi Mensah', 'GAK3…2YMU', null], 'mens')).toBe(true)
    expect(matchesSearch(['Kofi Mensah', 'GAK3…2YMU'], '2ymu')).toBe(true)
  })

  it('matches everything on an empty search, nothing on a miss', () => {
    expect(matchesSearch(['Kofi'], '  ')).toBe(true)
    expect(matchesSearch(['Kofi', null], 'léa')).toBe(false)
  })
})

describe('cancelWarning', () => {
  it('states what a cancelled deferred payment will not pay', () => {
    expect(
      cancelWarning({
        kind: 'deferred',
        name: 'Atlas Hosting',
        amount: '2,400.00 USDC',
        date: 'Dec 15, 2026',
      })
    ).toBe('Atlas Hosting will not receive 2,400.00 USDC on Dec 15, 2026.')
  })

  it('states what is left of a cancelled schedule', () => {
    expect(
      cancelWarning({
        kind: 'recurring',
        name: 'Kofi Mensah',
        amount: '350.00 USDC',
        schedule: schedule({ executionCount: 4, maxExecutions: 11 }),
      })
    ).toBe(
      'All remaining payments to Kofi Mensah will be cancelled: 350.00 USDC every week, 7 left.'
    )
  })
})

describe('amountLabel', () => {
  it('cuts to the cent and names the token', () => {
    expect(
      amountLabel((2400n * ONE + 5n).toString(), {
        symbol: 'USDC',
        decimals: 7,
      })
    ).toBe('2,400.00 USDC')
  })

  it('states base units for a token it cannot scale', () => {
    expect(amountLabel('42', null)).toBe('42 base units')
  })
})

describe('upcomingTime', () => {
  it('reads the time in New York, where planned payments are sent', () => {
    expect(upcomingTime('2027-01-01T05:00:00.000Z')).toBe('00:00 ET')
  })

  it('reads summer time too', () => {
    expect(upcomingTime('2027-07-01T04:00:00.000Z')).toBe('00:00 ET')
  })
})

describe('dateColumnWidth', () => {
  it("keeps the mockup's 72 px for dates of this year", () => {
    expect(dateColumnWidth(['Dec 22', '≈ Dec 28'])).toBe(72)
  })

  it('makes room when a date carries its year', () => {
    expect(dateColumnWidth(['Dec 22', '≈ Jan 15, 2027'])).toBe(112)
  })
})

describe('queueWording', () => {
  it('queues a schedule with saved dates at once, at the planned time', () => {
    expect(
      queueWording({ frequency: 'weekly', firstDate: '2026-12-28' })
    ).toEqual({
      warning: null,
      success: 'The relayer sends it at the planned time.',
    })
  })

  it('warns first that a schedule without saved dates is paid as soon as the network allows', () => {
    expect(queueWording(null)).toEqual({
      warning:
        'This schedule has no saved dates: the relayer will send each payment as soon as the network allows, which can be a few days before the dates shown.',
      success: 'The relayer sends each payment as soon as the network allows.',
    })
  })
})

describe('scheduleNote', () => {
  it('says nothing of a schedule the relayer serves in full', () => {
    expect(scheduleNote(schedule(), 7)).toBeNull()
  })

  it('says the relayer does not pay a schedule it does not serve', () => {
    expect(scheduleNote(schedule({ notServed: true }), 3)).toBe(
      "Not paid by this app's relayer"
    )
  })

  it('says how many payments are listed when the list is cut', () => {
    expect(scheduleNote(schedule({ truncated: true }), 520)).toBe(
      'Only the first 520 payments are listed'
    )
  })

  it('says both when both hold', () => {
    expect(
      scheduleNote(schedule({ notServed: true, truncated: true }), 520)
    ).toBe(
      "Not paid by this app's relayer · Only the first 520 payments are listed"
    )
  })
})
