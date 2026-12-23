'use client'

import { useMemo, useState } from 'react'

import Link from 'next/link'

import { useQueries } from '@tanstack/react-query'
import {
  Calendar,
  ChevronDown,
  ChevronRight,
  Info,
  Plus,
  Settings2,
  Shield,
  Vault,
  Wallet,
} from 'lucide-react'

import { AccessHeader } from '@/components/shell/access-header'
import { Menu, MenuRadioItem } from '@/components/shell/menu'
import { PageHeading } from '@/components/shell/page-heading'
import { RoleBadge } from '@/components/shell/role-badge'
import { ShowNamesButton } from '@/components/shell/show-names-button'
import { DOCS_HOME_HREF } from '@/components/shell/site-home-link'
import { TreasuryStatusBadge } from '@/components/shell/status-badge'
import { TokenMark } from '@/components/shell/token-mark'
import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { WalletNetworkBanner } from '@/components/wallet-network-banner'
import { STELLAR_CONFIG } from '@/config'
import {
  cardFooterLine,
  footerPayment,
  nextPaymentJob,
} from '@/features/access/card-footer'
import {
  useListedRoles,
  useListedTreasuries,
} from '@/features/access/member-treasuries'
import type {
  ListedTreasury,
  MemberListing,
} from '@/features/access/member-treasuries'
import {
  sortBalance,
  sortByTokenBalance,
} from '@/features/access/treasury-sort'
import { balanceView } from '@/features/overview/overview-state'
import { protectionPill } from '@/features/security/security-state'
import {
  assetDecimalsQuery,
  assetHoldingQuery,
  useAssetDecimals,
  useAssetHolding,
  useLedgerClock,
  useRecoveryState,
  useRelayerJobs,
  useScheduledIntent,
  useTreasurySnapshot,
} from '@/features/treasury/queries'
import {
  useMyTreasuryNames,
  useSessionFor,
} from '@/features/treasury/use-treasury-names'
import {
  DEPLOY_NOT_CONFIGURED,
  DEPLOY_NOT_CONFIGURED_MESSAGE,
} from '@/lib/deployConfig'
import { shortAddress } from '@/lib/display'
import type { ContractSet } from '@/lib/env'
import { treasuryHref, treasuryLabel } from '@/lib/shell'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import { toContractSet } from '@/lib/treasuryRegistry/types'
import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'
import { cn } from '@/lib/utils'
import { useWallet } from '@/providers/wallet-provider'

const createButtonClass = 'h-11 rounded-[10px] px-[18px]'

function CardBalance({
  contracts,
  source,
  token,
}: {
  contracts: ContractSet
  source: string
  token: Token
}) {
  const holdingQuery = useAssetHolding(source, contracts, token.contractId)
  const decimalsQuery = useAssetDecimals(token.contractId)
  const view = balanceView(holdingQuery, decimalsQuery)
  return (
    <div className="flex items-center justify-between text-sm tabular-nums">
      {/* The mockup's card has no logo; added at the user's request
          (2026-12-15), at the mockup's inline size. */}
      <span className="text-muted-foreground flex items-center gap-2">
        <TokenMark size={20} symbol={token.symbol} />
        {token.symbol}
      </span>
      {view.kind === 'amount' ? (
        <span className="font-semibold">{view.amount}</span>
      ) : view.kind === 'unreadable' ? (
        <span className="text-warning">Could not read</span>
      ) : (
        <span className="text-faint">…</span>
      )}
    </div>
  )
}

/**
 * The line at the foot of a card, as `TreasuriesBis.dc.html`: Frozen,
 * Paused, the next payment or "No payments scheduled" (`cardFooterLine`).
 *
 * The next payment is the relayer's next job for the treasury (the public
 * jobs route, one cache entry with the Schedule and Relayer panels), its
 * date an estimate from the shared ledger clock, its amount the intent's
 * own. The line's height is kept while it is empty, so a card does not grow
 * when its reads land.
 */
function CardFooter({
  contracts,
  now,
  source,
  status,
}: {
  contracts: ContractSet
  now: Date
  source: string
  status: ReturnType<typeof useTreasurySnapshot>
}) {
  const tokens = supportedTokens()
  const jobsQuery = useRelayerJobs(contracts.smartAccount)
  const nextJob = jobsQuery.data ? nextPaymentJob(jobsQuery.data) : null
  const intentQuery = useScheduledIntent(
    source,
    contracts,
    nextJob?.intentId ?? null
  )
  // The balances above already read each token's decimals: same cache.
  const decimals = useQueries({
    queries: tokens.map((token) => assetDecimalsQuery(token.contractId)),
    combine: (results) =>
      Object.fromEntries(
        results.map(({ data, status }, i) => [
          tokens[i].contractId,
          { data, status },
        ])
      ),
  })
  const clockQuery = useLedgerClock()

  const line = cardFooterLine({
    status: { status: status.status, data: status.data?.status },
    jobs: jobsQuery,
    clock: clockQuery,
    payment: footerPayment(intentQuery, tokens, decimals),
    now,
  })
  return (
    <span
      className="text-muted-foreground mt-auto min-h-5 truncate text-[13px] leading-5 tabular-nums"
      title={line ?? undefined}
    >
      {line}
    </span>
  )
}

/**
 * The card's protection pill, as `Treasuries.dc.html`: the Protection
 * card's own rule (`protectionPill`), from the same guardian settings read.
 */
function ProtectionPill({ recoveryManagerId }: { recoveryManagerId: string }) {
  const recoveryQuery = useRecoveryState(recoveryManagerId)
  const pill = protectionPill(recoveryQuery)
  if (pill === null) return null
  return (
    <Badge variant={pill === 'protected' ? 'success' : 'warning'}>
      <Shield aria-hidden size={12} strokeWidth={2.2} />
      {pill === 'protected' ? 'Protected' : 'Protection pending'}
    </Badge>
  )
}

/** One treasury, as a `Treasuries.dc.html` card. The name is the title once
 * the session shows it, else the short address. Listed because the registry
 * has the connected wallet as its owner, or because the chain confirmed the
 * roles a creator named it for (`member-treasuries.ts`). */
function TreasuryCard({
  entry,
  name,
  now,
  source,
}: {
  entry: ListedTreasury
  name: string | undefined
  now: Date
  source: string
}) {
  const { record } = entry
  const contracts = useMemo(
    () => toContractSet(record, STELLAR_CONFIG.contracts.defaultAsset),
    [record]
  )
  const roles = useListedRoles(entry, source, contracts)
  const snapshotQuery = useTreasurySnapshot(source, contracts)

  return (
    <Link
      className="border-border bg-card text-foreground hover:border-border-strong flex flex-col gap-[18px] rounded-2xl border p-[22px] transition-colors"
      href={treasuryHref(record.smartAccountId, 'overview')}
    >
      <div className="flex items-start justify-between gap-3">
        <span className="flex min-w-0 flex-col gap-1">
          <span
            className={cn(
              'truncate text-[17px] font-semibold',
              !name && 'font-mono'
            )}
            title={name}
          >
            {treasuryLabel(name, record.smartAccountId)}
          </span>
          {/* Unnamed, the title is the short address already. */}
          {name ? (
            <span className="text-muted-foreground font-mono text-xs">
              {shortAddress(record.smartAccountId)}
            </span>
          ) : null}
        </span>
        <ChevronRight
          aria-hidden
          className="text-faint shrink-0"
          size={18}
          strokeWidth={2}
        />
      </div>
      <div className="flex flex-wrap gap-1.5">
        {roles.map((role) => (
          <RoleBadge key={role} role={role} size="md" />
        ))}
      </div>
      <div className="border-muted flex flex-col gap-2 border-y py-3.5">
        {supportedTokens().map((token) => (
          <CardBalance
            contracts={contracts}
            key={token.contractId}
            source={source}
            token={token}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {snapshotQuery.isSuccess ? (
          <TreasuryStatusBadge status={snapshotQuery.data.status} />
        ) : snapshotQuery.isError ? (
          <Badge variant="neutral">Status unknown</Badge>
        ) : null}
        <ProtectionPill recoveryManagerId={contracts.recoveryManager} />
      </div>
      <CardFooter
        contracts={contracts}
        now={now}
        source={source}
        status={snapshotQuery}
      />
    </Link>
  )
}

/** The Sort button's icon, as `TreasuriesBis.dc.html` draws it: three
 * shortening lines and a down arrow. */
function SortIcon() {
  return (
    <svg
      aria-hidden
      className="text-muted-foreground"
      fill="none"
      height={16}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      viewBox="0 0 24 24"
      width={16}
    >
      <path d="M3 6h11M3 12h8M3 18h5M18 5v14M15 16l3 3 3-3" />
    </svg>
  )
}

/**
 * The Sort menu of `TreasuriesBis.dc.html`: one token to order the cards by,
 * balance high to low. Choosing the token already chosen clears the sort:
 * not in the mockup, added as the only way back to the registry order.
 */
function SortMenu({
  onChange,
  sortToken,
  tokens,
}: {
  onChange: (token: Token | null) => void
  sortToken: Token | null
  tokens: readonly Token[]
}) {
  return (
    <Menu
      align="right"
      panelClassName="w-60"
      trigger={({ ariaProps, open, toggle }) => (
        <button
          {...ariaProps}
          className={cn(
            'bg-card text-foreground flex h-11 cursor-pointer items-center gap-2 rounded-[10px] border pr-3.5 pl-4 text-sm font-medium',
            open ? 'border-primary' : 'border-border-strong'
          )}
          onClick={toggle}
          type="button"
        >
          <SortIcon />
          {sortToken ? `Sort by ${sortToken.symbol}` : 'Sort'}
          <ChevronDown
            aria-hidden
            className="text-muted-foreground"
            size={14}
          />
        </button>
      )}
    >
      {(close) => (
        <>
          <span className="text-muted-foreground px-2.5 pt-2 pb-1.5 text-[11px] font-medium tracking-[0.08em] uppercase">
            Balance, high to low
          </span>
          {tokens.map((token) => {
            const checked = token.contractId === sortToken?.contractId
            return (
              <MenuRadioItem
                checked={checked}
                key={token.contractId}
                onSelect={() => {
                  close()
                  onChange(checked ? null : token)
                }}
              >
                <TokenMark size={20} symbol={token.symbol} />
                {token.symbol}
              </MenuRadioItem>
            )
          })}
        </>
      )}
    </Menu>
  )
}

/**
 * The treasuries in the order the Sort menu asks for. The balances are the
 * cards' own reads (same query keys, one cache entry each), and only the
 * chosen token's are subscribed to.
 */
function useSortedTreasuries(
  source: string | null,
  treasuries: readonly TreasuryRecord[],
  sortToken: Token | null
): TreasuryRecord[] {
  const balances = useQueries({
    queries: sortToken
      ? treasuries.map((treasury) =>
          assetHoldingQuery(
            source,
            toContractSet(treasury, STELLAR_CONFIG.contracts.defaultAsset),
            sortToken.contractId
          )
        )
      : [],
    combine: (results) =>
      Object.fromEntries(
        results.map((result, i) => [
          treasuries[i].smartAccountId,
          sortBalance(result),
        ])
      ),
  })
  return sortByTokenBalance(treasuries, sortToken ? balances : null)
}

const EMPTY_FEATURES = [
  {
    icon: Settings2,
    title: 'Policy-controlled payments',
    text: 'Approved assets, recipients and limits.',
  },
  {
    icon: Calendar,
    title: 'Scheduled payments',
    text: 'One date, every week or every month.',
  },
  {
    icon: Shield,
    title: 'Guardian recovery',
    text: 'Freeze and recover your treasury.',
  },
]

/**
 * What the "sign for or protect" listing says under the cards: how to turn
 * it on, that it is still looking, or what it could not read. Silent once
 * everything was read.
 */
function MemberListingNote({
  hasTreasuries,
  listing,
  sessionAvailable,
}: {
  hasTreasuries: boolean
  listing: MemberListing
  sessionAvailable: boolean
}) {
  const { wallet } = useWallet()
  const { open } = useSessionFor(wallet.address)
  const [busy, setBusy] = useState(false)

  if (listing.status === 'off') {
    if (!sessionAvailable) return null
    return (
      <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        Sign in to also list the treasuries you sign for or protect, where their
        creator named this wallet.
        <Button
          className="h-7 px-2 text-xs"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void open().finally(() => setBusy(false))
          }}
          type="button"
          size="sm"
          variant="ghost"
        >
          Sign in
        </Button>
      </p>
    )
  }
  if (listing.status === 'error') {
    return (
      <p className="text-warning text-xs">
        Could not load the treasuries you sign for or protect.
      </p>
    )
  }
  if (listing.status === 'loading' && hasTreasuries) {
    return (
      <p className="text-muted-foreground text-xs">
        Looking for the treasuries you sign for or protect…
      </p>
    )
  }
  if (listing.unchecked > 0) {
    return (
      <p className="text-warning text-xs">
        {listing.unchecked === 1
          ? 'Could not check 1 treasury where you were named a guardian or signer.'
          : `Could not check ${listing.unchecked} treasuries where you were named a guardian or signer.`}{' '}
        Reload the page to try again.
      </p>
    )
  }
  return null
}

/**
 * My treasuries, as `Treasuries.dc.html` and `TreasuriesEmpty.dc.html`:
 * the treasuries the connected wallet owns, those it signs for or protects
 * (once a session lets the server read the creators' contacts, each
 * confirmed on chain), and Create treasury.
 *
 * Create treasury opens the wizard at `/treasuries/new`.
 */
export function TreasuryList() {
  const { wallet, restoring } = useWallet()
  const connectWallet = useConnectWallet()
  const {
    listed: entries,
    members,
    ownedQuery: treasuriesQuery,
  } = useListedTreasuries(wallet.address)
  const namesQuery = useMyTreasuryNames(wallet.address)

  const createButton = (className: string) => (
    <Button asChild className={className}>
      <Link href="/treasuries/new">
        <Plus size={16} strokeWidth={2.2} />
        Create treasury
      </Link>
    </Button>
  )

  // Read once per visit: the footers only compare its year.
  const [now] = useState(() => new Date())
  const tokens = supportedTokens()
  const [sortContractId, setSortContractId] = useState<string | null>(null)
  const sortToken =
    tokens.find((token) => token.contractId === sortContractId) ?? null

  const listed = useMemo(() => entries.map(({ record }) => record), [entries])
  const entryById = useMemo(
    () => new Map(entries.map((entry) => [entry.record.smartAccountId, entry])),
    [entries]
  )
  const hasTreasuries = wallet.address !== null && listed.length > 0
  const sortedTreasuries = useSortedTreasuries(
    wallet.address,
    listed,
    sortToken
  )
  const { available: sessionAvailable } = useSessionFor(wallet.address)
  const membersLoading = members.status === 'loading'

  return (
    <div className="bg-background text-foreground min-h-screen">
      <AccessHeader />
      <main className="mx-auto flex max-w-[1200px] flex-col gap-7 px-10 pt-10 pb-16 max-sm:px-4">
        <WalletNetworkBanner />

        <PageHeading
          actions={
            wallet.address ? (
              <>
                <ShowNamesButton />
                {hasTreasuries ? (
                  <SortMenu
                    onChange={(token) =>
                      setSortContractId(token?.contractId ?? null)
                    }
                    sortToken={sortToken}
                    tokens={tokens}
                  />
                ) : null}
                {hasTreasuries ? createButton(createButtonClass) : null}
              </>
            ) : undefined
          }
          subtitle="Treasuries you own, sign for or protect."
        >
          My treasuries
        </PageHeading>

        {restoring ? (
          <p className="text-muted-foreground text-sm">Loading…</p>
        ) : !wallet.address ? (
          <section className="border-border bg-card flex flex-col items-center gap-5 rounded-[18px] border px-10 py-14 text-center max-sm:px-5">
            <span className="bg-primary-soft flex size-16 items-center justify-center rounded-[18px]">
              <Wallet className="text-info" size={30} strokeWidth={1.6} />
            </span>
            <div className="flex max-w-[560px] flex-col gap-2.5">
              <h2 className="m-0 text-2xl font-semibold">
                Connect your wallet
              </h2>
              <p className="text-neutral m-0 text-[15px] leading-relaxed">
                Connect a wallet to see the treasuries it owns, signs for or
                protects, or create a new one.
              </p>
            </div>
            <Button
              className="h-12 rounded-[10px] px-[22px] text-[15px]"
              onClick={() => void connectWallet()}
            >
              <Wallet size={16} />
              Connect wallet
            </Button>
          </section>
        ) : treasuriesQuery.isPending ? (
          <p className="text-muted-foreground text-sm">Loading…</p>
        ) : !hasTreasuries && membersLoading ? (
          <p className="text-muted-foreground text-sm">
            Looking for the treasuries you sign for or protect…
          </p>
        ) : treasuriesQuery.isError ? (
          <p className="text-warning text-sm">
            {treasuriesQuery.error instanceof Error
              ? treasuriesQuery.error.message
              : 'Could not load your treasuries.'}
          </p>
        ) : hasTreasuries ? (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-5">
            {sortedTreasuries.flatMap((treasury) => {
              const entry = entryById.get(treasury.smartAccountId)
              return entry
                ? [
                    <TreasuryCard
                      entry={entry}
                      key={treasury.smartAccountId}
                      name={namesQuery.data?.[treasury.smartAccountId]}
                      now={now}
                      source={wallet.address as string}
                    />,
                  ]
                : []
            })}
          </div>
        ) : (
          <section className="border-border bg-card flex flex-col items-center gap-7 rounded-[18px] border px-10 py-14 text-center max-sm:px-5">
            <span className="bg-primary-soft flex size-16 items-center justify-center rounded-[18px]">
              <Vault className="text-info" size={30} strokeWidth={1.6} />
            </span>
            <div className="flex max-w-[560px] flex-col gap-2.5">
              <h2 className="m-0 text-2xl font-semibold">
                You don&apos;t have a treasury yet
              </h2>
              <p className="text-neutral m-0 text-[15px] leading-relaxed">
                A treasury is a programmable account on Stellar that enforces
                your rules before every payment. Funds stay in your treasury
                contract, never with STA.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              {createButton('h-12 rounded-[10px] px-[22px] text-[15px]')}
              {/* A plain anchor: the docs live outside the app's base path. */}
              <Button
                asChild
                className="h-12 rounded-[10px] px-[22px] text-[15px]"
                variant="outline"
              >
                <a href={DOCS_HOME_HREF}>How treasuries work</a>
              </Button>
            </div>
            <div className="border-muted grid w-full max-w-[880px] grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-4 border-t pt-7 text-left">
              {EMPTY_FEATURES.map(({ icon: Icon, text, title }) => (
                <div className="flex flex-col gap-2" key={title}>
                  <Icon
                    aria-hidden
                    className="text-info"
                    size={22}
                    strokeWidth={1.8}
                  />
                  <strong className="text-sm font-semibold">{title}</strong>
                  <span className="text-muted-foreground text-[13px] leading-normal">
                    {text}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {wallet.address &&
        !restoring &&
        treasuriesQuery.isSuccess &&
        !hasTreasuries &&
        !membersLoading ? (
          <p className="text-muted-foreground m-0 flex items-start justify-center gap-2 text-[13px] leading-normal">
            <Info aria-hidden className="mt-0.5 shrink-0" size={16} />
            Added as a signer or a guardian on someone else&apos;s treasury? It
            appears here once its creator has saved you as a member and the
            chain confirms it.
          </p>
        ) : null}

        {wallet.address && !treasuriesQuery.isPending ? (
          <MemberListingNote
            hasTreasuries={hasTreasuries}
            listing={members}
            sessionAvailable={sessionAvailable}
          />
        ) : null}

        {wallet.address && DEPLOY_NOT_CONFIGURED ? (
          <p className="text-muted-foreground text-xs">
            {DEPLOY_NOT_CONFIGURED_MESSAGE}
          </p>
        ) : null}
      </main>
    </div>
  )
}
