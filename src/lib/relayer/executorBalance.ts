import { rpc } from '@stellar/stellar-sdk'

import { STELLAR_CONFIG } from '@/config'

const STROOPS_PER_XLM = 10_000_000

/**
 * The executor account's native balance, in XLM.
 *
 * Every relayer transaction is paid from this one account, for every
 * treasury; once it cannot cover a fee, no schedule anywhere executes. Read
 * from its ledger entry through the RPC (no Horizon in this deployment).
 */
export async function readExecutorBalanceXlm(address: string) {
  const server = new rpc.Server(STELLAR_CONFIG.rpcUrl)
  const entry = await server.getAccountEntry(address)
  return Number(BigInt(entry.balance().toString())) / STROOPS_PER_XLM
}
