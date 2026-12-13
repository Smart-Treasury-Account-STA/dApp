import { NetworkBadge } from '@/components/shell/network-badge'
import { SiteHomeLink } from '@/components/shell/site-home-link'
import { StaWordmark } from '@/components/shell/sta-logo'
import { ThemeToggle } from '@/components/shell/theme-toggle'
import { WalletMenu } from '@/components/shell/wallet-menu'

/** The header of the pages outside a treasury (My treasuries): the STA
 * mark on the left, linking to the site's home page, then the theme
 * switcher, the network and the wallet on the right. */
export function AccessHeader() {
  return (
    <header className="border-border bg-card flex flex-wrap items-center justify-between gap-4 border-b px-10 py-4 max-sm:px-4">
      <SiteHomeLink>
        <StaWordmark />
      </SiteHomeLink>
      <div className="flex flex-wrap items-center gap-3">
        <ThemeToggle />
        <NetworkBadge />
        <WalletMenu />
      </div>
    </header>
  )
}
