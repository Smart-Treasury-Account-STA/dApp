import { xdr } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import { parseRecoveryInstance } from './recoveryState'

const unit = (name: string) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)])
const item = (name: string, val: xdr.ScVal) =>
  new xdr.ScMapEntry({ key: unit(name), val })

describe('parseRecoveryInstance', () => {
  it('reads the threshold and the count', () => {
    expect(
      parseRecoveryInstance([
        item('Owner', xdr.ScVal.scvU32(9)),
        item('GuardianThreshold', xdr.ScVal.scvU32(2)),
        item('GuardianCount', xdr.ScVal.scvU32(1)),
      ])
    ).toEqual({ threshold: 2, count: 1, pendingThreshold: null })
  })

  it('counts zero when no guardian was ever added', () => {
    expect(
      parseRecoveryInstance([item('GuardianThreshold', xdr.ScVal.scvU32(1))])
    ).toEqual({ threshold: 1, count: 0, pendingThreshold: null })
  })

  it('has a null threshold when none is stored', () => {
    expect(
      parseRecoveryInstance([item('GuardianCount', xdr.ScVal.scvU32(3))])
    ).toEqual({ threshold: null, count: 3, pendingThreshold: null })
  })

  it('reads a pending threshold change', () => {
    const pending = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('effective_ledger'),
        val: xdr.ScVal.scvU32(50_000),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('new_threshold'),
        val: xdr.ScVal.scvU32(2),
      }),
    ])
    expect(
      parseRecoveryInstance([
        item('GuardianThreshold', xdr.ScVal.scvU32(1)),
        item('GuardianCount', xdr.ScVal.scvU32(2)),
        item('PendingGuardianThreshold', pending),
      ])
    ).toEqual({
      threshold: 1,
      count: 2,
      pendingThreshold: { newThreshold: 2, effectiveLedger: 50_000 },
    })
  })

  it('throws on a pending change it cannot read, never drops it', () => {
    expect(() =>
      parseRecoveryInstance([
        item('PendingGuardianThreshold', xdr.ScVal.scvU32(2)),
      ])
    ).toThrow('The pending guardian threshold could not be read.')
  })
})
