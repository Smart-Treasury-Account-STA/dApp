import { Address, xdr } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import { decodeOperationAllowed, operationLedgerKey } from './operationRule'

const POLICY_ENGINE = 'CAMM3LIYYW57HU2YF3FEQS5ARYN7ZILF4ETFHTBYHUBNU4SF6MHIOORM'

function entry(val: xdr.ScVal): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(POLICY_ENGINE).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Operation'),
        xdr.ScVal.scvSymbol('transfer'),
      ]),
      durability: xdr.ContractDataDurability.persistent(),
      val,
    })
  )
}

describe('operationLedgerKey', () => {
  it('is persistent contract data at [Operation, <op>]', () => {
    const key = operationLedgerKey(POLICY_ENGINE, 'transfer')
    const roundTripped = xdr.LedgerKey.fromXDR(key.toXDR('base64'), 'base64')
    const data = roundTripped.contractData()

    expect(Address.fromScAddress(data.contract()).toString()).toBe(
      POLICY_ENGINE
    )
    expect(data.durability()).toEqual(xdr.ContractDataDurability.persistent())
    const parts = data.key().vec() ?? []
    expect(parts.map((p) => p.sym().toString())).toEqual([
      'Operation',
      'transfer',
    ])
  })

  it('encodes split distinctly', () => {
    const a = operationLedgerKey(POLICY_ENGINE, 'transfer').toXDR('base64')
    const b = operationLedgerKey(POLICY_ENGINE, 'split').toXDR('base64')
    expect(a).not.toBe(b)
  })
})

describe('decodeOperationAllowed', () => {
  it('reads the stored bool', () => {
    expect(decodeOperationAllowed(entry(xdr.ScVal.scvBool(true)))).toBe(true)
    expect(decodeOperationAllowed(entry(xdr.ScVal.scvBool(false)))).toBe(false)
  })

  it('treats a missing entry as not allowed', () => {
    expect(decodeOperationAllowed(undefined)).toBe(false)
  })

  it('throws on a non-bool value', () => {
    expect(() => decodeOperationAllowed(entry(xdr.ScVal.scvU32(1)))).toThrow()
  })
})
