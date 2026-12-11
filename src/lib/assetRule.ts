import { Address, scValToBigInt, xdr } from '@stellar/stellar-sdk'

/**
 * `policy_engine`'s `AssetRule`, read straight from the ledger.
 *
 * The contract has no getter for it, but the rule is plain persistent
 * storage: `set_asset_rule` writes the struct under `DataKey::Asset(asset)`
 * (smart-contracts `contracts/policy_engine/src/lib.rs`). This module builds
 * that key and decodes the entry; `loadAssetRule` in `stellarClient.ts`
 * fetches it. Kept free of `@/config` so it stays a pure encoding.
 */
export type AssetRule = {
  enabled: boolean
  /** Base units of the asset, as `i128` on chain. */
  maxSingleTransfer: bigint
}

/**
 * The ledger key of `asset`'s rule in `policyEngineId`'s storage.
 *
 * A `#[contracttype]` enum variant with one field is an `ScVec` of the
 * variant's name as a symbol, then the field, so `DataKey::Asset(addr)` is
 * `[Symbol("Asset"), Address(addr)]`. Checked against mainnet: this key, for
 * the published policy engine and the native XLM SAC, returns the live rule.
 */
export function assetRuleLedgerKey(
  policyEngineId: string,
  assetId: string
): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(policyEngineId).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Asset'),
        new Address(assetId).toScVal(),
      ]),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
}

/**
 * Decodes the entry `assetRuleLedgerKey` points at.
 *
 * `undefined` (no entry on the ledger) is `null`: the asset has never had a
 * rule, which the policy engine treats exactly like a disabled one
 * (`AssetNotAllowed`), and which the UI must show as "Not enabled", never as
 * a limit of 0. Anything present but unreadable throws rather than turning
 * into a made-up rule.
 */
export function decodeAssetRule(
  entry: xdr.LedgerEntryData | undefined
): AssetRule | null {
  if (entry === undefined) return null

  if (entry.switch() !== xdr.LedgerEntryType.contractData()) {
    throw new Error(
      `Expected an asset rule contract-data entry, got ${entry.switch().name}.`
    )
  }
  const value = entry.contractData().val()
  if (value.switch() !== xdr.ScValType.scvMap()) {
    throw new Error(
      `Expected the asset rule to be a map, got ${value.switch().name}.`
    )
  }

  const fields = new Map<string, xdr.ScVal>()
  for (const item of value.map() ?? []) {
    if (item.key().switch() === xdr.ScValType.scvSymbol()) {
      fields.set(item.key().sym().toString(), item.val())
    }
  }

  const enabled = fields.get('enabled')
  const cap = fields.get('max_single_transfer')
  if (enabled?.switch() !== xdr.ScValType.scvBool()) {
    throw new Error('The asset rule has no boolean `enabled` field.')
  }
  if (cap?.switch() !== xdr.ScValType.scvI128()) {
    throw new Error('The asset rule has no i128 `max_single_transfer` field.')
  }

  return { enabled: enabled.b(), maxSingleTransfer: scValToBigInt(cap) }
}
