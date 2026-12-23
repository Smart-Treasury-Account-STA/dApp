'use client'

import { useMemo } from 'react'
import type { ReactNode } from 'react'

import Link from 'next/link'
import { useParams, usePathname } from 'next/navigation'

import { TreasuryHeader } from '@/components/shell/treasury-header'
import { TreasuryPageGate } from '@/components/shell/treasury-page-gate'
import { TreasurySidebar } from '@/components/shell/treasury-sidebar'
import { WalletNetworkBanner } from '@/components/wallet-network-banner'
import { STELLAR_CONFIG } from '@/config'
import { GuardianResumeBanner } from '@/features/treasury/guardian-resume-banner'
import { useTreasury } from '@/features/treasury/queries'
import { TreasuryProvider } from '@/features/treasury/treasury-context'
import { useTreasuryDetails } from '@/features/treasury/use-treasury-names'
import { overviewSubPageFromPath, treasuryPageFromPath } from '@/lib/shell'
import { toContractSet } from '@/lib/treasuryRegistry/types'
import { useWallet } from '@/providers/wallet-provider'

/**
 * Loads the treasury once for every page under `/treasuries/[id]` and
 * shares it through `TreasuryProvider`.
 *
 * Nothing renders around a treasury the registry did not return: while it
 * loads, and when it refuses one (409: the contract code is not the
 * published code; 502: the code could not be checked), the page shows that
 * state alone, never the sidebar.
 */
export default function TreasuryLayout({ children }: { children: ReactNode }) {
  const params = useParams<{ smartAccountId: string }>()
  const smartAccountId = params.smartAccountId
  const pathname = usePathname()
  const page = treasuryPageFromPath(pathname)
  const subPage = overviewSubPageFromPath(pathname)
  const treasuryQuery = useTreasury(smartAccountId)
  const record = treasuryQuery.data
  const { restoring, wallet } = useWallet()
  // Names need a live session; a failed read leaves them null/empty and the
  // shell shows short addresses.
  const detailsQuery = useTreasuryDetails(smartAccountId, wallet.address)

  const contracts = useMemo(
    () =>
      record
        ? toContractSet(record, STELLAR_CONFIG.contracts.defaultAsset)
        : null,
    [record]
  )

  // Also while the wallet of the last visit is reconnected: every page under
  // here offers "Connect wallet" until it is.
  if (treasuryQuery.isPending || restoring) {
    return (
      <main className="bg-background text-foreground grid min-h-screen place-items-center">
        <p className="text-muted-foreground text-sm">Loading treasury…</p>
      </main>
    )
  }

  if (treasuryQuery.isError || !record || !contracts) {
    // The server's reason is shown as is, never papered over as "not found".
    const reason =
      treasuryQuery.error instanceof Error
        ? treasuryQuery.error.message
        : 'Treasury not found.'
    return (
      <main className="bg-background text-foreground grid min-h-screen place-items-center p-6">
        <div className="border-border bg-card grid max-w-xl gap-3 rounded-2xl border p-8 text-center">
          <p className="text-muted-foreground text-sm">
            Could not open{' '}
            <code className="font-mono text-xs">{smartAccountId}</code>.
          </p>
          <p className="text-sm">{reason}</p>
          <Link className="text-info text-sm font-medium" href="/treasuries">
            Back to My treasuries
          </Link>
        </div>
      </main>
    )
  }

  const value = {
    smartAccountId,
    contracts,
    record,
    name: detailsQuery.data?.name ?? null,
    contacts: detailsQuery.data?.contacts ?? [],
  }

  return (
    <TreasuryProvider value={value}>
      {/* Sidebar beside the page from lg up (248 px, as the mockups), and
          stacked above it below that. */}
      <div className="bg-background text-foreground flex min-h-screen flex-col lg:flex-row">
        <TreasurySidebar page={page} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TreasuryHeader
            page={page}
            smartAccountId={smartAccountId}
            subPage={subPage}
          />
          <div className="flex w-full max-w-[1200px] flex-col gap-6 px-10 pt-8 pb-12 max-sm:px-4">
            <WalletNetworkBanner />
            <GuardianResumeBanner />
            <TreasuryPageGate page={page}>{children}</TreasuryPageGate>
          </div>
        </div>
      </div>
    </TreasuryProvider>
  )
}
