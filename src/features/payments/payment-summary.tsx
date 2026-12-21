'use client'

import { useId } from 'react'
import type { ReactNode } from 'react'

import Link from 'next/link'

import { Loader2 } from 'lucide-react'

import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Button } from '@/components/ui/button'
import type { PayGate } from '@/features/payments/payment-state'
import { formatTokenAmount } from '@/lib/display'
import { cn } from '@/lib/utils'

export const cardClass =
  'border-border bg-card flex flex-col rounded-2xl border p-6 max-sm:p-4'

/** An amount in the token's unit, cut to the cent; "…" while the decimals
 * are read, and a faint 0.00 while nothing usable is typed. */
export function SummaryAmount({
  decimals,
  symbol,
  units,
}: {
  decimals: number | null
  symbol: string
  units: bigint | null
}) {
  return (
    <span className="flex items-baseline gap-2">
      <span
        className={cn(
          'text-[32px] leading-tight font-semibold tabular-nums',
          units === null && 'text-faint'
        )}
      >
        {decimals === null ? '…' : formatTokenAmount(units ?? 0n, decimals)}
      </span>
      <span className="text-muted-foreground text-base font-semibold">
        {symbol}
      </span>
    </span>
  )
}

export function SummaryRow({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="border-muted flex items-start justify-between gap-4 border-t py-3 text-sm">
      <dt className="text-muted-foreground shrink-0">{label}</dt>
      <dd className="m-0 min-w-0 text-right font-medium wrap-anywhere">
        {children}
      </dd>
    </div>
  )
}

/** "Balance after": cut to the cent, in red below zero, "…" while the
 * balance is read and a plain statement when it could not be. */
export function BalanceAfterValue({
  after,
  balanceKind,
  decimals,
  symbol,
}: {
  after: bigint | null
  balanceKind: 'loading' | 'unreadable' | 'known'
  decimals: number | null
  symbol: string
}) {
  if (balanceKind === 'unreadable') {
    return (
      <span className="text-warning font-normal">
        Could not read the balance
      </span>
    )
  }
  if (after === null || decimals === null) {
    return <span className="text-faint">—</span>
  }
  return (
    <span className={cn('tabular-nums', after < 0n && 'text-danger')}>
      {formatTokenAmount(after, decimals)} {symbol}
    </span>
  )
}

/**
 * The Summary aside, as `NewPayment.dc.html`: what is sent, the rows, then
 * "Pay" pinned to the bottom, with the reason it is disabled, and "Cancel".
 */
export function PaymentSummary({
  amount,
  amountLabel,
  cancelHref,
  connected,
  gate,
  onPay,
  rows,
  securityHref,
  staging,
  submitting,
}: {
  amount: ReactNode
  amountLabel: string
  cancelHref: string
  connected: boolean
  gate: PayGate
  onPay: () => void
  rows: ReactNode
  securityHref: string
  staging: boolean
  submitting: boolean
}) {
  const connectWallet = useConnectWallet()
  const reasonId = useId()
  const busy = staging || submitting

  return (
    <aside
      aria-labelledby={`${reasonId}-title`}
      className={cn(cardClass, 'gap-5')}
    >
      <h2 className="m-0 text-base font-semibold" id={`${reasonId}-title`}>
        Summary
      </h2>
      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground text-[13px]">{amountLabel}</span>
        {amount}
      </div>
      <dl className="m-0 flex flex-col">{rows}</dl>

      <div className="mt-auto flex flex-col gap-3 pt-2">
        {/* With no wallet the button connects one; the reason would only
            repeat it. */}
        {connected && !gate.ok ? (
          <p
            aria-live="polite"
            className="text-muted-foreground m-0 text-[13px] leading-normal"
            id={reasonId}
          >
            {gate.reason}
            {gate.field === 'operation' || gate.field === 'token' ? (
              <>
                {' '}
                <Link className="text-info font-medium" href={securityHref}>
                  Open Security
                </Link>
              </>
            ) : null}
          </p>
        ) : null}
        {connected ? (
          <Button
            aria-describedby={!gate.ok ? reasonId : undefined}
            className="h-11 w-full rounded-[10px]"
            disabled={!gate.ok || busy}
            onClick={onPay}
          >
            {busy ? (
              <Loader2 aria-hidden className="size-4 animate-spin" />
            ) : null}
            {staging ? 'Checking…' : submitting ? 'Awaiting wallet…' : 'Pay'}
          </Button>
        ) : (
          <Button
            className="h-11 w-full rounded-[10px]"
            onClick={() => void connectWallet()}
          >
            Connect wallet to pay
          </Button>
        )}
        <Link
          className="text-muted-foreground hover:text-foreground self-center text-sm font-medium"
          href={cancelHref}
        >
          Cancel
        </Link>
      </div>
    </aside>
  )
}
