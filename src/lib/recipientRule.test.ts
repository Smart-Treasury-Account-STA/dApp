import { Address, xdr } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import {
  decodeRecipientAllowed,
  recipientLedgerKey,
  recipientsAllowed,
} from './recipientRule'

const POLICY_ENGINE = 'CAMM3LIYYW57HU2YF3FEQS5ARYN7ZILF4ETFHTBYHUBNU4SF6MHIOORM'
const R1 = 'GDU3LDGZOCJIB6MIKQWK5AICFFEWVC2FJ2BDEVXG37XXSKWIZ7OXVCAS'
const R2 = 'GDXVIRLSBDKT7EZM2RM3FH26W3TPF77IJ7GZBA5IOA6ZJBTW26NNO3AV'

function entry(val: xdr.ScVal): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(POLICY_ENGINE).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Recipient')]),
      durability: xdr.ContractDataDurability.persistent(),
      val,
    })
  )
}

describe('recipientLedgerKey', () => {
  it('is persistent contract data at [Recipient, <address>]', () => {
    const data = xdr.LedgerKey.fromXDR(
      recipientLedgerKey(POLICY_ENGINE, R1).toXDR('base64'),
      'base64'
    ).contractData()
    const vec = data.key().vec() ?? []

    expect(Address.fromScAddress(data.contract()).toString()).toBe(
      POLICY_ENGINE
    )
    expect(data.durability()).toEqual(xdr.ContractDataDurability.persistent())
    expect(vec[0].sym().toString()).toBe('Recipient')
    expect(Address.fromScVal(vec[1]).toString()).toBe(R1)
  })
})

describe('decodeRecipientAllowed', () => {
  it('reads the stored bool', () => {
    expect(decodeRecipientAllowed(entry(xdr.ScVal.scvBool(true)))).toBe(true)
    expect(decodeRecipientAllowed(entry(xdr.ScVal.scvBool(false)))).toBe(false)
  })

  it('treats a missing entry as not allowed', () => {
    expect(decodeRecipientAllowed(undefined)).toBe(false)
  })

  it('throws on a value that is not a bool', () => {
    expect(() => decodeRecipientAllowed(entry(xdr.ScVal.scvU32(1)))).toThrow(
      'Expected the recipient flag to be a bool, got scvU32.'
    )
  })
})

describe('recipientsAllowed', () => {
  it('matches entries to addresses by key and denies the missing ones', () => {
    expect(
      recipientsAllowed(
        POLICY_ENGINE,
        [R1, R2],
        [
          {
            key: recipientLedgerKey(POLICY_ENGINE, R2),
            val: entry(xdr.ScVal.scvBool(true)),
          },
        ]
      )
    ).toEqual({ [R1]: false, [R2]: true })
  })
})
