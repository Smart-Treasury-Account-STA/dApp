'use client'

import { useState } from 'react'

import Link from 'next/link'

import { ArrowDownLeft, ExternalLink, Plus } from 'lucide-react'

import { PageHeading } from '@/components/shell/page-heading'
import { TreasuryStatusBadge } from '@/components/shell/status-badge'
import { TokenLabel } from '@/components/shell/token-mark'
import { Button } from '@/components/ui/button'
import { DepositDialog } from '@/features/overview/deposit-dialog'
import { balanceView } from '@/features/overview/overview-state'
import {
  RecentActivityPanel,
  ShortfallBanner,
  UpcomingPanel,
} from '@/features/overview/record-panels'
import type {
  PanelState,
  UpcomingPanelRow,
} from '@/features/overview/record-panels'
import { availableBalance } from '@/features/payments/payment-state'
import { activityRow } from '@/features/records/activity-state'
import type { ActivityRow } from '@/features/records/activity-state'
import { useActivity, useUpcoming } from '@/features/records/queries'
import {
  amountLabel,
  committedFor,
  flagLowBalance,
  shortfalls,
  upcomingDate,
  upcomingStatus,
} from '@/features/records/upcoming-state'
import type { TokenUnit } from '@/features/records/upcoming-state'
import {
  useActivityContext,
  useNameOf,
  useTreasuryTokens,
} from '@/features/records/use-treasury-tokens'
import { paymentsState } from '@/features/security/payments-state'
import {
  useAssetDecimals,
  useAssetHolding,
  useOperationAllowed,
  useTreasurySnapshot,
} from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { useSessionFor } from '@/features/treasury/use-treasury-names'
import { useTreasuryNavPages } from '@/features/treasury/use-treasury-nav'
import { explorerUrl, formatTokenAmount, shortAddress } from '@/lib/display'
import type { ContractSet } from '@/lib/env'
import type { UpcomingView } from '@/lib/payments/upcoming'
import { overviewSubPageHref, treasuryHref } from '@/lib/shell'
import { simulationSourceAddress } from '@/lib/simulationSource'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useWallet } from '@/providers/wallet-provider'

/** "Committed · next 30 days": the token's queued payments, in warning
 * colour when the balance does not cover them. */
type CommittedView =
  | { kind: 'loading' }
  | { kind: 'unreadable' }
  | { kind: 'amount'; units: bigint }

function BalanceCard({
  committed,
  contracts,
  source,
  token,
}: {
  committed: CommittedView
  contracts: ContractSet
  source: string
  token: Token
}) {
  const holdingQuery = useAssetHolding(source, contracts, token.contractId)
  const decimalsQuery = useAssetDecimals(token.contractId)
  const view = balanceView(holdingQuery, decimalsQuery)
  const balance = availableBalance(holdingQuery)
  const decimals = decimalsQuery.data ?? null
  const short =
    committed.kind === 'amount' &&
    balance.kind === 'known' &&
    committed.units > balance.units

  return (
    <div className="border-border bg-card flex flex-[1_1_260px] flex-col gap-4 rounded-[14px] border p-5">
      <TokenLabel name={token.name} symbol={token.symbol} />
      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground text-xs">Available</span>
        {view.kind === 'amount' ? (
          <span className="text-[30px] font-semibold tabular-nums">
            {view.amount}
          </span>
        ) : view.kind === 'unreadable' ? (
          <span className="text-warning py-2.5 text-sm">
            Could not read this balance
          </span>
        ) : (
          <span className="text-faint text-[30px] font-semibold">…</span>
        )}
      </div>
      <div className="border-muted mt-auto flex items-center justify-between gap-3 border-t pt-3 text-sm">
        <span className="text-muted-foreground">Committed · next 30 days</span>
        {committed.kind === 'amount' && decimals !== null ? (
          <span
            className={cn('font-medium tabular-nums', short && 'text-warning')}
          >
            {formatTokenAmount(committed.units, decimals)}
          </span>
        ) : committed.kind === 'unreadable' ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <span className="text-faint">…</span>
        )}
      </div>
    </div>
  )
}

const UPCOMING_PANEL_ROWS = 6
const ACTIVITY_PANEL_ROWS = 5

function upcomingPanelRows(
  view: UpcomingView,
  balances: Parameters<typeof flagLowBalance>[1],
  nameOf: (address: string) => string | null,
  unitOf: (asset: string) => TokenUnit | null
): UpcomingPanelRow[] {
  const kinds = new Map(view.schedules.map((row) => [row.paymentId, row.kind]))
  return flagLowBalance(view.occurrences, balances)
    .slice(0, UPCOMING_PANEL_ROWS)
    .map((row) => {
      const name = nameOf(row.destination)
      return {
        key: `${row.paymentId}:${row.sequence}`,
        date: upcomingDate(row.at, row.estimated),
        name: name ?? shortAddress(row.destination),
        nameIsAddress: name === null,
        kind:
          kinds.get(row.paymentId) === 'recurring' ? 'Recurring' : 'Scheduled',
        lowBalance: row.lowBalance,
        amount: amountLabel(row.amount, unitOf(row.asset)),
        status: upcomingStatus(row),
      }
    })
}

/**
 * A treasury's Overview, as `Main.dc.html`: its name and status, a banner
 * per token whose committed payments the balance does not cover, one
 * balance card per token with its committed amount, the upcoming payments
 * (everyone) and the recent activity (the creator only).
 */
export function OverviewPage() {
  const { contracts, name, record, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const isCreator =
    wallet.address !== null && wallet.address === record.ownerAddress
  const session = useSessionFor(wallet.address)
  const upcoming = useUpcoming(smartAccountId, wallet.address)
  const activity = useActivity({
    enabled: isCreator && session.active,
    filter: 'all',
    smartAccountId,
    viewer: wallet.address,
  })
  const { balances, unitOf, unitsReady } = useTreasuryTokens()
  const nameOf = useNameOf()
  const activityContext = useActivityContext()
  // Reads are simulations, which need a source account: the wallet once
  // connected, the configured default before, so the page reads either way.
  const source = simulationSourceAddress(wallet.address)
  const snapshotQuery = useTreasurySnapshot(source, contracts)
  const payments = paymentsState(
    useOperationAllowed(contracts.policyEngine, 'transfer'),
    useOperationAllowed(contracts.policyEngine, 'split')
  )
  const navPages = useTreasuryNavPages()
  const [depositOpen, setDepositOpen] = useState(false)
  const [depositSymbol, setDepositSymbol] = useState<Token['symbol'] | null>(
    null
  )
  const openDeposit = (symbol: Token['symbol'] | null) => {
    setDepositSymbol(symbol)
    setDepositOpen(true)
  }

  const committedView = (asset: string): CommittedView =>
    upcoming.data
      ? { kind: 'amount', units: committedFor(upcoming.data.committed, asset) }
      : upcoming.isError
        ? { kind: 'unreadable' }
        : { kind: 'loading' }
  const banners = upcoming.data
    ? shortfalls(upcoming.data.committed, balances)
    : []
  const upcomingState: PanelState<UpcomingPanelRow> =
    upcoming.data && unitsReady
      ? {
          kind: 'rows',
          rows: upcomingPanelRows(upcoming.data, balances, nameOf, unitOf),
        }
      : upcoming.isError
        ? { kind: 'error', message: 'Could not load the upcoming payments.' }
        : { kind: 'loading' }
  const firstPage = activity.data?.pages[0]
  const activityState: PanelState<ActivityRow> =
    firstPage && unitsReady
      ? {
          kind: 'rows',
          rows: firstPage.items
            .slice(0, ACTIVITY_PANEL_ROWS)
            .map((row) => activityRow(row, activityContext)),
        }
      : activity.isError
        ? { kind: 'error', message: 'Could not load the activity.' }
        : { kind: 'loading' }

  return (
    <>
      <PageHeading
        actions={
          <>
            <Button
              className="h-11 rounded-[10px] px-[18px]"
              onClick={() => openDeposit(null)}
              variant="outline"
            >
              <ArrowDownLeft size={16} strokeWidth={2} />
              Deposit
            </Button>
            {/* A wallet that is only a guardian has no Payments section. */}
            {navPages.includes('payments') ? (
              <Button asChild className="h-11 rounded-[10px] px-[18px]">
                <Link href={treasuryHref(smartAccountId, 'payments')}>
                  <Plus size={16} strokeWidth={2.2} />
                  New payment
                </Link>
              </Button>
            ) : null}
          </>
        }
        subtitle={
          <span className="flex items-center gap-2.5">
            {name ? (
              <span>{name}</span>
            ) : (
              <span className="font-mono">{shortAddress(smartAccountId)}</span>
            )}
            {/* Only a successful read gets a badge: a stale or failed one
                must never pass for "Active". */}
            {snapshotQuery.isSuccess ? (
              <TreasuryStatusBadge status={snapshotQuery.data.status} />
            ) : snapshotQuery.isError ? (
              <span className="text-warning text-xs">
                Could not read this treasury&apos;s status
              </span>
            ) : null}
          </span>
        }
      >
        Overview
      </PageHeading>

      {payments.kind === 'disabled' ? (
        <p className="text-muted-foreground m-0 text-sm">
          Payments aren&apos;t enabled yet.{' '}
          <Link
            className="text-info"
            href={treasuryHref(smartAccountId, 'security')}
          >
            Open Security
          </Link>
        </p>
      ) : null}

      {banners.map((shortfall) => {
        const unit = unitOf(shortfall.asset)
        if (!unit) return null
        const format = (units: bigint) =>
          formatTokenAmount(units, unit.decimals)
        return (
          <ShortfallBanner
            available={format(shortfall.available)}
            committed={format(shortfall.committed)}
            key={shortfall.asset}
            needed={format(shortfall.needed)}
            onDeposit={() =>
              openDeposit(
                supportedTokens().find(
                  (token) => token.contractId === shortfall.asset
                )?.symbol ?? null
              )
            }
            symbol={unit.symbol}
          />
        )
      })}

      <section aria-label="Balances" className="flex flex-wrap gap-4">
        {supportedTokens().map((token) => (
          <BalanceCard
            committed={committedView(token.contractId)}
            contracts={contracts}
            key={token.contractId}
            source={source}
            token={token}
          />
        ))}
      </section>

      <div
        className={cn('grid items-start gap-5', isCreator && 'xl:grid-cols-2')}
      >
        <UpcomingPanel
          state={upcomingState}
          viewAllHref={overviewSubPageHref(smartAccountId, 'upcoming')}
        />
        {isCreator ? (
          <RecentActivityPanel
            locked={
              session.active ? null : (
                <>
                  Sign in with your wallet to see the activity.{' '}
                  <button
                    className="text-info cursor-pointer font-medium"
                    onClick={() => void session.open()}
                    type="button"
                  >
                    Sign in
                  </button>
                </>
              )
            }
            state={activityState}
            viewAllHref={overviewSubPageHref(smartAccountId, 'activity')}
          />
        ) : null}
      </div>

      <div className="text-muted-foreground flex flex-wrap justify-between gap-3 text-xs">
        <span>
          Funds are held by your treasury contract on Stellar. STA never has
          custody.
        </span>
        <a
          className="text-info inline-flex items-center gap-1.5"
          href={explorerUrl('contract', smartAccountId)}
          rel="noopener noreferrer"
          target="_blank"
        >
          View treasury on Stellar Expert
          <ExternalLink aria-hidden size={12} strokeWidth={2} />
        </a>
      </div>

      <DepositDialog
        address={smartAccountId}
        initialSymbol={depositSymbol}
        onOpenChange={setDepositOpen}
        open={depositOpen}
      />
    </>
  )
}
