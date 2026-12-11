import { Address, xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'

import {
  EXPECTED_WASM_HASHES,
  TREASURY_ROLES,
  currentNetwork,
} from '@/lib/contractPins'
import type { TreasuryRole } from '@/lib/contractPins'
import { getServer } from '@/lib/stellarClient'

const ROLE_LABELS: Record<TreasuryRole, string> = {
  smartAccount: 'smart account',
  policyEngine: 'policy engine',
  intentRegistry: 'intent registry',
  recoveryManager: 'recovery manager',
  transferAdapter: 'transfer adapter',
  splitAdapter: 'split adapter',
}

/**
 * A treasury whose code the chain does not vouch for. `mismatched` roles run
 * code that is not in the network's pinned list (forged, or simply not ours);
 * `missing` roles have no contract instance at their id at all. The two are
 * kept apart because they mean different things: a mismatch is a treasury not
 * to trust or fund, a missing instance is a claim about a contract that does
 * not exist. An RPC failure is neither and is never wrapped in this.
 */
export class TreasuryCodeError extends Error {
  constructor(
    readonly mismatched: TreasuryRole[],
    readonly missing: TreasuryRole[],
    detail: string
  ) {
    super(`Treasury contract code could not be verified: ${detail}.`)
    this.name = 'TreasuryCodeError'
  }
}

function instanceKey(contractId: string) {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
}

/**
 * The executable each contract instance runs, from one `getLedgerEntries`
 * call: lowercase hex for WASM code, the executable's kind (never 64 hex
 * characters, so never equal to a pin) for anything else, such as a Stellar
 * Asset Contract. `null` means the RPC returned no entry for that id.
 *
 * The TTL is deliberately ignored. The RPC also returns instances whose TTL
 * has run out (on 2026-12-01 every testnet treasury and the testnet factory
 * came back with `liveUntilLedgerSeq: 0`), with their full contents, and the
 * code at a contract id cannot change (`contractPins.ts`), so the hash is as
 * true for them as for a live one. Treating them as missing would lock out
 * genuine treasuries the moment their TTL lapses.
 */
export async function readExecutableHashes(
  ids: string[]
): Promise<Map<string, string | null>> {
  const hashes = new Map<string, string | null>(ids.map((id) => [id, null]))
  if (ids.length === 0) return hashes

  const response = await getServer().getLedgerEntries(...ids.map(instanceKey))

  for (const entry of response.entries) {
    const data = entry.val.contractData()
    const id = Address.fromScAddress(data.contract()).toString()
    const executable = data.val().instance().executable()
    hashes.set(
      id,
      executable.switch() ===
        xdr.ContractExecutableType.contractExecutableWasm()
        ? Buffer.from(executable.wasmHash()).toString('hex')
        : executable.switch().name
    )
  }

  return hashes
}

/**
 * Checks that every contract of a treasury runs code pinned for this network
 * (`contractPins.ts`). Throws a `TreasuryCodeError` naming each role that
 * does not, and lets an RPC failure through untouched. Callers fail closed
 * on both.
 */
export async function verifyTreasuryCode(
  links: Record<TreasuryRole, string>
): Promise<void> {
  const accepted = EXPECTED_WASM_HASHES[currentNetwork()]
  const hashes = await readExecutableHashes(
    TREASURY_ROLES.map((role) => links[role])
  )

  const mismatched: TreasuryRole[] = []
  const missing: TreasuryRole[] = []
  const problems: string[] = []

  for (const role of TREASURY_ROLES) {
    const id = links[role]
    const hash = hashes.get(id) ?? null
    if (hash === null) {
      missing.push(role)
      problems.push(
        `${ROLE_LABELS[role]} ${id} has no contract instance on-chain`
      )
    } else if (!accepted[role].includes(hash)) {
      mismatched.push(role)
      problems.push(
        `${ROLE_LABELS[role]} ${id} runs ${hash}, which is not published code for it`
      )
    }
  }

  if (problems.length > 0) {
    throw new TreasuryCodeError(mismatched, missing, problems.join('; '))
  }
}
