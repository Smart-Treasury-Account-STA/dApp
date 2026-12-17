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
import { paymentsState } from '@/features/security/payments-state'
import {
  useAssetDecimals,
  useAssetHolding,
  useOperationAllowed,
  useTreasurySnapshot,
} from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { explorerUrl, shortAddress } from '@/lib/display'
import type { ContractSet } from '@/lib/env'
import { treasuryHref } from '@/lib/shell'
import { simulationSourceAddress } from '@/lib/simulationSource'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import { useWallet } from '@/providers/wallet-provider'

function BalanceCard({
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
    </div>
  )
}

/**
 * A treasury's Overview, as `Main.dc.html`: its status, one balance card
 * per supported token, and the deposit address. The committed amounts,
 * upcoming payments and recent activity need payment records (slice 3).
 */
export function OverviewPage() {
  const { contracts, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  // Reads are simulations, which need a source account: the wallet once
  // connected, the configured default before, so the page reads either way.
  const source = simulationSourceAddress(wallet.address)
  const snapshotQuery = useTreasurySnapshot(source, contracts)
  const payments = paymentsState(
    useOperationAllowed(contracts.policyEngine, 'transfer'),
    useOperationAllowed(contracts.policyEngine, 'split')
  )
  const [depositOpen, setDepositOpen] = useState(false)

  return (
    <>
      <PageHeading
        actions={
          <>
            <Button
              className="h-11 rounded-[10px] px-[18px]"
              onClick={() => setDepositOpen(true)}
              variant="outline"
            >
              <ArrowDownLeft size={16} strokeWidth={2} />
              Deposit
            </Button>
            <Button asChild className="h-11 rounded-[10px] px-[18px]">
              <Link href={treasuryHref(smartAccountId, 'payments')}>
                <Plus size={16} strokeWidth={2.2} />
                New payment
              </Link>
            </Button>
          </>
        }
        subtitle={
          <span className="flex items-center gap-2.5">
            <span className="font-mono">{shortAddress(smartAccountId)}</span>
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

      <section aria-label="Balances" className="flex flex-wrap gap-4">
        {supportedTokens().map((token) => (
          <BalanceCard
            contracts={contracts}
            key={token.contractId}
            source={source}
            token={token}
          />
        ))}
      </section>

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
        onOpenChange={setDepositOpen}
        open={depositOpen}
      />
    </>
  )
}
