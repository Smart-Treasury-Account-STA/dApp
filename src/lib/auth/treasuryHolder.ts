import { loadTreasurySigners } from '@/lib/auth/treasuryAccess'
import type { ContractSet } from '@/lib/env'
import { readOnChainOwner } from '@/lib/payments/chain'

/**
 * Whether `address` holds the treasury on chain now: one of its current
 * signers or, failing that, its owner (`get_owner`, read only for someone
 * who is not a signer). The registry's creator is trusted with the
 * treasury's details only while this holds: a recovery that replaced the
 * signers after a key compromise takes the old creator's access with it.
 * Throws when the chain cannot be read; callers fail closed.
 */
export async function holdsTreasuryOnChain(
  contracts: ContractSet,
  address: string
): Promise<boolean> {
  if ((await loadTreasurySigners(contracts)).has(address)) return true
  return (await readOnChainOwner(contracts)) === address
}
