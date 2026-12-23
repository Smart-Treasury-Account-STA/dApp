'use client'

import { useContextRules, useIsGuardian } from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { treasuryNavPages } from '@/lib/shell'
import type { TreasuryPage } from '@/lib/shell'
import { useWallet } from '@/providers/wallet-provider'

/**
 * The sections the connected wallet gets in this treasury
 * (`treasuryNavPages`), from the same rule and guardian reads as the
 * sidebar's role pills: one cache entry each.
 */
export function useTreasuryNavPages(): readonly TreasuryPage[] {
  const { contracts, record } = useTreasuryContext()
  const { wallet } = useWallet()
  const rules = useContextRules(wallet.address, contracts)
  const guardian = useIsGuardian(wallet.address, contracts)
  return treasuryNavPages({
    walletAddress: wallet.address,
    creatorAddress: record.ownerAddress,
    rules: { status: rules.status, data: rules.data },
    isGuardian: { status: guardian.status, data: guardian.data },
  })
}
