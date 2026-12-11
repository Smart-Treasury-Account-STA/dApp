import { Address, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'

import { STELLAR_CONFIG } from '@/config'

/**
 * The executor an `intent_registry` accepts: the only account whose
 * `mark_child_executed` it honours, so the only one that can execute its
 * schedules.
 *
 * The contract has no getter for it. It lives in the registry's instance
 * storage under `DataKey::Executor`, a unit enum variant that encodes as a
 * one-symbol vec, and is read here with a single `getLedgerEntries`, no
 * simulation -- the same read `loadSmartAccountLinks` makes of a smart
 * account. Null when the contract or the key is absent.
 */
export async function readIntentRegistryExecutor(
  intentRegistryId: string
): Promise<string | null> {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(intentRegistryId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
  const server = new rpc.Server(STELLAR_CONFIG.rpcUrl)
  const { entries } = await server.getLedgerEntries(key)
  const entry = entries[0]
  if (!entry) return null

  const storage = entry.val.contractData().val().instance().storage() ?? []
  for (const item of storage) {
    const name = scValToNative(item.key()) as unknown
    const label = Array.isArray(name) ? name.join('/') : String(name)
    if (label === 'Executor') {
      const value = scValToNative(item.val()) as unknown
      return typeof value === 'string' ? value : null
    }
  }
  return null
}
