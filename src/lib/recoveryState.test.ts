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
    ).toEqual({ threshold: 2, count: 1 })
  })

  it('counts zero when no guardian was ever added', () => {
    expect(
      parseRecoveryInstance([item('GuardianThreshold', xdr.ScVal.scvU32(1))])
    ).toEqual({ threshold: 1, count: 0 })
  })

  it('has a null threshold when none is stored', () => {
    expect(
      parseRecoveryInstance([item('GuardianCount', xdr.ScVal.scvU32(3))])
    ).toEqual({ threshold: null, count: 3 })
  })
})
