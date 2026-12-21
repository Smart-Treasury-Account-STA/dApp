'use client'

import {
  useAssetDecimals,
  useAssetHolding,
  useAssetRule,
  useContextRules,
  useOperationAllowed,
  useTreasurySnapshot,
} from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { simulationSourceAddress } from '@/lib/simulationSource'
import type { Token } from '@/lib/tokens'
import { useWallet } from '@/providers/wallet-provider'

/**
 * Everything a pay-now gate reads for one token: the treasury's status and
 * rules, the operation flag (`transfer` or `split`, each on its own), the
 * token's rule, decimals and balance. Reads are simulations from the wallet
 * once connected, from the configured default before, so the page reads
 * without a wallet as Overview does.
 */
export function usePayNowReads(token: Token, operation: 'transfer' | 'split') {
  const { contracts } = useTreasuryContext()
  const { wallet } = useWallet()
  const source = simulationSourceAddress(wallet.address)
  const snapshot = useTreasurySnapshot(source, contracts)
  return {
    source,
    snapshot,
    status: { status: snapshot.status, data: snapshot.data?.status },
    rules: useContextRules(wallet.address, contracts),
    operationAllowed: useOperationAllowed(contracts.policyEngine, operation),
    rule: useAssetRule(contracts.policyEngine, token.contractId),
    decimals: useAssetDecimals(token.contractId),
    holding: useAssetHolding(source, contracts, token.contractId),
  }
}
