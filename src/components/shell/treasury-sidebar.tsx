'use client'

import { useMemo } from 'react'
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
import { STELLAR_CONFIG } from '@/config'
import {
  useListedRoles,
  useListedTreasuries,
} from '@/features/access/member-treasuries'
import type { ListedTreasury } from '@/features/access/member-treasuries'
import {
  useContextRules,
  useIsGuardian,
  useTreasurySnapshot,
} from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { useMyTreasuryNames } from '@/features/treasury/use-treasury-names'
import { useTreasuryNavPages } from '@/features/treasury/use-treasury-nav'
import { shortAddress, treasuryStatus } from '@/lib/display'
import type { ContractSet } from '@/lib/env'
import {
  TREASURY_PAGE_LABEL,
  memberRoles,
  treasuryAccessLine,
  treasuryHref,
  treasuryLabel,
} from '@/lib/shell'
import type { MemberRole, TreasuryPage } from '@/lib/shell'
import { toContractSet } from '@/lib/treasuryRegistry/types'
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

/** A treasury's status word once read, for the switcher's line. */
function useStatusLabel(
  source: string | null,
  contracts: ContractSet
): 'Active' | 'Paused' | 'Frozen' | null {
  const snapshotQuery = useTreasurySnapshot(source, contracts)
  return snapshotQuery.data
    ? treasuryStatus(snapshotQuery.data.status).label
    : null
}

/** The open switcher's line for the current treasury. Mounted only while
 * the menu is open, so the status is not polled on every page. */
function CurrentAccessLine({
  contracts,
  roles,
}: {
  contracts: ContractSet
  roles: readonly MemberRole[]
}) {
  const { wallet } = useWallet()
  const line = treasuryAccessLine(
    roles,
    useStatusLabel(wallet.address, contracts)
  )
  return line ? (
    <span className="text-muted-foreground text-xs">{line}</span>
  ) : null
}

/** Another treasury My treasuries lists, in the open switcher: its roles
 * (Signer on the wallet's own once the chain confirms it) and its status
 * when not active. */
function SwitcherRow({
  entry,
  name,
  onSelect,
}: {
  entry: ListedTreasury
  name: string | undefined
  onSelect: () => void
}) {
  const { wallet } = useWallet()
  const { record } = entry
  const contracts = useMemo(
    () => toContractSet(record, STELLAR_CONFIG.contracts.defaultAsset),
    [record]
  )
  const roles = useListedRoles(entry, wallet.address, contracts)
  const line = treasuryAccessLine(
    roles,
    useStatusLabel(wallet.address, contracts)
  )
  return (
    <Link
      className="text-foreground hover:bg-background flex items-center gap-2.5 rounded-lg p-2.5"
      href={treasuryHref(record.smartAccountId, 'overview')}
      onClick={onSelect}
      role="menuitem"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn('truncate text-sm font-medium', !name && 'font-mono')}
          title={name}
        >
          {treasuryLabel(name, record.smartAccountId)}
        </span>
        {line ? (
          <span className="text-muted-foreground text-xs">{line}</span>
        ) : null}
      </span>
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
  const { listed } = useListedTreasuries(wallet.address)
  const rulesQuery = useContextRules(wallet.address, contracts)
  const guardianQuery = useIsGuardian(wallet.address, contracts)
  const namesQuery = useMyTreasuryNames(wallet.address)
  const navPages = useTreasuryNavPages()

  // Without a live session a treasury has no name: its short address stands in.
  const roles = memberRoles({
    walletAddress: wallet.address,
    ownerAddress: record.ownerAddress,
    rules: rulesQuery.data,
    isGuardian: guardianQuery.data,
  })
  const otherName = (id: string) => namesQuery.data?.[id]
  // Every treasury My treasuries lists, the wallet's own first.
  const others = listed.filter(
    (entry) => entry.record.smartAccountId !== smartAccountId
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
              <span className="flex min-w-0 flex-col gap-0.5">
                <span
                  className={cn(
                    'text-foreground truncate text-sm font-semibold',
                    !name && 'font-mono'
                  )}
                  title={name ?? undefined}
                >
                  {treasuryLabel(name, smartAccountId)}
                </span>
                {/* Unnamed, the line above is the short address already. */}
                {name ? (
                  <span className="text-muted-foreground font-mono text-xs">
                    {shortAddress(smartAccountId)}
                  </span>
                ) : null}
              </span>
              <ChevronDown
                aria-hidden
                className="text-muted-foreground shrink-0"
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
                  <CurrentAccessLine contracts={contracts} roles={roles} />
                </span>
                <Check
                  aria-hidden
                  className="text-info"
                  size={16}
                  strokeWidth={2.4}
                />
              </Link>
              {others.map((entry) => (
                <SwitcherRow
                  entry={entry}
                  key={entry.record.smartAccountId}
                  name={otherName(entry.record.smartAccountId)}
                  onSelect={close}
                />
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
        {NAV.filter(({ page: item }) => navPages.includes(item)).map(
          ({ page: item, icon }) => (
            <NavLink
              active={page === item}
              href={treasuryHref(smartAccountId, item)}
              icon={icon}
              key={item}
            >
              {TREASURY_PAGE_LABEL[item]}
            </NavLink>
          )
        )}
      </nav>

      <div className="grow" />

      <div className="border-border text-muted-foreground flex flex-col gap-2.5 border-t px-2 pt-4 text-xs">
        <span className="flex items-center gap-2">
          <ShieldCheck
            aria-hidden
            className="text-success-icon"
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
