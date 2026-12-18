'use client'

import type { ReactNode } from 'react'

import Link from 'next/link'

import {
  ArrowUpRight,
  Check,
  ChevronDown,
  House,
  LayoutGrid,
  Lock,
  Plus,
  Shield,
  ShieldCheck,
  UserCheck,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import {
  Menu,
  MenuLink,
  MenuScrollGroup,
  MenuSeparator,
} from '@/components/shell/menu'
import { RoleBadge } from '@/components/shell/role-badge'
import { ShowNamesButton } from '@/components/shell/show-names-button'
import { SiteHomeLink } from '@/components/shell/site-home-link'
import { StaWordmark } from '@/components/shell/sta-logo'
import {
  useContextRules,
  useIsGuardian,
  useMyTreasuries,
} from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { useMyTreasuryNames } from '@/features/treasury/use-treasury-names'
import {
  TREASURY_PAGE_LABEL,
  memberRoles,
  treasuryHref,
  treasuryLabel,
} from '@/lib/shell'
import type { TreasuryPage } from '@/lib/shell'
import { cn } from '@/lib/utils'
import { useWallet } from '@/providers/wallet-provider'

const NAV: { page: TreasuryPage; icon: LucideIcon }[] = [
  { page: 'overview', icon: House },
  { page: 'payments', icon: ArrowUpRight },
  { page: 'members', icon: UserCheck },
  { page: 'security', icon: Shield },
]

function NavLink({
  active,
  children,
  href,
  icon: Icon,
}: {
  active: boolean
  children: ReactNode
  href: string
  icon: LucideIcon
}) {
  return (
    <Link
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm',
        active
          ? 'bg-primary-soft text-info font-semibold'
          : 'text-neutral hover:bg-background'
      )}
      href={href}
    >
      <Icon aria-hidden size={18} strokeWidth={1.8} />
      {children}
    </Link>
  )
}

/**
 * The treasury app's left column, as `Main.dc.html`'s `<aside>`: the
 * treasury switcher with the connected wallet's roles and the four
 * sections.
 */
export function TreasurySidebar({ page }: { page: TreasuryPage | null }) {
  const { contracts, name, record, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const treasuriesQuery = useMyTreasuries(wallet.address)
  const rulesQuery = useContextRules(wallet.address, contracts)
  const guardianQuery = useIsGuardian(wallet.address, contracts)
  const namesQuery = useMyTreasuryNames(wallet.address)

  // Without a live session a treasury has no name: its short address stands in.
  const roles = memberRoles({
    walletAddress: wallet.address,
    ownerAddress: record.ownerAddress,
    rules: rulesQuery.data,
    isGuardian: guardianQuery.data,
  })
  const otherName = (id: string) => namesQuery.data?.[id]
  const others = (treasuriesQuery.data ?? []).filter(
    (treasury) => treasury.smartAccountId !== smartAccountId
  )

  return (
    <aside className="border-border bg-card flex flex-col gap-6 px-4 py-6 max-lg:border-b lg:sticky lg:top-0 lg:z-20 lg:h-screen lg:w-[248px] lg:shrink-0 lg:border-r">
      {/* The logo goes to the site's home page; "All treasuries" in the
          menu below goes back to the list. */}
      <SiteHomeLink className="px-2">
        <StaWordmark />
      </SiteHomeLink>

      <Menu
        trigger={({ ariaProps, toggle }) => (
          <button
            {...ariaProps}
            className="border-border bg-card-subtle flex w-full cursor-pointer flex-col gap-2 rounded-xl border px-3.5 py-3 text-left"
            onClick={toggle}
            type="button"
          >
            <span className="flex items-center justify-between gap-2">
              <span
                className={cn(
                  'text-foreground min-w-0 truncate text-sm font-semibold',
                  !name && 'font-mono'
                )}
                title={name ?? undefined}
              >
                {treasuryLabel(name, smartAccountId)}
              </span>
              <ChevronDown
                aria-hidden
                className="text-muted-foreground"
                size={16}
              />
            </span>
            {roles.length > 0 ? (
              <span className="flex flex-wrap gap-1.5">
                {roles.map((role) => (
                  <RoleBadge key={role} role={role} />
                ))}
              </span>
            ) : null}
          </button>
        )}
      >
        {(close) => (
          <>
            <span className="text-muted-foreground px-2.5 pt-2 pb-1.5 text-[11px] font-medium tracking-[0.08em] uppercase">
              Switch treasury
            </span>
            {/* Only the treasuries scroll: the label above and the two links
                below stay in view however many there are. */}
            <MenuScrollGroup label="Your treasuries">
              <Link
                aria-current="page"
                className="bg-primary-soft text-foreground flex items-center gap-2.5 rounded-lg p-2.5"
                href={treasuryHref(smartAccountId, 'overview')}
                onClick={close}
                role="menuitem"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span
                    className={cn(
                      'truncate text-sm font-medium',
                      !name && 'font-mono'
                    )}
                    title={name ?? undefined}
                  >
                    {treasuryLabel(name, smartAccountId)}
                  </span>
                  {roles.length > 0 ? (
                    <span className="text-muted-foreground text-xs">
                      {roles.join(' · ')}
                    </span>
                  ) : null}
                </span>
                <Check aria-hidden className="text-info" size={16} />
              </Link>
              {others.map((treasury) => (
                <Link
                  className="text-foreground hover:bg-background flex items-center gap-2.5 rounded-lg p-2.5"
                  href={treasuryHref(treasury.smartAccountId, 'overview')}
                  key={treasury.smartAccountId}
                  onClick={close}
                  role="menuitem"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span
                      className={cn(
                        'truncate text-sm font-medium',
                        !otherName(treasury.smartAccountId) && 'font-mono'
                      )}
                      title={otherName(treasury.smartAccountId)}
                    >
                      {treasuryLabel(
                        otherName(treasury.smartAccountId),
                        treasury.smartAccountId
                      )}
                    </span>
                    {/* Listed because the registry has this wallet as its
                        owner; its other roles are not read here. */}
                    <span className="text-muted-foreground text-xs">Owner</span>
                  </span>
                </Link>
              ))}
            </MenuScrollGroup>
            <MenuSeparator />
            <MenuLink href="/treasuries" onSelect={close}>
              <LayoutGrid aria-hidden size={16} strokeWidth={1.8} />
              All treasuries
            </MenuLink>
            {/* Navigates only: the wizard at /treasuries/new asks for every
                wallet approval itself, never this link. */}
            <MenuLink
              className="text-info"
              href="/treasuries/new"
              onSelect={close}
            >
              <Plus aria-hidden size={16} strokeWidth={2.2} />
              Create treasury
            </MenuLink>
          </>
        )}
      </Menu>

      <ShowNamesButton className="self-start" />

      <nav aria-label="Treasury" className="flex flex-col gap-0.5">
        {NAV.map(({ page: item, icon }) => (
          <NavLink
            active={page === item}
            href={treasuryHref(smartAccountId, item)}
            icon={icon}
            key={item}
          >
            {TREASURY_PAGE_LABEL[item]}
          </NavLink>
        ))}
      </nav>

      <div className="grow" />

      <div className="border-border text-muted-foreground flex flex-col gap-2.5 border-t px-2 pt-4 text-xs">
        <span className="flex items-center gap-2">
          <ShieldCheck
            aria-hidden
            className="text-success"
            size={14}
            strokeWidth={2}
          />
          Contracts verified
        </span>
        <span className="flex items-center gap-2">
          <Lock aria-hidden size={14} strokeWidth={2} />
          Non-custodial
        </span>
      </div>
    </aside>
  )
}
