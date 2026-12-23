'use client'

import { useId } from 'react'
import type { ReactNode } from 'react'

import Link from 'next/link'

import { Loader2, TriangleAlert } from 'lucide-react'

import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Button } from '@/components/ui/button'
import type { PayGate } from '@/features/payments/payment-state'
import { formatTokenAmount } from '@/lib/display'
import { cn } from '@/lib/utils'

export const cardClass =
  'border-border bg-card flex flex-col rounded-2xl border p-6 max-sm:p-4'

/**
 * The New payment boards' row, as the mockup: Details and Summary share it
 * 3 to 2 (`flex: 3 1 520px` and `2 1 320px`), 24 px apart, and wrap when
 * it is too narrow for both. Details is a container, so its field rows
 * break on its own width, not the viewport's.
 */
export const PAYMENT_ROW = 'flex flex-wrap gap-6'
export const DETAILS_SHARE = '@container min-w-0 flex-[3_1_520px]'
export const SUMMARY_SHARE = 'min-w-0 flex-[2_1_320px]'
/** Two fields side by side once Details fits two 200 px fields and the
 * 16 px between them (`flex: 1 1 200px`), stacked below that. */
export const FIELD_PAIR = 'grid items-start gap-4 @min-[416px]:grid-cols-2'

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
      <span className="text-muted-foreground text-lg font-normal">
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
    <div className="flex items-start justify-between gap-4 text-sm">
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

/** The Summary's caution, as `NewPayment.dc.html`: "won't be covered". */
function SummaryWarning({ children }: { children: ReactNode }) {
  return (
    <p className="bg-caution-soft text-caution m-0 flex gap-2.5 rounded-[10px] px-3.5 py-3 text-[13px] leading-[1.45]">
      <TriangleAlert
        aria-hidden
        className="text-caution-icon mt-px shrink-0"
        size={16}
        strokeWidth={1.8}
      />
      <span>{children}</span>
    </p>
  )
}

/**
 * The Summary aside, as `NewPayment.dc.html`: what is sent, the rows, an
 * optional warning, then "Pay" (pinned to the bottom when the aside is
 * stretched), with the reason it is disabled, and "Cancel".
 */
export function PaymentSummary({
  amount,
  amountLabel,
  cancelHref,
  className,
  connected,
  gate,
  onPay,
  payLabel = 'Pay',
  rowGap = 'normal',
  rows,
  securityHref,
  staging,
  submitting,
  warning = null,
}: {
  amount: ReactNode
  amountLabel: string
  cancelHref: string
  /** The aside's share of the row (`SUMMARY_SHARE`). */
  className?: string
  connected: boolean
  gate: PayGate
  onPay: () => void
  /** The button's words: "Pay", or "Schedule payment(s)" for later. */
  payLabel?: string
  /** 10 px between rows; 12 px on the scheduled board. */
  rowGap?: 'normal' | 'loose'
  rows: ReactNode
  securityHref: string
  staging: boolean
  submitting: boolean
  /** Shown under the rows, in the caution box. */
  warning?: string | null
}) {
  const connectWallet = useConnectWallet()
  const reasonId = useId()
  const busy = staging || submitting

  return (
    <aside
      aria-labelledby={`${reasonId}-title`}
      className={cn(cardClass, 'gap-[18px]', className)}
    >
      <h2 className="m-0 text-[15px] font-semibold" id={`${reasonId}-title`}>
        Summary
      </h2>
      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground text-[13px]">{amountLabel}</span>
        {amount}
      </div>
      <dl
        className={cn(
          'm-0 flex flex-col',
          rowGap === 'loose' ? 'gap-3' : 'gap-2.5'
        )}
      >
        {rows}
      </dl>
      {warning ? <SummaryWarning>{warning}</SummaryWarning> : null}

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
            className="h-12 w-full rounded-[10px] text-[15px] font-semibold"
            disabled={!gate.ok || busy}
            onClick={onPay}
          >
            {busy ? (
              <Loader2 aria-hidden className="size-4 animate-spin" />
            ) : null}
            {staging ? 'Checking…' : submitting ? 'Awaiting wallet…' : payLabel}
          </Button>
        ) : (
          <Button
            className="h-12 w-full rounded-[10px] text-[15px] font-semibold"
            onClick={() => void connectWallet()}
          >
            Connect wallet to {payLabel === 'Pay' ? 'pay' : 'schedule'}
          </Button>
        )}
        <Link
          className="text-neutral hover:text-foreground self-center text-sm font-medium"
          href={cancelHref}
        >
          Cancel
        </Link>
      </div>
    </aside>
  )
}
