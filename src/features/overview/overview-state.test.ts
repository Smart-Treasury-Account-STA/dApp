import { describe, expect, it } from 'vitest'

import { balanceView } from './overview-state'

const pending = { status: 'pending' as const, data: undefined }
const failed = { status: 'error' as const, data: undefined }
function ok<T>(data: T) {
  return { status: 'success' as const, data }
}

describe('balanceView', () => {
  it('shows the balance in the asset unit', () => {
    expect(
      balanceView(
        ok({ balance: 18_500_000_000n, authorized: true, missing: false }),
        ok(7)
      )
    ).toEqual({ kind: 'amount', amount: '1,850.00' })
  })

  it('shows a balance the token could not report as unreadable, never 0', () => {
    expect(
      balanceView(
        ok({ balance: null, authorized: null, missing: false }),
        ok(7)
      )
    ).toEqual({ kind: 'unreadable' })
    expect(balanceView(failed, ok(7))).toEqual({ kind: 'unreadable' })
    expect(
      balanceView(
        ok({ balance: 10n, authorized: true, missing: false }),
        failed
      )
    ).toEqual({ kind: 'unreadable' })
  })

  it('shows a holder with no balance entry at all as holding none', () => {
    expect(
      balanceView(ok({ balance: null, authorized: null, missing: true }), ok(7))
    ).toEqual({ kind: 'amount', amount: '0.00' })
  })

  it('waits for both reads', () => {
    expect(balanceView(pending, ok(7))).toEqual({ kind: 'loading' })
    expect(
      balanceView(
        ok({ balance: 10n, authorized: true, missing: false }),
        pending
      )
    ).toEqual({ kind: 'loading' })
  })
})
