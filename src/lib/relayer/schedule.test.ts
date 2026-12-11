import { describe, expect, it } from 'vitest'

import type { ChainSchedule, ReconcilableJob } from '@/lib/relayer/schedule'
import { dueLedgerFor, reconcileJob } from '@/lib/relayer/schedule'

describe("dueLedgerFor — the contract's own formula (intent_registry mark_child_executed)", () => {
  it('makes child 1 due at the start ledger', () => {
    expect(dueLedgerFor(1000, 720, 1)).toBe(1000)
  })

  it('spaces later children one interval apart', () => {
    expect(dueLedgerFor(1000, 720, 2)).toBe(1720)
    expect(dueLedgerFor(1000, 720, 5)).toBe(1000 + 720 * 4)
  })

  it('makes every child due at the start when there is no interval', () => {
    expect(dueLedgerFor(1000, 0, 7)).toBe(1000)
  })

  it('rejects child 0, which the contract rejects too (1-based sequences)', () => {
    expect(() => dueLedgerFor(1000, 720, 0)).toThrow(/1-based/)
  })
})

describe('reconcileJob — the chain wins over a row F1 may have written', () => {
  const START = 1000
  const INTERVAL = 720

  function row(overrides: Partial<ReconcilableJob> = {}): ReconcilableJob {
    return {
      status: 'ready',
      childSequence: 2,
      executionCount: 1,
      startLedger: START,
      endLedger: START + 10_000,
      maxExecutions: 3,
      intervalLedgers: INTERVAL,
      nextDueLedger: START + INTERVAL,
      ...overrides,
    }
  }

  function onChain(overrides: Partial<ChainSchedule> = {}): ChainSchedule {
    return {
      cancelled: false,
      startLedger: START,
      endLedger: START + 10_000,
      intervalLedgers: INTERVAL,
      maxExecutions: 3,
      executionCount: 1,
      firstUnexecutedChild: 2,
      ...overrides,
    }
  }

  it('changes nothing on a row that already matches the chain', () => {
    expect(reconcileJob(row(), onChain(), START + 10)).toEqual({
      action: 'none',
    })
  })

  it('leaves an executing job to the executor, which settles it', () => {
    expect(
      reconcileJob(row({ status: 'executing' }), onChain(), START + 10)
    ).toMatchObject({ action: 'skip' })
  })

  it('reopens a job marked executed after one payment while its window is open', () => {
    // F1's outcome: child 1's hash settled again as child 2.
    const decision = reconcileJob(
      row({
        status: 'executed',
        childSequence: 3,
        executionCount: 2,
        maxExecutions: 2,
        nextDueLedger: START + 2 * INTERVAL,
      }),
      onChain({ maxExecutions: 2, executionCount: 1, firstUnexecutedChild: 2 }),
      START + 10
    )

    expect(decision).toMatchObject({
      action: 'update',
      patch: {
        status: 'ready',
        executionCount: 1,
        childSequence: 2,
        nextDueLedger: START + INTERVAL,
      },
    })
  })

  it('reopens a job blocked on a limit only the row had reached', () => {
    const decision = reconcileJob(
      row({
        status: 'blocked',
        childSequence: 3,
        executionCount: 3,
        nextDueLedger: START + 2 * INTERVAL,
      }),
      onChain({ executionCount: 2, firstUnexecutedChild: 3 }),
      START + 10
    )

    expect(decision).toEqual({
      action: 'update',
      patch: expect.objectContaining({ status: 'ready', executionCount: 2 }),
      reasons: expect.any(Array),
    })
  })

  it('blocks a falsely executed job whose window has closed, with the true count', () => {
    const decision = reconcileJob(
      row({
        status: 'executed',
        childSequence: 3,
        executionCount: 2,
        maxExecutions: 2,
      }),
      onChain({ maxExecutions: 2, executionCount: 1, firstUnexecutedChild: 2 }),
      START + 10_001
    )

    expect(decision).toMatchObject({
      action: 'update',
      patch: { status: 'blocked', executionCount: 1, childSequence: 2 },
    })
  })

  it('fills in the interval and due ledger of a row queued before they were stored', () => {
    const decision = reconcileJob(
      row({ intervalLedgers: 0, nextDueLedger: null }),
      onChain(),
      START + 10
    )

    expect(decision).toMatchObject({
      action: 'update',
      patch: { intervalLedgers: INTERVAL, nextDueLedger: START + INTERVAL },
    })
    // Nothing about its progress was wrong, so its status stays.
    expect(decision.action === 'update' && 'status' in decision.patch).toBe(
      false
    )
  })

  it('marks executed a job whose every child the chain has paid', () => {
    const decision = reconcileJob(
      row({ childSequence: 3, executionCount: 2 }),
      onChain({ executionCount: 3, firstUnexecutedChild: 4 }),
      START + 10
    )

    expect(decision).toMatchObject({
      action: 'update',
      patch: { status: 'executed', executionCount: 3, childSequence: 4 },
    })
  })

  it('blocks a job whose intent was cancelled on chain', () => {
    expect(
      reconcileJob(row(), onChain({ cancelled: true }), START + 10)
    ).toMatchObject({ action: 'update', patch: { status: 'blocked' } })
  })
})
