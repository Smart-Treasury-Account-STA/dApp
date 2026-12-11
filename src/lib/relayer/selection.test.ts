import { describe, expect, it } from 'vitest'

import {
  expiredJobs,
  retryBackoffMs,
  selectRunnableJobs,
  stalledJobs,
} from '@/lib/relayer/selection'
import type { RelayerJobRecord } from '@/lib/relayer/types'

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const LEDGER = 5000
const A = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const B = 'CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
const C = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'

let nextId = 0
function job(overrides: Partial<RelayerJobRecord> = {}): RelayerJobRecord {
  nextId += 1
  return {
    smartAccountId: A,
    intentId: nextId.toString(16).padStart(64, '0'),
    childSequence: 1,
    startLedger: 1000,
    endLedger: 9000,
    maxExecutions: 5,
    executionCount: 0,
    status: 'ready',
    note: '',
    intervalLedgers: 0,
    nextDueLedger: 1000,
    consecutiveFailures: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

const options = { latestLedger: LEDGER, now: NOW, maxAutoAttempts: 8 }

describe('selectRunnableJobs — eligibility', () => {
  it('keeps a job that is due, in its window, and not held back', () => {
    const due = job()
    expect(selectRunnableJobs([due], options)).toEqual([due])
  })

  it.each([
    ['executed', { status: 'executed' as const }],
    ['blocked', { status: 'blocked' as const }],
    [
      'executing inside its lease',
      {
        status: 'executing' as const,
        updatedAt: new Date(NOW - 60_000).toISOString(),
      },
    ],
    ['at its execution limit', { executionCount: 5 }],
    ['before its window', { startLedger: LEDGER + 1 }],
    ['after its window', { endLedger: LEDGER - 1 }],
    ['before its next child is due', { nextDueLedger: LEDGER + 1 }],
    ['at the automatic attempt cap', { consecutiveFailures: 8 }],
    [
      'backing off after a failure',
      { nextAttemptAt: new Date(NOW + 1000).toISOString() },
    ],
  ])('drops a job %s', (_label, overrides) => {
    expect(selectRunnableJobs([job(overrides)], options)).toEqual([])
  })

  it('keeps a job whose backoff has passed, and one whose due ledger is unknown', () => {
    const retry = job({
      status: 'failed',
      consecutiveFailures: 3,
      nextAttemptAt: new Date(NOW - 1000).toISOString(),
    })
    const unknown = job({ nextDueLedger: null })
    expect(selectRunnableJobs([retry, unknown], options)).toHaveLength(2)
  })
})

describe('selectRunnableJobs — order', () => {
  it('takes the job that fell due first, unknown due ledgers before any, then the longest untouched', () => {
    const late = job({ smartAccountId: A, nextDueLedger: 4000 })
    const early = job({ smartAccountId: B, nextDueLedger: 2000 })
    const unknown = job({ smartAccountId: C, nextDueLedger: null })
    const sameDueOlder = job({
      smartAccountId: B,
      nextDueLedger: 4000,
      updatedAt: '2026-11-30T00:00:00.000Z',
    })

    const order = selectRunnableJobs(
      [late, early, unknown, sameDueOlder],
      options
    )

    expect(order.map((j) => j.intentId)).toEqual(
      [unknown, early, late, sameDueOlder].map((j) => j.intentId)
    )
  })

  it('does not let a job that keeps failing stay at the head of the queue', () => {
    // A failed retry bumps `updatedAt`; ordered by it descending, as before,
    // the failing job came first every run.
    const failing = job({
      status: 'failed',
      consecutiveFailures: 1,
      updatedAt: '2026-12-01T11:59:00.000Z',
    })
    const waiting = job({ updatedAt: '2026-12-01T08:00:00.000Z' })

    expect(selectRunnableJobs([failing, waiting], options)[0]).toBe(waiting)
  })

  it('takes one job per treasury per pass, so one treasury cannot fill the run', () => {
    const a1 = job({ smartAccountId: A, nextDueLedger: 1000 })
    const a2 = job({ smartAccountId: A, nextDueLedger: 1001 })
    const a3 = job({ smartAccountId: A, nextDueLedger: 1002 })
    const b1 = job({ smartAccountId: B, nextDueLedger: 1003 })
    const c1 = job({ smartAccountId: C, nextDueLedger: 1004 })
    const c2 = job({ smartAccountId: C, nextDueLedger: 1005 })

    const order = selectRunnableJobs([a1, a2, a3, b1, c1, c2], options)

    expect(order).toEqual([a1, b1, c1, a2, c2, a3])
  })
})

describe('retryBackoffMs', () => {
  const minutes = (n: number) => n * 60_000

  it('doubles with each failure in a row', () => {
    expect(retryBackoffMs(1)).toBe(minutes(2))
    expect(retryBackoffMs(2)).toBe(minutes(4))
    expect(retryBackoffMs(5)).toBe(minutes(32))
  })

  it('never waits more than an hour', () => {
    expect(retryBackoffMs(6)).toBe(minutes(60))
    expect(retryBackoffMs(40)).toBe(minutes(60))
  })
})

describe('expiredJobs', () => {
  it('returns open jobs past their window, leaving finished and in-flight ones', () => {
    const past = job({ endLedger: LEDGER - 1 })
    const open = job({ endLedger: LEDGER })
    const done = job({ endLedger: LEDGER - 1, status: 'executed' })
    const inFlight = job({
      endLedger: LEDGER - 1,
      status: 'executing',
      updatedAt: new Date(NOW - 60_000).toISOString(),
    })
    expect(expiredJobs([past, open, done, inFlight], LEDGER, NOW)).toEqual([
      past,
    ])
  })
})

describe('stalledJobs', () => {
  it('returns open jobs at the attempt cap inside their window', () => {
    const capped = job({ status: 'failed', consecutiveFailures: 8 })
    const below = job({ status: 'failed', consecutiveFailures: 7 })
    const pastWindow = job({
      status: 'failed',
      consecutiveFailures: 8,
      endLedger: LEDGER - 1,
    })
    expect(stalledJobs([capped, below, pastWindow], LEDGER, 8)).toEqual([
      capped,
    ])
  })
})
