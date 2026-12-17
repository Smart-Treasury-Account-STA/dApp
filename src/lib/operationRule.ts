import { Address, xdr } from '@stellar/stellar-sdk'

/**
 * Whether `policy_engine` allows an operation (`transfer` or `split`), read
 * straight from the ledger.
 *
 * `set_operation_allowed` writes a bool under `DataKey::Operation(Symbol)` in
 * persistent storage (smart-contracts `contracts/policy_engine/src/lib.rs`)
 * and there is no getter. Like `assetRule.ts`, this builds the key and
 * decodes the entry; `loadOperationAllowed` in `stellarClient.ts` fetches it.
 * Kept free of `@/config` so it stays a pure encoding.
 */
export type PolicyOperation = 'transfer' | 'split'

/** The ledger key of `operation`'s flag in `policyEngineId`'s storage:
 * `DataKey::Operation(sym)` is `[Symbol("Operation"), Symbol(sym)]`. */
export function operationLedgerKey(
  policyEngineId: string,
  operation: PolicyOperation
): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(policyEngineId).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Operation'),
        xdr.ScVal.scvSymbol(operation),
      ]),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
}

/**
 * Decodes the entry `operationLedgerKey` points at. `undefined` (no entry) is
 * `false`: an operation never enabled is not allowed. A present value that is
 * not a bool throws rather than being guessed at.
 */
export function decodeOperationAllowed(
  entry: xdr.LedgerEntryData | undefined
): boolean {
  if (entry === undefined) return false

  if (entry.switch() !== xdr.LedgerEntryType.contractData()) {
    throw new Error(
      `Expected an operation contract-data entry, got ${entry.switch().name}.`
    )
  }
  const value = entry.contractData().val()
  if (value.switch() !== xdr.ScValType.scvBool()) {
    throw new Error(
      `Expected the operation flag to be a bool, got ${value.switch().name}.`
    )
  }
  return value.b()
}
