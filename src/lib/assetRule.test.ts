import { Address, xdr } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import { assetRuleLedgerKey, decodeAssetRule } from './assetRule'

// Read-only `getLedgerEntries` against mainnet on 2026-12-11 (ledger
// 65,940,429): the published policy_engine's rule for the native XLM SAC.
// The key below is the one this module builds, and the network answered it
// with the entry below, so the encoding of `DataKey::Asset(Address)` is
// checked against the deployed contract, not only against itself.
const MAINNET_POLICY_ENGINE =
  'CAMM3LIYYW57HU2YF3FEQS5ARYN7ZILF4ETFHTBYHUBNU4SF6MHIOORM'
const MAINNET_XLM = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'
const MAINNET_XLM_RULE_KEY =
  'AAAABgAAAAEYza0Yxbvz01guykhLoI4b/KFl4SZTzDg9AtpyRfMOhwAAABAAAAABAAAAAgAAAA8AAAAFQXNzZXQAAAAAAAASAAAAASW0/NhZrsL6Y0hDjEibPDwQyYttIb5P08swy2iVPvl3AAAAAQ=='
// LedgerEntryData: { enabled: true, max_single_transfer: 500000000 } (50 XLM).
const MAINNET_XLM_RULE_ENTRY =
  'AAAABgAAAAAAAAABGM2tGMW789NYLspIS6COG/yhZeEmU8w4PQLackXzDocAAAAQAAAAAQAAAAIAAAAPAAAABUFzc2V0AAAAAAAAEgAAAAEltPzYWa7C+mNIQ4xImzw8EMmLbSG+T9PLMMtolT75dwAAAAEAAAARAAAAAQAAAAIAAAAPAAAAB2VuYWJsZWQAAAAAAAAAAAEAAAAPAAAAE21heF9zaW5nbGVfdHJhbnNmZXIAAAAACgAAAAAAAAAAAAAAAB3NZQA='

function ruleEntry(val: xdr.ScVal): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(MAINNET_POLICY_ENGINE).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Asset'),
        new Address(MAINNET_XLM).toScVal(),
      ]),
      durability: xdr.ContractDataDurability.persistent(),
      val,
    })
  )
}

function rule(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.entries(fields).map(
      ([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })
    )
  )
}

const i128 = (value: bigint) =>
  xdr.ScVal.scvI128(
    new xdr.Int128Parts({
      hi: xdr.Int64.fromString((value >> 64n).toString()),
      lo: xdr.Uint64.fromString((value & ((1n << 64n) - 1n)).toString()),
    })
  )

describe('assetRuleLedgerKey', () => {
  it('is the persistent DataKey::Asset(asset) entry of the policy engine, as the network keys it', () => {
    const key = assetRuleLedgerKey(MAINNET_POLICY_ENGINE, MAINNET_XLM)

    expect(key.toXDR('base64')).toBe(MAINNET_XLM_RULE_KEY)

    const data = xdr.LedgerKey.fromXDR(
      MAINNET_XLM_RULE_KEY,
      'base64'
    ).contractData()
    expect(Address.fromScAddress(data.contract()).toString()).toBe(
      MAINNET_POLICY_ENGINE
    )
    expect(data.durability()).toEqual(xdr.ContractDataDurability.persistent())
    const [variant, asset] = data.key().vec() ?? []
    expect(variant.sym().toString()).toBe('Asset')
    expect(Address.fromScVal(asset).toString()).toBe(MAINNET_XLM)
  })

  it('differs per asset', () => {
    const usdc = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'
    expect(
      assetRuleLedgerKey(MAINNET_POLICY_ENGINE, usdc).toXDR('base64')
    ).not.toBe(MAINNET_XLM_RULE_KEY)
  })
})

describe('decodeAssetRule', () => {
  it('decodes an enabled rule as the network returns it', () => {
    const entry = xdr.LedgerEntryData.fromXDR(MAINNET_XLM_RULE_ENTRY, 'base64')

    expect(decodeAssetRule(entry)).toEqual({
      enabled: true,
      maxSingleTransfer: 500_000_000n,
    })
  })

  it('decodes a disabled rule, cap included', () => {
    // set_asset_rule with enabled: false stores whatever cap it was given;
    // the dApp writes 0 (setAssetRuleOperation).
    expect(
      decodeAssetRule(
        ruleEntry(
          rule({
            enabled: xdr.ScVal.scvBool(false),
            max_single_transfer: i128(0n),
          })
        )
      )
    ).toEqual({ enabled: false, maxSingleTransfer: 0n })
  })

  it('keeps a cap beyond 64 bits exact', () => {
    const big = (1n << 100n) + 7n
    expect(
      decodeAssetRule(
        ruleEntry(
          rule({
            enabled: xdr.ScVal.scvBool(true),
            max_single_transfer: i128(big),
          })
        )
      )?.maxSingleTransfer
    ).toBe(big)
  })

  it('reads a missing entry as no rule at all, never as a zero limit', () => {
    expect(decodeAssetRule(undefined)).toBeNull()
  })

  it('refuses an entry it cannot read instead of inventing a rule', () => {
    expect(() => decodeAssetRule(ruleEntry(xdr.ScVal.scvBool(true)))).toThrow()
    expect(() =>
      decodeAssetRule(ruleEntry(rule({ enabled: xdr.ScVal.scvBool(true) })))
    ).toThrow()
    expect(() =>
      decodeAssetRule(
        ruleEntry(
          rule({ enabled: xdr.ScVal.scvU32(1), max_single_transfer: i128(1n) })
        )
      )
    ).toThrow()
    expect(() =>
      decodeAssetRule(
        ruleEntry(
          rule({
            enabled: xdr.ScVal.scvBool(true),
            max_single_transfer: xdr.ScVal.scvU64(xdr.Uint64.fromString('1')),
          })
        )
      )
    ).toThrow()
  })
})
