import { describe, expect, it } from 'vitest'

import { LEDGER_CLOSE_SECONDS } from '@/lib/constants'
import type { LedgerClock } from '@/lib/ledgerClock'
import type { ScheduledIntentRecord } from '@/lib/scheduledIntents'

import {
  cardFooterLine,
  footerPayment,
  formatFooterDate,
  nextPaymentJob,
} from './card-footer'
import type { FooterJob, FooterPayment } from './card-footer'

const pending = { status: 'pending' as const, data: undefined }
const failed = { status: 'error' as const, data: undefined }
function ok<T>(data: T) {
  return { status: 'success' as const, data }
}

const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const OTHER = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'
const TOKENS = [
  { symbol: 'USDC' as const, contractId: USDC },
  { symbol: 'XLM' as const, contractId: XLM },
]

const LEDGERS_PER_DAY = 86_400 / LEDGER_CLOSE_SECONDS
const NOW = new Date('2026-12-01T12:00:00Z')
/** Ledger 1,000,000 closed at `NOW`. */
const CLOCK: LedgerClock = {
  referenceLedger: 1_000_000,
  referenceCloseTime: NOW.getTime() / 1000,
}
/** Closes on Dec 5, 2026, 12:00 UTC. */
const DEC_5 = CLOCK.referenceLedger + 4 * LEDGERS_PER_DAY

function job(overrides: Partial<FooterJob> = {}): FooterJob {
  return {
    intentId: 'a'.repeat(64),
    nextDueLedger: DEC_5,
    status: 'scheduled',
    ...overrides,
  }
}

function intent(
  overrides: Partial<ScheduledIntentRecord> = {}
): ScheduledIntentRecord {
  return {
    intentId: 'a'.repeat(64),
    asset: USDC,
    destination: 'GDESTINATION',
    amount: 3_500_000_000n,
    startLedger: 1,
    endLedger: 2,
    maxExecutions: 1,
    executionCount: 0,
    policyVersion: 1,
    cancelled: false,
    unreadable: false,
    ...overrides,
  }
}

const ACTIVE = ok({ paused: false, frozen: false })
const USDC_350: FooterPayment = {
  kind: 'amount',
  units: 3_500_000_000n,
  decimals: 7,
  symbol: 'USDC',
}

function line(overrides: Partial<Parameters<typeof cardFooterLine>[0]> = {}) {
  return cardFooterLine({
    status: ACTIVE,
    jobs: ok([job()]),
    clock: ok(CLOCK),
    payment: USDC_350,
    now: NOW,
    timeZone: 'UTC',
    ...overrides,
  })
}

describe('nextPaymentJob', () => {
  it('picks the job due first', () => {
    const jobs = [
      job({ intentId: 'late', nextDueLedger: 300 }),
      job({ intentId: 'early', nextDueLedger: 100 }),
      job({ intentId: 'middle', nextDueLedger: 200 }),
    ]
    expect(nextPaymentJob(jobs)?.intentId).toBe('early')
  })

  it('counts scheduled, ready and executing jobs', () => {
    expect(nextPaymentJob([job({ status: 'scheduled' })])).not.toBeNull()
    expect(nextPaymentJob([job({ status: 'ready' })])).not.toBeNull()
    expect(nextPaymentJob([job({ status: 'executing' })])).not.toBeNull()
  })

  it('leaves out executed, blocked and failed jobs', () => {
    expect(
      nextPaymentJob([
        job({ status: 'executed', nextDueLedger: 1 }),
        job({ status: 'blocked', nextDueLedger: 2 }),
        job({ status: 'failed', nextDueLedger: 3 }),
      ])
    ).toBeNull()
  })

  it('puts a job with no due ledger first, as the relayer runs it', () => {
    const jobs = [
      job({ intentId: 'dated', nextDueLedger: 100 }),
      job({ intentId: 'undated', nextDueLedger: null }),
    ]
    expect(nextPaymentJob(jobs)?.intentId).toBe('undated')
  })

  it('keeps the first of two jobs due on the same ledger', () => {
    const jobs = [
      job({ intentId: 'first', nextDueLedger: 100 }),
      job({ intentId: 'second', nextDueLedger: 100 }),
    ]
    expect(nextPaymentJob(jobs)?.intentId).toBe('first')
  })

  it('finds none in an empty list', () => {
    expect(nextPaymentJob([])).toBeNull()
  })
})

describe('footerPayment', () => {
  const decimals = { [USDC]: ok(7), [XLM]: ok(7) }

  it("reads the intent's amount, with its token's symbol and decimals", () => {
    expect(footerPayment(ok(intent()), TOKENS, decimals)).toEqual(USDC_350)
  })

  it('waits for the intent', () => {
    expect(footerPayment(pending, TOKENS, decimals)).toEqual({
      kind: 'loading',
    })
  })

  it('gives no amount when the intent read failed', () => {
    expect(footerPayment(failed, TOKENS, decimals)).toEqual({
      kind: 'unknown',
    })
  })

  it('gives no amount for a token the app does not list', () => {
    expect(
      footerPayment(ok(intent({ asset: OTHER })), TOKENS, decimals)
    ).toEqual({ kind: 'unknown' })
  })

  it('gives no amount when the intent carries none', () => {
    expect(
      footerPayment(ok(intent({ amount: null })), TOKENS, decimals)
    ).toEqual({ kind: 'unknown' })
  })

  it('reports a cancelled intent', () => {
    expect(
      footerPayment(ok(intent({ cancelled: true })), TOKENS, decimals)
    ).toEqual({ kind: 'cancelled' })
  })

  it("waits for the token's decimals", () => {
    expect(
      footerPayment(ok(intent()), TOKENS, { [USDC]: pending, [XLM]: ok(7) })
    ).toEqual({ kind: 'loading' })
  })

  it('gives no amount when the decimals read failed', () => {
    expect(
      footerPayment(ok(intent()), TOKENS, { [USDC]: failed, [XLM]: ok(7) })
    ).toEqual({ kind: 'unknown' })
  })

  it('gives no amount when the decimals were never read', () => {
    expect(footerPayment(ok(intent()), TOKENS, {})).toEqual({
      kind: 'unknown',
    })
  })
})

describe('formatFooterDate', () => {
  it('prints the short month and the day in the current year', () => {
    expect(formatFooterDate(new Date('2026-12-05T12:00:00Z'), NOW, 'UTC')).toBe(
      'Dec 5'
    )
  })

  it('adds the year when it is not the current one', () => {
    expect(formatFooterDate(new Date('2027-01-02T12:00:00Z'), NOW, 'UTC')).toBe(
      'Jan 2, 2027'
    )
  })

  it('reads the day and the year in the time zone given', () => {
    const now = new Date('2026-12-31T10:00:00Z')
    const at = new Date('2026-12-31T16:00:00Z')
    expect(formatFooterDate(at, now, 'UTC')).toBe('Dec 31')
    expect(formatFooterDate(at, now, 'Asia/Tokyo')).toBe('Jan 1, 2027')
  })
})

describe('cardFooterLine', () => {
  it('prints the next payment with its date and amount', () => {
    expect(line()).toBe('Next payment · Dec 5 · 350.00 USDC')
  })

  it('cuts the amount to the cent', () => {
    expect(
      line({
        payment: {
          kind: 'amount',
          units: 123_456_789n,
          decimals: 7,
          symbol: 'XLM',
        },
      })
    ).toBe('Next payment · Dec 5 · 12.34 XLM')
  })

  it('says Frozen before anything else', () => {
    expect(line({ status: ok({ paused: true, frozen: true }) })).toBe('Frozen')
  })

  it('says Paused before any payment', () => {
    expect(line({ status: ok({ paused: true, frozen: false }) })).toBe('Paused')
  })

  it('says Frozen or Paused whatever the job read gave', () => {
    expect(
      line({ status: ok({ paused: false, frozen: true }), jobs: failed })
    ).toBe('Frozen')
    expect(
      line({ status: ok({ paused: true, frozen: false }), jobs: pending })
    ).toBe('Paused')
  })

  it('prints nothing while the status is unknown', () => {
    expect(line({ status: pending })).toBeNull()
    expect(line({ status: failed })).toBeNull()
  })

  it('prints nothing while the jobs are loading', () => {
    expect(line({ jobs: pending })).toBeNull()
  })

  it('prints nothing when the job read failed, never "No payments scheduled"', () => {
    expect(line({ jobs: failed })).toBeNull()
  })

  it('says no payments are scheduled when the job read found none', () => {
    expect(line({ jobs: ok([]) })).toBe('No payments scheduled')
  })

  it('says no payments are scheduled when every job is finished', () => {
    expect(
      line({
        jobs: ok([job({ status: 'executed' }), job({ status: 'blocked' })]),
      })
    ).toBe('No payments scheduled')
  })

  it('prints nothing when the only job left is a failed one to retry', () => {
    expect(
      line({
        jobs: ok([job({ status: 'executed' }), job({ status: 'failed' })]),
      })
    ).toBeNull()
  })

  it('prints the date alone when the amount is unknown', () => {
    expect(line({ payment: { kind: 'unknown' } })).toBe('Next payment · Dec 5')
  })

  it('prints nothing while the amount is loading', () => {
    expect(line({ payment: { kind: 'loading' } })).toBeNull()
  })

  it('prints nothing for a job whose intent is cancelled', () => {
    expect(line({ payment: { kind: 'cancelled' } })).toBeNull()
  })

  it('says a payment is scheduled when the job has no due ledger', () => {
    expect(line({ jobs: ok([job({ nextDueLedger: null })]) })).toBe(
      'Payment scheduled'
    )
  })

  it('needs no clock for a job with no due ledger', () => {
    expect(
      line({ jobs: ok([job({ nextDueLedger: null })]), clock: pending })
    ).toBe('Payment scheduled')
  })

  it('prints nothing for a cancelled intent with no due ledger', () => {
    expect(
      line({
        jobs: ok([job({ nextDueLedger: null })]),
        payment: { kind: 'cancelled' },
      })
    ).toBeNull()
  })

  it('prints nothing for a cancelled intent when the clock cannot be read', () => {
    expect(line({ clock: failed, payment: { kind: 'cancelled' } })).toBeNull()
  })

  it('waits for the intent before saying a payment is scheduled', () => {
    expect(
      line({
        jobs: ok([job({ nextDueLedger: null })]),
        payment: { kind: 'loading' },
      })
    ).toBeNull()
  })

  it('says a payment is scheduled even when its intent cannot be read', () => {
    expect(
      line({
        jobs: ok([job({ nextDueLedger: null })]),
        payment: { kind: 'unknown' },
      })
    ).toBe('Payment scheduled')
  })

  it('prints nothing while the ledger clock is loading', () => {
    expect(line({ clock: pending })).toBeNull()
  })

  it('says a payment is scheduled when the ledger clock cannot be read', () => {
    expect(line({ clock: failed })).toBe('Payment scheduled')
  })

  it('says a payment is scheduled when the clock has no reference', () => {
    expect(
      line({ clock: ok({ referenceLedger: 0, referenceCloseTime: 0 }) })
    ).toBe('Payment scheduled')
  })

  it('adds the year to a payment due in another year', () => {
    expect(
      line({
        jobs: ok([job({ nextDueLedger: DEC_5 + 31 * LEDGERS_PER_DAY })]),
        payment: { kind: 'unknown' },
      })
    ).toBe('Next payment · Jan 5, 2027')
  })

  it('names the job due first among several', () => {
    expect(
      line({
        jobs: ok([
          job({ nextDueLedger: DEC_5 + 2 * LEDGERS_PER_DAY }),
          job({ nextDueLedger: DEC_5 }),
          job({ nextDueLedger: DEC_5 - LEDGERS_PER_DAY, status: 'executed' }),
        ]),
        payment: { kind: 'unknown' },
      })
    ).toBe('Next payment · Dec 5')
  })
})
