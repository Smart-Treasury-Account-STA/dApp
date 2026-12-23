import { describe, expect, it } from 'vitest'

import type { OnChainIntent } from '@/lib/payments/chain'
import type { PaymentRecord } from '@/lib/payments/types'
import { UPCOMING_HORIZON_MS, buildUpcoming } from '@/lib/payments/upcoming'
import type { UpcomingInput } from '@/lib/payments/upcoming'
import type { RelayerJobRecord } from '@/lib/relayer/types'

const SA = 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ'
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const KOFI = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const AMA = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'

// 2026-12-01 05:00 UTC is 00:00 in New York.
const NOW = Date.parse('2026-12-01T05:00:00.000Z')
const CLOCK = { ledger: 1_000_000, closeTime: new Date(NOW) }

let nextId = 0
function order(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  nextId += 1
  return {
    id: `00000000-0000-4000-8000-${String(nextId).padStart(12, '0')}`,
    smartAccountId: SA,
    kind: 'recurring',
    asset: USDC,
    recipients: [{ address: KOFI, amount: '3500000000' }],
    amount: '3500000000',
    reference: 'Design retainer',
    intentId: String(nextId).padStart(64, '0'),
    nonce: null,
    startLedger: null,
    endLedger: null,
    intervalLedgers: null,
    maxExecutions: null,
    plan: null,
    status: 'validated',
    createdTxHash: null,
    validUntil: null,
    createdBy: null,
    cancelledAt: null,
    cancelTxHash: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

function intent(overrides: Partial<OnChainIntent> = {}): OnChainIntent {
  return {
    asset: USDC,
    destination: KOFI,
    amount: 3_500_000_000n,
    start_ledger: 990_000,
    end_ledger: 2_000_000,
    interval_ledgers: 120_960,
    max_executions: 4,
    execution_count: 0,
    cancelled: false,
    ...overrides,
  }
}

const QUEUED = { status: 'ready' } as RelayerJobRecord

function build(
  entries: {
    order: PaymentRecord
    intent?: OnChainIntent
    job?: RelayerJobRecord | null
  }[],
  overrides: Partial<UpcomingInput> = {}
) {
  return buildUpcoming({
    orders: entries.map((entry) => entry.order),
    intents: new Map(
      entries.flatMap((entry) =>
        entry.intent ? [[entry.order.intentId!, entry.intent] as const] : []
      )
    ),
    jobs: new Map(
      entries.map((entry) => [
        entry.order.intentId!,
        entry.job === undefined ? QUEUED : entry.job,
      ])
    ),
    clock: CLOCK,
    now: NOW,
    isCreator: true,
    minIntervalLedgers: 720,
    ...overrides,
  })
}

describe('buildUpcoming', () => {
  it("lists a weekly plan's unpaid children at their planned 00:00 New York", () => {
    const view = build([
      {
        order: order({
          plan: { frequency: 'weekly', firstDate: '2026-11-24' },
        }),
        intent: intent({ execution_count: 1 }),
      },
    ])
    expect(view.occurrences.map((o) => [o.sequence, o.at, o.overdue])).toEqual([
      [2, '2026-12-01T05:00:00.000Z', true],
      [3, '2026-12-08T05:00:00.000Z', false],
      [4, '2026-12-15T05:00:00.000Z', false],
    ])
    expect(view.occurrences.every((o) => !o.estimated)).toBe(true)
    expect(view.schedules[0]).toMatchObject({
      executionCount: 1,
      maxExecutions: 4,
      next: { sequence: 2, at: '2026-12-01T05:00:00.000Z', estimated: false },
    })
  })

  it("names each schedule's intent, public on chain, so Cancel and Queue need no lookup", () => {
    const entry = { order: order(), intent: intent() }
    const view = build([entry])
    expect(view.schedules[0].intentId).toBe(entry.order.intentId)
  })

  it('estimates the dates of a schedule without a plan from the ledger clock', () => {
    const view = build([
      {
        order: order({ kind: 'deferred' }),
        intent: intent({
          start_ledger: 1_017_280,
          interval_ledgers: 0,
          max_executions: 1,
        }),
      },
    ])
    expect(view.occurrences).toEqual([
      expect.objectContaining({
        sequence: 1,
        // 17,280 ledgers at 5 s: one day.
        at: '2026-12-02T05:00:00.000Z',
        estimated: true,
        overdue: false,
      }),
    ])
  })

  it('includes a child due exactly at the horizon, and not one a millisecond later', () => {
    const plan = { frequency: 'once' as const, firstDate: '2026-12-31' }
    const atHorizon = Date.parse('2026-12-31T05:00:00.000Z')
    const single = { max_executions: 1, interval_ledgers: 0 }
    expect(
      build([{ order: order({ plan }), intent: intent(single) }], {
        now: atHorizon - UPCOMING_HORIZON_MS,
      }).occurrences
    ).toHaveLength(1)
    expect(
      build([{ order: order({ plan }), intent: intent(single) }], {
        now: atHorizon - UPCOMING_HORIZON_MS - 1,
      }).occurrences
    ).toHaveLength(0)
  })

  it("matches the mockup's committed total: 4 × 350 + 2,400 + 1,500 USDC", () => {
    const weekly = { frequency: 'weekly' as const, firstDate: '2026-12-05' }
    const view = build(
      [
        {
          order: order({ plan: weekly }),
          intent: intent({ amount: 3_500_000_000n, max_executions: 12 }),
        },
        {
          order: order({
            plan: { frequency: 'once', firstDate: '2026-12-15' },
          }),
          intent: intent({
            amount: 24_000_000_000n,
            max_executions: 1,
            interval_ledgers: 0,
          }),
        },
        {
          order: order({
            plan: { frequency: 'once', firstDate: '2027-01-01' },
          }),
          intent: intent({
            amount: 15_000_000_000n,
            max_executions: 1,
            interval_ledgers: 0,
          }),
        },
        {
          order: order({
            asset: XLM,
            plan: { frequency: 'once', firstDate: '2027-03-01' },
          }),
          intent: intent({
            asset: XLM,
            max_executions: 1,
            interval_ledgers: 0,
          }),
        },
      ],
      // The horizon then ends at 2027-01-01 00:00 New York, the last date.
      { now: Date.parse('2026-12-02T05:00:00.000Z') }
    )
    expect(view.committed).toEqual([{ asset: USDC, amount: '53000000000' }])
  })

  it('lists an unqueued schedule as not queued and leaves it out of committed', () => {
    const view = build([
      {
        order: order({ plan: { frequency: 'once', firstDate: '2026-12-10' } }),
        intent: intent({ max_executions: 1, interval_ledgers: 0 }),
        job: null,
      },
      {
        order: order({ plan: { frequency: 'once', firstDate: '2026-12-11' } }),
        intent: intent({ max_executions: 1, interval_ledgers: 0 }),
        job: { status: 'blocked' } as RelayerJobRecord,
      },
    ])
    expect(view.occurrences.map((o) => o.queued)).toEqual([false, false])
    expect(view.schedules.map((s) => s.queued)).toEqual([false, false])
    expect(view.committed).toEqual([])
  })

  it('leaves out cancelled, fully paid, expired and unknown intents', () => {
    const view = build([
      { order: order(), intent: intent({ cancelled: true }) },
      { order: order(), intent: intent({ execution_count: 4 }) },
      { order: order(), intent: intent({ end_ledger: CLOCK.ledger - 1 }) },
      { order: order() },
      { order: order({ intentId: null, kind: 'transfer' }) },
    ])
    expect(view.schedules).toEqual([])
    expect(view.occurrences).toEqual([])
  })

  it('keeps the window open at its last ledger', () => {
    const view = build([
      { order: order(), intent: intent({ end_ledger: CLOCK.ledger }) },
    ])
    expect(view.schedules).toHaveLength(1)
  })

  it('gives references to the creator only', () => {
    const entries = [{ order: order(), intent: intent() }]
    expect(build(entries).schedules[0].reference).toBe('Design retainer')
    expect(
      build(entries, { isCreator: false }).schedules[0].reference
    ).toBeNull()
  })

  it('lists a planned child exactly 7 days overdue, and leaves out one the relayer will no longer pay', () => {
    const view = build([
      {
        // Child 1 was due 2026-11-24 00:00 New York, exactly 7 days ago.
        order: order({
          plan: { frequency: 'weekly', firstDate: '2026-11-24' },
        }),
        intent: intent(),
      },
    ])
    expect(view.occurrences.map((o) => o.sequence)).toEqual([1, 2, 3, 4])
    const later = build(
      [
        {
          order: order({
            plan: { frequency: 'weekly', firstDate: '2026-11-24' },
          }),
          intent: intent(),
        },
      ],
      { now: NOW + 1_000 }
    )
    expect(later.occurrences.map((o) => o.sequence)).toEqual([2, 3, 4])
    expect(later.schedules[0].next.sequence).toBe(2)
    expect(later.committed).toEqual([
      { asset: USDC, amount: String(3n * 3_500_000_000n) },
    ])
  })

  it("starts from the relayer's next child once it skipped one past its grace window", () => {
    const view = build([
      {
        order: order({
          plan: { frequency: 'weekly', firstDate: '2026-12-01' },
        }),
        // Child 1 paid, child 2 skipped: the chain counts one execution.
        intent: intent({ execution_count: 1 }),
        job: { status: 'ready', childSequence: 3 } as RelayerJobRecord,
      },
    ])
    expect(view.schedules[0].next.sequence).toBe(3)
    expect(view.occurrences.map((o) => o.sequence)).toEqual([3, 4])
  })

  it('leaves out a schedule whose last child the relayer skipped', () => {
    const view = build([
      {
        order: order({
          plan: { frequency: 'weekly', firstDate: '2026-12-01' },
        }),
        intent: intent({ execution_count: 3 }),
        job: { status: 'blocked', childSequence: 5 } as RelayerJobRecord,
      },
    ])
    expect(view.schedules).toEqual([])
    expect(view.occurrences).toEqual([])
  })

  it('lists overdue children first, then by date, across schedules', () => {
    const view = build([
      {
        order: order({ plan: { frequency: 'once', firstDate: '2026-12-03' } }),
        intent: intent({
          destination: AMA,
          max_executions: 1,
          interval_ledgers: 0,
        }),
      },
      {
        order: order({ plan: { frequency: 'once', firstDate: '2026-11-28' } }),
        intent: intent({ max_executions: 1, interval_ledgers: 0 }),
      },
    ])
    expect(view.occurrences.map((o) => [o.destination, o.overdue])).toEqual([
      [KOFI, true],
      [AMA, false],
    ])
  })
})

describe('buildUpcoming: bounded, and never hiding a live schedule', () => {
  // Due from the next ledger on, an hour (720 ledgers) apart: 520 children
  // fall within the 30-day horizon.
  const hourly = (maxExecutions: number, intervalLedgers = 720) =>
    intent({
      start_ledger: CLOCK.ledger + 1,
      end_ledger: CLOCK.ledger + 10_000_000,
      interval_ledgers: intervalLedgers,
      max_executions: maxExecutions,
    })

  it('lists all 520 payments due within the horizon, not truncated', () => {
    const view = build([{ order: order(), intent: hourly(520) }])
    expect(view.occurrences).toHaveLength(520)
    expect(view.occurrences.at(-1)?.sequence).toBe(520)
    expect(view.schedules[0]).toMatchObject({
      truncated: false,
      notServed: false,
    })
  })

  it('lists the first 520 of 521 payments due within the horizon, truncated', () => {
    const view = build([{ order: order(), intent: hourly(521) }])
    expect(view.occurrences).toHaveLength(520)
    expect(view.occurrences.at(-1)?.sequence).toBe(520)
    expect(view.schedules[0]).toMatchObject({
      maxExecutions: 521,
      truncated: true,
    })
  })

  it('lists a schedule allowing 2^32 - 1 payments, truncated, without walking them all', () => {
    const started = performance.now()
    const view = build([{ order: order(), intent: hourly(2 ** 32 - 1) }])
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(view.schedules).toHaveLength(1)
    expect(view.schedules[0]).toMatchObject({
      maxExecutions: 2 ** 32 - 1,
      truncated: true,
      notServed: false,
      next: { sequence: 1 },
    })
    expect(view.occurrences).toHaveLength(520)
  })

  it('is not truncated when the horizon, not the cap, ends the walk', () => {
    // A child every ~5.8 days (100,000 ledgers at 5 s).
    const view = build([
      { order: order(), intent: hourly(2 ** 32 - 1, 100_000) },
    ])
    expect(view.occurrences.map((o) => o.sequence)).toEqual([1, 2, 3, 4, 5, 6])
    expect(view.schedules[0].truncated).toBe(false)
  })

  it('lists a recurring schedule closer than the relayer allows as not served, interval 0 included', () => {
    const view = build([
      { order: order(), intent: hourly(3, 0), job: null },
      { order: order(), intent: hourly(3, 719), job: null },
    ])
    expect(view.schedules.map((row) => row.notServed)).toEqual([true, true])
    expect(view.occurrences).toHaveLength(6)
  })

  it('lists one with interval 0 and 2^32 - 1 payments, not served and truncated', () => {
    const view = build([
      { order: order(), intent: hourly(2 ** 32 - 1, 0), job: null },
    ])
    expect(view.schedules[0]).toMatchObject({
      notServed: true,
      truncated: true,
    })
    expect(view.occurrences).toHaveLength(520)
  })

  it('calls a schedule served while the relayer holds a live job for it: runs never re-check the interval', () => {
    const view = build([{ order: order(), intent: hourly(3, 0), job: QUEUED }])
    expect(view.schedules[0]).toMatchObject({ notServed: false, queued: true })
  })

  it('serves one at exactly the minimum interval, and a one-off with none', () => {
    const view = build([
      { order: order(), intent: hourly(3, 720), job: null },
      { order: order({ kind: 'deferred' }), intent: hourly(1, 0), job: null },
    ])
    expect(view.schedules.map((row) => row.notServed)).toEqual([false, false])
  })

  it("finds a long weekly plan's first payable child without the missed ones", () => {
    // 520 weekly payments from 2018-12-04. On 2026-12-01 00:00 New York the
    // child of 2026-11-24 (the 417th) is exactly at the end of its 7-day
    // grace, still payable; every one before it is missed.
    const plan = { frequency: 'weekly' as const, firstDate: '2018-12-04' }
    const view = build([
      {
        order: order({ plan }),
        intent: hourly(520, 120_960),
        job: null,
      },
    ])
    expect(view.schedules[0].next).toEqual({
      sequence: 417,
      at: '2026-11-24T05:00:00.000Z',
      estimated: false,
    })
  })
})
