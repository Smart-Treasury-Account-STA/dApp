'use client'

import { useMemo } from 'react'

import Link from 'next/link'

import {
  CalendarDays,
  ChevronRight,
  Plus,
  Shield,
  SlidersHorizontal,
  Vault,
  Wallet,
} from 'lucide-react'

import { AccessHeader } from '@/components/shell/access-header'
import { PageHeading } from '@/components/shell/page-heading'
import { RoleBadge } from '@/components/shell/role-badge'
import { ShowNamesButton } from '@/components/shell/show-names-button'
import { TreasuryStatusBadge } from '@/components/shell/status-badge'
import { TokenMark } from '@/components/shell/token-mark'
import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { WalletNetworkBanner } from '@/components/wallet-network-banner'
import { STELLAR_CONFIG } from '@/config'
import { balanceView } from '@/features/overview/overview-state'
import {
  useAssetDecimals,
  useAssetHolding,
  useMyTreasuries,
  useTreasurySnapshot,
} from '@/features/treasury/queries'
import { useMyTreasuryNames } from '@/features/treasury/use-treasury-names'
import {
  DEPLOY_NOT_CONFIGURED,
  DEPLOY_NOT_CONFIGURED_MESSAGE,
} from '@/lib/deployConfig'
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

/** One treasury, as a `Treasuries.dc.html` card. The name is the title once
 * the session shows it, else the short address. Listed because the registry
 * has the connected wallet as its owner. */
function TreasuryCard({
  name,
  record,
  source,
}: {
  name: string | undefined
  record: TreasuryRecord
  source: string
}) {
  const contracts = useMemo(
    () => toContractSet(record, STELLAR_CONFIG.contracts.defaultAsset),
    [record]
  )
  const snapshotQuery = useTreasurySnapshot(source, contracts)

  return (
    <Link
      className="border-border bg-card text-foreground hover:border-border-strong flex flex-col gap-[18px] rounded-2xl border p-[22px] transition-colors"
      href={treasuryHref(record.smartAccountId, 'overview')}
    >
      <div className="flex items-start justify-between gap-3">
        <span
          className={cn(
            'min-w-0 truncate text-[17px] font-semibold',
            !name && 'font-mono'
          )}
          title={name}
        >
          {treasuryLabel(name, record.smartAccountId)}
        </span>
        <ChevronRight
          aria-hidden
          className="text-faint shrink-0"
          size={18}
          strokeWidth={2}
        />
      </div>
      <div className="flex flex-wrap gap-1.5">
        <RoleBadge role="Owner" size="md" />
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
      <div className="flex items-center gap-2">
        {snapshotQuery.isSuccess ? (
          <TreasuryStatusBadge status={snapshotQuery.data.status} />
        ) : snapshotQuery.isError ? (
          <Badge variant="neutral">Status unknown</Badge>
        ) : null}
      </div>
    </Link>
  )
}

const EMPTY_FEATURES = [
  {
    icon: SlidersHorizontal,
    title: 'Policy-controlled payments',
    text: 'Approved assets, recipients and limits.',
  },
  {
    icon: CalendarDays,
    title: 'Scheduled payments',
    text: 'One date, every week or every month.',
  },
  {
    icon: Shield,
    title: 'Guardian recovery',
    text: 'Pause, freeze and recover your treasury.',
  },
]

/**
 * My treasuries, as `Treasuries.dc.html` and `TreasuriesEmpty.dc.html`:
 * the treasuries the connected wallet owns, and Create treasury.
 *
 * Create treasury opens the wizard at `/treasuries/new`.
 */
export function TreasuryList() {
  const { wallet } = useWallet()
  const connectWallet = useConnectWallet()
  const treasuriesQuery = useMyTreasuries(wallet.address)
  const namesQuery = useMyTreasuryNames(wallet.address)

  const createButton = (className: string) => (
    <Button asChild className={className}>
      <Link href="/treasuries/new">
        <Plus size={16} strokeWidth={2.2} />
        Create treasury
      </Link>
    </Button>
  )

  const treasuries = treasuriesQuery.data ?? []
  const hasTreasuries = wallet.address !== null && treasuries.length > 0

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
                {hasTreasuries ? createButton(createButtonClass) : null}
              </>
            ) : undefined
          }
          // Signer and guardian roles are not listed until slice 4, so this
          // says "own" where the mockup says "own, sign for or protect".
          subtitle="Treasuries you own."
        >
          My treasuries
        </PageHeading>

        {!wallet.address ? (
          <section className="border-border bg-card flex flex-col items-center gap-5 rounded-[18px] border px-10 py-14 text-center max-sm:px-5">
            <span className="bg-primary-soft flex size-16 items-center justify-center rounded-[18px]">
              <Wallet className="text-info" size={30} strokeWidth={1.6} />
            </span>
            <div className="flex max-w-[560px] flex-col gap-2.5">
              <h2 className="m-0 text-2xl font-semibold">
                Connect your wallet
              </h2>
              <p className="text-neutral m-0 text-[15px] leading-relaxed">
                Connect a wallet to see the treasuries it owns, or create a new
                one.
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
        ) : treasuriesQuery.isError ? (
          <p className="text-warning text-sm">
            {treasuriesQuery.error instanceof Error
              ? treasuriesQuery.error.message
              : 'Could not load your treasuries.'}
          </p>
        ) : hasTreasuries ? (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-5">
            {treasuries.map((treasury) => (
              <TreasuryCard
                key={treasury.smartAccountId}
                name={namesQuery.data?.[treasury.smartAccountId]}
                record={treasury}
                source={wallet.address as string}
              />
            ))}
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
            {createButton('h-12 rounded-[10px] px-[22px] text-[15px]')}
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

        {wallet.address && DEPLOY_NOT_CONFIGURED ? (
          <p className="text-muted-foreground text-xs">
            {DEPLOY_NOT_CONFIGURED_MESSAGE}
          </p>
        ) : null}
      </main>
    </div>
  )
}
