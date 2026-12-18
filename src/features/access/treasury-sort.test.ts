import { describe, expect, it } from 'vitest'

import { sortBalance, sortByTokenBalance } from './treasury-sort'
import type { SortBalance } from './treasury-sort'

const pending = { status: 'pending' as const, data: undefined }
const failed = { status: 'error' as const, data: undefined }
function ok<T>(data: T) {
  return { status: 'success' as const, data }
}

function amount(units: bigint): SortBalance {
  return { kind: 'amount', units }
}
const unreadable: SortBalance = { kind: 'unreadable' }
const loading: SortBalance = { kind: 'loading' }

const A = { smartAccountId: 'A' }
const B = { smartAccountId: 'B' }
const C = { smartAccountId: 'C' }
const D = { smartAccountId: 'D' }

function ids(records: readonly { smartAccountId: string }[]) {
  return records.map((record) => record.smartAccountId).join('')
}

describe('sortBalance', () => {
  it('reads the balance in base units', () => {
    expect(
      sortBalance(ok({ balance: 125n, authorized: true, missing: false }))
    ).toEqual({ kind: 'amount', units: 125n })
  })

  it('counts a holder with no balance entry as holding none', () => {
    expect(
      sortBalance(ok({ balance: null, authorized: null, missing: true }))
    ).toEqual({ kind: 'amount', units: 0n })
  })

  it('never reads a balance the token could not report as 0', () => {
    expect(
      sortBalance(ok({ balance: null, authorized: null, missing: false }))
    ).toEqual({ kind: 'unreadable' })
  })

  it('reads a failed read as unreadable', () => {
    expect(sortBalance(failed)).toEqual({ kind: 'unreadable' })
  })

  it('waits for a read with no data yet', () => {
    expect(sortBalance(pending)).toEqual({ kind: 'loading' })
  })
})

describe('sortByTokenBalance', () => {
  it('keeps the registry order when no sort is chosen', () => {
    expect(ids(sortByTokenBalance([B, A, C], null))).toBe('BAC')
  })

  it('orders by balance, high to low', () => {
    expect(
      ids(
        sortByTokenBalance([A, B, C], {
          A: amount(5n),
          B: amount(900n),
          C: amount(40n),
        })
      )
    ).toBe('BCA')
  })

  it('compares as bigints, past the range a number holds exactly', () => {
    const big = 9_007_199_254_740_993n
    expect(
      ids(
        sortByTokenBalance([A, B, C], {
          A: amount(big),
          B: amount(big + 1n),
          C: amount(big - 1n),
        })
      )
    ).toBe('BAC')
  })

  it('keeps the registry order between equal balances', () => {
    expect(
      ids(
        sortByTokenBalance([C, A, D, B], {
          A: amount(7n),
          B: amount(7n),
          C: amount(7n),
          D: amount(8n),
        })
      )
    ).toBe('DCAB')
  })

  it('puts unreadable balances last, in the registry order', () => {
    expect(
      ids(
        sortByTokenBalance([A, B, C, D], {
          A: unreadable,
          B: amount(0n),
          C: unreadable,
          D: amount(3n),
        })
      )
    ).toBe('DBAC')
  })

  it('returns the input order while a balance is still loading', () => {
    expect(
      ids(
        sortByTokenBalance([A, B, C], {
          A: amount(1n),
          B: loading,
          C: amount(9n),
        })
      )
    ).toBe('ABC')
  })

  it('counts a treasury with no balance read at all as loading', () => {
    expect(
      ids(sortByTokenBalance([A, B, C], { A: amount(1n), C: amount(9n) }))
    ).toBe('ABC')
  })

  it('does not reorder the list it was given', () => {
    const records = [A, B]
    sortByTokenBalance(records, { A: amount(1n), B: amount(2n) })
    expect(ids(records)).toBe('AB')
  })
})
