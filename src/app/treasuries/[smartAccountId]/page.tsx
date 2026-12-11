'use client'

import Link from 'next/link'
import { useParams } from 'next/navigation'

import { STELLAR_CONFIG } from '@/config'
import { useTreasury } from '@/features/treasury/queries'
import { TreasuryConsole } from '@/features/treasury/treasury-console'
import { toContractSet } from '@/lib/treasuryRegistry/types'

export default function TreasuryConsolePage() {
  const params = useParams<{ smartAccountId: string }>()
  const smartAccountId = params.smartAccountId
  const treasuryQuery = useTreasury(smartAccountId)

  if (treasuryQuery.isPending) {
    return (
      <main className="bg-background text-foreground grid min-h-screen place-items-center">
        <p className="text-muted-foreground text-sm">Loading treasury…</p>
      </main>
    )
  }

  if (treasuryQuery.isError || !treasuryQuery.data) {
    // The server refuses to open a treasury whose contract code is not the
    // published code (409) or cannot be checked (502); its reason is shown
    // here instead of the console, never papered over as "not found".
    const reason =
      treasuryQuery.error instanceof Error
        ? treasuryQuery.error.message
        : 'Treasury not found.'
    return (
      <main className="bg-background text-foreground grid min-h-screen place-items-center gap-3 p-6 text-center">
        <p className="text-muted-foreground text-sm">
          Could not open <code className="text-xs">{smartAccountId}</code>.
        </p>
        <p className="max-w-xl text-sm">{reason}</p>
        <Link className="text-sm underline" href="/treasuries">
          Back to My Treasuries
        </Link>
      </main>
    )
  }

  const contracts = toContractSet(
    treasuryQuery.data,
    STELLAR_CONFIG.contracts.defaultAsset
  )
  return <TreasuryConsole contracts={contracts} />
}
