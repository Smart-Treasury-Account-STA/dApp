import { describe, expect, it } from 'vitest'

import {
  CHANGE_TITLES,
  activityRow,
  activityStatus,
  distinctListings,
  searchActivity,
} from '@/features/records/activity-state'
import type { ActivityContext } from '@/features/records/activity-state'
import { shortAddress } from '@/lib/display'
import type { ActivityListing } from '@/lib/payments/store'

const TREASURY = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const KOFI = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const LEA = 'GBFOESUTANPJZVQUZVKC5YCS4FB6AE5SX2R3JEDRK5JHKR22JXV4VNIV'
const HASH = 'ab'.repeat(32)
const ONE = 10_000_000n

const context: ActivityContext = {
  nameOf: (address) => (address === KOFI ? 'Kofi Mensah' : null),
  unitOf: (asset) => (asset === USDC ? { symbol: 'USDC', decimals: 7 } : null),
  currentLedger: 1_000,
  timeOfLedger: (ledger) =>
    new Date(Date.parse('2026-12-22T12:00:00Z') + (ledger - 1_000) * 5_000),
  timeZone: 'UTC',
}

function listing(overrides: Partial<ActivityListing> = {}): ActivityListing {
  return {
    id: 'row',
    smartAccountId: TREASURY,
    kind: 'payment',
    paymentId: 'order',
    childSequence: null,
    status: 'validated',
    action: null,
    asset: USDC,
    amount: (1200n * ONE).toString(),
    counterparty: KOFI,
    txHash: HASH,
    ledger: 900,
    occurredAt: '2026-12-15T14:05:00.000Z',
    effectiveLedger: null,
    detail: null,
    eventId: null,
    payment: {
      kind: 'transfer',
      reference: 'Invoice NW-2290',
      recipientCount: 1,
      intentId: null,
      maxExecutions: null,
      planFrequency: null,
      planFirstDate: null,
      startLedger: null,
    },
    ...overrides,
  }
}

describe('activityRow: payments', () => {
  it('writes a single payment with its reference, as the mockup', () => {
    expect(activityRow(listing(), context)).toEqual({
      id: 'row',
      date: 'Dec 15',
      time: '14:05',
      title: 'Payment to Kofi Mensah',
      sub: 'Single payment · Invoice NW-2290 · GAK3…2YMU',
      amount: { text: '−1,200.00 USDC', tone: 'out' },
      status: { label: 'Validated', tone: 'success' },
      txHash: HASH,
    })
  })

  it('leaves out a reference nobody sent', () => {
    expect(
      activityRow(
        listing({
          counterparty: LEA,
          payment: { ...listing().payment!, reference: null },
        }),
        context
      )
    ).toMatchObject({
      title: 'Payment to GBFO…VNIV',
      sub: 'Single payment · GBFO…VNIV',
    })
  })

  it('writes a split payment with its count of recipients', () => {
    expect(
      activityRow(
        listing({
          payment: {
            kind: 'split',
            reference: 'November contributor bonus',
            recipientCount: 4,
            intentId: null,
            maxExecutions: null,
            planFrequency: null,
            planFirstDate: null,
            startLedger: null,
          },
        }),
        context
      )
    ).toMatchObject({
      title: 'Split payment',
      sub: '4 recipients · November contributor bonus',
    })
  })

  it('writes a child of a recurring schedule with its number', () => {
    expect(
      activityRow(
        listing({
          childSequence: 3,
          amount: (350n * ONE).toString(),
          payment: {
            kind: 'recurring',
            reference: null,
            recipientCount: 1,
            intentId: HASH,
            maxExecutions: 11,
            planFrequency: 'weekly',
            planFirstDate: null,
            startLedger: null,
          },
        }),
        context
      )
    ).toMatchObject({
      title: 'Payment to Kofi Mensah',
      sub: 'Recurring · weekly · 3 of 11 · GAK3…2YMU',
      amount: { text: '−350.00 USDC', tone: 'out' },
    })
  })

  it('writes a failed payment with the reason, its amount muted', () => {
    expect(
      activityRow(
        listing({
          status: 'failed',
          detail: 'Insufficient balance',
          payment: { ...listing().payment!, reference: null },
        }),
        context
      )
    ).toMatchObject({
      sub: 'Single payment · Insufficient balance · GAK3…2YMU',
      amount: { text: '−1,200.00 USDC', tone: 'plain' },
      status: { label: 'Failed', tone: 'danger' },
    })
  })

  it('writes a missed schedule in warning tone, with what was not paid', () => {
    expect(
      activityRow(
        listing({
          status: 'missed',
          amount: null,
          detail: '2 of 11 not paid',
          payment: {
            kind: 'recurring',
            reference: null,
            recipientCount: 1,
            intentId: HASH,
            maxExecutions: 11,
            planFrequency: 'monthly',
            planFirstDate: null,
            startLedger: null,
          },
        }),
        context
      )
    ).toMatchObject({
      sub: 'Recurring · monthly · 2 of 11 not paid · GAK3…2YMU',
      amount: null,
      status: { label: 'Missed', tone: 'warning' },
    })
  })

  it('writes a cancelled schedule without an amount column', () => {
    expect(
      activityRow(
        listing({
          kind: 'cancellation',
          status: 'cancelled',
          amount: (2400n * ONE).toString(),
          payment: {
            kind: 'deferred',
            reference: null,
            recipientCount: 1,
            intentId: HASH,
            maxExecutions: 1,
            planFrequency: 'once',
            planFirstDate: null,
            startLedger: null,
          },
        }),
        context
      )
    ).toMatchObject({
      title: 'Scheduled payment cancelled',
      sub: 'Kofi Mensah · 2,400.00 USDC',
      amount: null,
      status: { label: 'Cancelled', tone: 'muted' },
    })
  })
})

describe('activityRow: deposits and changes', () => {
  it('writes a deposit as an inflow from its sender', () => {
    expect(
      activityRow(
        listing({
          kind: 'deposit',
          paymentId: null,
          counterparty: LEA,
          amount: (500n * ONE).toString(),
          payment: null,
        }),
        context
      )
    ).toMatchObject({
      title: 'Deposit',
      sub: 'From GBFO…VNIV',
      amount: { text: '+500.00 USDC', tone: 'in' },
    })
  })

  it('writes a beneficiary added with its name and address', () => {
    expect(
      activityRow(
        listing({
          kind: 'change',
          action: 'recipient_allowed',
          paymentId: null,
          asset: null,
          amount: null,
          payment: null,
        }),
        context
      )
    ).toMatchObject({
      title: 'Beneficiary added',
      sub: 'Kofi Mensah · GAK3…2YMU',
      amount: null,
      status: { label: 'Validated', tone: 'success' },
    })
  })

  it('writes a limit change with its token', () => {
    expect(
      activityRow(
        listing({
          kind: 'change',
          action: 'asset_rule_set',
          counterparty: USDC,
          paymentId: null,
          amount: null,
          payment: null,
        }),
        context
      )
    ).toMatchObject({ title: 'Limit changed', sub: 'USDC' })
  })

  it('reads a change that takes effect later as Scheduled, with its time', () => {
    expect(
      activityRow(
        listing({
          kind: 'change',
          action: 'guardian_removal_proposed',
          paymentId: null,
          amount: null,
          effectiveLedger: 1_720,
          payment: null,
        }),
        context
      )
    ).toMatchObject({
      title: 'Guardian removal proposed',
      sub: 'Kofi Mensah · takes effect Dec 22, 13:00',
      status: { label: 'Scheduled', tone: 'neutral' },
    })
  })

  it('reads a change whose effective ledger has passed as Validated', () => {
    expect(
      activityRow(
        listing({
          kind: 'change',
          action: 'guardian_removal_proposed',
          paymentId: null,
          amount: null,
          effectiveLedger: 1_000,
          payment: null,
        }),
        context
      ).status
    ).toEqual({ label: 'Validated', tone: 'success' })
  })

  it('names every change the indexer records', () => {
    for (const title of Object.values(CHANGE_TITLES)) {
      expect(title.length).toBeGreaterThan(0)
    }
  })

  it('still lists a change it does not know', () => {
    expect(
      activityRow(
        listing({
          kind: 'change',
          action: 'something_new',
          counterparty: null,
          detail: 'rule 2',
          paymentId: null,
          amount: null,
          payment: null,
        }),
        context
      )
    ).toMatchObject({ title: 'Treasury changed', sub: 'rule 2' })
  })
})

it('signs a pending payment as an outflow, as the mockup', () => {
  expect(activityRow(listing({ status: 'pending' }), context).amount).toEqual({
    text: '−1,200.00 USDC',
    tone: 'out',
  })
})

describe('activityStatus', () => {
  it('maps each stored status to its pill', () => {
    expect(activityStatus('pending')).toEqual({
      label: 'Pending',
      tone: 'info',
    })
    expect(activityStatus('validated')).toEqual({
      label: 'Validated',
      tone: 'success',
    })
    expect(activityStatus('failed')).toEqual({
      label: 'Failed',
      tone: 'danger',
    })
    expect(activityStatus('missed')).toEqual({
      label: 'Missed',
      tone: 'warning',
    })
    expect(activityStatus('cancelled')).toEqual({
      label: 'Cancelled',
      tone: 'muted',
    })
  })
})

describe('searchActivity', () => {
  const rows = [
    activityRow(listing({ id: 'a' }), context),
    activityRow(
      listing({
        id: 'b',
        kind: 'deposit',
        counterparty: LEA,
        payment: null,
      }),
      context
    ),
  ]

  it('searches the title and the sub, ignoring case', () => {
    expect(searchActivity(rows, 'nw-2290').map((row) => row.id)).toEqual(['a'])
    expect(searchActivity(rows, 'DEPOSIT').map((row) => row.id)).toEqual(['b'])
  })

  it('keeps every row on an empty search', () => {
    expect(searchActivity(rows, ' ')).toHaveLength(2)
  })
})

describe('activityRow: a cancelled payment names its planned date', () => {
  function cancelled(
    payment: Partial<NonNullable<ActivityListing['payment']>>
  ): ActivityListing {
    return listing({
      kind: 'cancellation',
      status: 'cancelled',
      amount: (2400n * ONE).toString(),
      payment: {
        kind: 'deferred',
        reference: null,
        recipientCount: 1,
        intentId: HASH,
        maxExecutions: 1,
        planFrequency: 'once',
        planFirstDate: null,
        startLedger: null,
        ...payment,
      },
    })
  }

  it('from its plan, as the mockup', () => {
    expect(
      activityRow(cancelled({ planFirstDate: '2026-12-28' }), context).sub
    ).toBe('Kofi Mensah · 2,400.00 USDC on Dec 28')
  })

  it('with the year when it is not the year of the row', () => {
    expect(
      activityRow(cancelled({ planFirstDate: '2027-01-15' }), context).sub
    ).toBe('Kofi Mensah · 2,400.00 USDC on Jan 15, 2027')
  })

  it('from its first ledger without a plan, marked as an estimate', () => {
    // Ledger 1,720 closes 720 × 5 s after ledger 1,000 (Dec 22, 12:00 UTC).
    expect(activityRow(cancelled({ startLedger: 1_720 }), context).sub).toBe(
      'Kofi Mensah · 2,400.00 USDC on ≈ Dec 22'
    )
  })

  it('says no date when the ledger time is unknown', () => {
    expect(
      activityRow(cancelled({ startLedger: 1_720 }), {
        ...context,
        timeOfLedger: () => null,
      }).sub
    ).toBe('Kofi Mensah · 2,400.00 USDC')
  })

  it('keeps a cancelled schedule to its amount each', () => {
    expect(
      activityRow(
        cancelled({
          kind: 'recurring',
          planFrequency: 'weekly',
          planFirstDate: '2026-12-01',
        }),
        context
      ).sub
    ).toBe('Kofi Mensah · 2,400.00 USDC each')
  })
})

describe('activityRow: a limit change names the new limit', () => {
  function limitChange(overrides: Partial<ActivityListing>): ActivityListing {
    return listing({
      kind: 'change',
      action: 'asset_rule_set',
      counterparty: USDC,
      asset: USDC,
      paymentId: null,
      payment: null,
      ...overrides,
    })
  }

  it('as the mockup writes it', () => {
    expect(
      activityRow(limitChange({ amount: (25_000n * ONE).toString() }), context)
        .sub
    ).toBe('USDC · 25,000.00 per payment')
  })

  it('with every digit of the limit', () => {
    expect(activityRow(limitChange({ amount: '1' }), context).sub).toBe(
      'USDC · 0.0000001 per payment'
    )
  })

  it('as turned off when the rule was disabled', () => {
    expect(
      activityRow(limitChange({ amount: null, detail: 'disabled' }), context)
        .sub
    ).toBe('USDC · Turned off')
  })

  it('as its token alone when the limit could not be read', () => {
    expect(activityRow(limitChange({ amount: null }), context).sub).toBe('USDC')
  })

  it('in base units for a token this app does not list', () => {
    expect(
      activityRow(
        limitChange({
          counterparty: TREASURY,
          asset: TREASURY,
          amount: '55000000',
        }),
        context
      ).sub
    ).toBe(`${shortAddress(TREASURY)} · 55000000 base units per payment`)
  })
})

describe('activityRow: a split whose details are unreadable', () => {
  const marked = listing({
    id: 'marked',
    kind: 'payment',
    paymentId: null,
    payment: null,
    amount: null,
    counterparty: null,
    detail: 'Paid through another contract · details unreadable',
    eventId: 'evt-1',
  })

  it('is shown, its detail as the subtitle and no amount', () => {
    expect(activityRow(marked, context)).toMatchObject({
      id: 'marked',
      title: 'Split payment',
      sub: 'Paid through another contract · details unreadable',
      amount: null,
      status: { label: 'Validated', tone: 'success' },
      txHash: HASH,
    })
  })
})

describe('distinctListings', () => {
  it('keeps the first of rows sharing an id, never merging by transaction', () => {
    const first = listing({ id: 'a' })
    const sameTx = listing({ id: 'b' })
    const again = listing({ id: 'a', status: 'failed' })
    expect(distinctListings([first, sameTx, again])).toEqual([first, sameTx])
  })
})
