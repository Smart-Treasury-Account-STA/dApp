import { Address, xdr } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import {
  decodeLedgerSequence,
  guardianEntries,
  guardianLedgerKey,
  guardianLedgerKeys,
  pendingGuardianRemovalLedgerKey,
} from './guardianLedger'

const RECOVERY = 'CAQQTRRYNXIQGFVNCTMTBJDXW3PN7O44KPT7GWCCE4FRKTOHDBCWGUZO'
const G1 = 'GDU3LDGZOCJIB6MIKQWK5AICFFEWVC2FJ2BDEVXG37XXSKWIZ7OXVCAS'
const G2 = 'GDXVIRLSBDKT7EZM2RM3FH26W3TPF77IJ7GZBA5IOA6ZJBTW26NNO3AV'

function entry(val: xdr.ScVal): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(RECOVERY).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Guardian')]),
      durability: xdr.ContractDataDurability.persistent(),
      val,
    })
  )
}

function parts(key: xdr.LedgerKey) {
  const data = xdr.LedgerKey.fromXDR(
    key.toXDR('base64'),
    'base64'
  ).contractData()
  const vec = data.key().vec() ?? []
  return {
    contract: Address.fromScAddress(data.contract()).toString(),
    durability: data.durability(),
    variant: vec[0].sym().toString(),
    address: Address.fromScVal(vec[1]).toString(),
  }
}

describe('guardian ledger keys', () => {
  it('reads a guardian at persistent [Guardian, <address>]', () => {
    expect(parts(guardianLedgerKey(RECOVERY, G1))).toEqual({
      contract: RECOVERY,
      durability: xdr.ContractDataDurability.persistent(),
      variant: 'Guardian',
      address: G1,
    })
  })

  it('reads a pending removal at persistent [PendingGuardianRemoval, <address>]', () => {
    expect(parts(pendingGuardianRemovalLedgerKey(RECOVERY, G1))).toEqual({
      contract: RECOVERY,
      durability: xdr.ContractDataDurability.persistent(),
      variant: 'PendingGuardianRemoval',
      address: G1,
    })
  })

  it('asks for both keys of every address', () => {
    expect(
      guardianLedgerKeys(RECOVERY, [G1, G2]).map((key) => key.toXDR('base64'))
    ).toEqual(
      [
        guardianLedgerKey(RECOVERY, G1),
        pendingGuardianRemovalLedgerKey(RECOVERY, G1),
        guardianLedgerKey(RECOVERY, G2),
        pendingGuardianRemovalLedgerKey(RECOVERY, G2),
      ].map((key) => key.toXDR('base64'))
    )
  })
})

describe('decodeLedgerSequence', () => {
  it('reads the stored u32', () => {
    expect(decodeLedgerSequence(entry(xdr.ScVal.scvU32(123_456)))).toBe(123_456)
  })

  it('is null when there is no entry', () => {
    expect(decodeLedgerSequence(undefined)).toBeNull()
  })

  it('throws on a value that is not a u32', () => {
    expect(() => decodeLedgerSequence(entry(xdr.ScVal.scvBool(true)))).toThrow(
      'Expected a ledger number (u32), got scvBool.'
    )
  })
})

describe('guardianEntries', () => {
  const found = (key: xdr.LedgerKey, ledger: number) => ({
    key,
    val: entry(xdr.ScVal.scvU32(ledger)),
  })

  it('matches entries to addresses by key, whatever their order', () => {
    expect(
      guardianEntries(
        RECOVERY,
        [G1, G2],
        [
          found(pendingGuardianRemovalLedgerKey(RECOVERY, G2), 900),
          found(guardianLedgerKey(RECOVERY, G2), 200),
          found(guardianLedgerKey(RECOVERY, G1), 100),
        ]
      )
    ).toEqual({
      [G1]: { activatesAt: 100, removalAt: null },
      [G2]: { activatesAt: 200, removalAt: 900 },
    })
  })

  it('reads an address with no entry as not a guardian', () => {
    expect(guardianEntries(RECOVERY, [G1], [])).toEqual({
      [G1]: { activatesAt: null, removalAt: null },
    })
  })
})
