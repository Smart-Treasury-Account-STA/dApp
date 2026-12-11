import Link from 'next/link'

import { ChevronLeft } from 'lucide-react'

import { NetworkBadge } from '@/components/shell/network-badge'
import { ThemeToggle } from '@/components/shell/theme-toggle'
import { WalletMenu } from '@/components/shell/wallet-menu'
import { shortAddress } from '@/lib/display'
import { TREASURY_PAGE_LABEL } from '@/lib/shell'
import type { TreasuryPage } from '@/lib/shell'

/** The treasury app's top bar: breadcrumbs on the left, the theme
 * switcher, the network and the wallet on the right. */
export function TreasuryHeader({
  page,
  smartAccountId,
}: {
  page: TreasuryPage | null
  smartAccountId: string
}) {
  return (
    <header className="border-border bg-card flex flex-wrap items-center justify-between gap-4 border-b px-10 py-4 max-sm:px-4">
      <nav
        aria-label="Breadcrumb"
        className="text-muted-foreground flex flex-wrap items-center gap-2 text-[13px]"
      >
        <Link className="inline-flex items-center gap-1.5" href="/treasuries">
          <ChevronLeft aria-hidden size={14} strokeWidth={2} />
          My treasuries
        </Link>
        <span aria-hidden className="text-faint">
          /
        </span>
        <span className="font-mono">{shortAddress(smartAccountId)}</span>
        {page ? (
          <>
            <span aria-hidden className="text-faint">
              /
            </span>
            <span aria-current="page" className="text-foreground font-medium">
              {TREASURY_PAGE_LABEL[page]}
            </span>
          </>
        ) : null}
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <ThemeToggle />
        <NetworkBadge />
        <WalletMenu />
      </div>
    </header>
  )
}
