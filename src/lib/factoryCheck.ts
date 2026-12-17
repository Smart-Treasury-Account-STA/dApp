import { Buffer } from 'buffer'
import { readFactoryWasmHashes } from 'sta-sdk'
import type { WasmHashes } from 'sta-sdk'

import { toNetworkConfig } from '@/config'
import {
  EXPECTED_FACTORY,
  TREASURY_ROLES,
  currentNetwork,
} from '@/lib/contractPins'
import type { TreasuryRole } from '@/lib/contractPins'

export const FACTORY_CHANGED =
  'Factory code changed since publication — deployment stopped.'

/** contractPins role -> `get_wasm_hashes` field. */
const WASM_HASH_FIELDS: Record<TreasuryRole, keyof WasmHashes> = {
  smartAccount: 'smart_account',
  policyEngine: 'policy_engine',
  intentRegistry: 'intent_registry',
  recoveryManager: 'recovery_manager',
  transferAdapter: 'transfer_adapter',
  splitAdapter: 'split_adapter',
}

/**
 * Review F4: the pre-deploy check. `deploy_account` deploys whatever hashes
 * the factory holds, and its admin can change them at any time with
 * `set_wasm_hashes` -- on mainnet that admin key is exposed (triage F0). So
 * before a wallet is asked to sign anything, the configured factory must be
 * the pinned one and must still hand out exactly the pinned hashes.
 *
 * A read just before the deploy can still go stale before the transaction
 * lands; registration's `verifyTreasuryCode` on the deployed instances is
 * the check that closes that gap.
 */
export async function assertFactoryUnchanged(
  factoryId: string,
  sourceAddress: string
): Promise<void> {
  const expected = EXPECTED_FACTORY[currentNetwork()]
  if (factoryId !== expected.id) {
    throw new Error(
      `${FACTORY_CHANGED} The configured factory ${factoryId} is not the published ${expected.id}.`
    )
  }

  const base = toNetworkConfig()
  const hashes = await readFactoryWasmHashes(
    { ...base, contracts: { ...base.contracts, accountFactory: factoryId } },
    sourceAddress
  )

  const changed = TREASURY_ROLES.flatMap((role) => {
    const field = WASM_HASH_FIELDS[role]
    const actual = hashes?.[field]
      ? Buffer.from(hashes[field]).toString('hex')
      : 'nothing'
    return actual === expected.wasmHashes[role]
      ? []
      : [`${field} is ${actual}, not ${expected.wasmHashes[role]}`]
  })

  if (changed.length > 0) {
    throw new Error(`${FACTORY_CHANGED} ${changed.join('; ')}.`)
  }
}
