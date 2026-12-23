import type { ReactNode } from 'react'

import Link from 'next/link'

import { AlertTriangle } from 'lucide-react'

import type { ActivityRow } from '@/features/records/activity-state'
import { StatusPill } from '@/features/records/status-pill'
import type { StatusTone } from '@/features/records/upcoming-state'
import { cn } from '@/lib/utils'

/** The Overview panels' frame: a card with its h2, "View all", and the
 * rows, an empty line, or why there are none. */
function Panel({
  children,
  id,
  title,
  viewAllHref,
}: {
  children: ReactNode
  id: string
  title: string
  viewAllHref: string | null
}) {
  return (
    <section
      aria-labelledby={id}
      className="border-border bg-card flex min-w-0 flex-col rounded-2xl border p-5"
    >
      <div className="flex items-center justify-between gap-3 pb-3">
        <h2 className="m-0 text-base font-semibold" id={id}>
          {title}
        </h2>
        {viewAllHref ? (
          <Link className="text-info text-sm font-medium" href={viewAllHref}>
            View all
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  )
}

function PanelNote({
  children,
  tone = 'muted',
}: {
  children: ReactNode
  tone?: 'muted' | 'warning'
}) {
  return (
    <p
      className={cn(
        'border-muted m-0 border-t py-4 text-sm',
        tone === 'warning' ? 'text-warning' : 'text-muted-foreground'
      )}
    >
      {children}
    </p>
  )
}

export type UpcomingPanelRow = {
  key: string
  date: string
  name: string
  /** An address, not a name: set in mono. */
  nameIsAddress: boolean
  kind: 'Recurring' | 'Scheduled'
  lowBalance: boolean
  amount: string
  status: { label: string; tone: StatusTone }
}

export type PanelState<T> =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'rows'; rows: T[] }

/** "Upcoming payments", as `Main.dc.html`: the next payments, flagged
 * where the balance today would not cover them. */
export function UpcomingPanel({
  state,
  viewAllHref,
}: {
  state: PanelState<UpcomingPanelRow>
  viewAllHref: string
}) {
  return (
    <Panel
      id="overview-upcoming"
      title="Upcoming payments"
      viewAllHref={viewAllHref}
    >
      {state.kind === 'loading' ? (
        <PanelNote>Loading…</PanelNote>
      ) : state.kind === 'error' ? (
        <PanelNote tone="warning">{state.message}</PanelNote>
      ) : state.rows.length === 0 ? (
        <PanelNote>No payments in the next 30 days.</PanelNote>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {state.rows.map((row) => {
            const flag = row.lowBalance ? (
              <span
                className="text-warning inline-flex items-center gap-1 text-xs font-medium"
                title="Projected balance too low"
              >
                <AlertTriangle aria-hidden size={14} />
                Low balance
              </span>
            ) : null
            return (
              <li
                className="border-muted flex items-center gap-4 border-t py-3"
                key={row.key}
              >
                <span className="text-muted-foreground w-14 shrink-0 text-sm tabular-nums">
                  {row.date}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span
                    className={cn(
                      'truncate text-sm font-semibold',
                      row.nameIsAddress && 'font-mono'
                    )}
                  >
                    {row.name}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {row.kind}
                  </span>
                  {flag ? <span className="sm:hidden">{flag}</span> : null}
                </span>
                <span className="hidden w-[104px] shrink-0 sm:flex">
                  {flag}
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-4">
                  <span className="text-right text-sm font-medium tabular-nums sm:min-w-32">
                    {row.amount}
                  </span>
                  <span className="flex justify-end sm:w-24">
                    <StatusPill status={row.status} />
                  </span>
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}

/** "Recent activity", as `Main.dc.html`: the creator's latest records. */
export function RecentActivityPanel({
  locked,
  state,
  viewAllHref,
}: {
  /** Shown instead of the rows when the creator has no session yet. */
  locked: ReactNode | null
  state: PanelState<ActivityRow>
  viewAllHref: string
}) {
  return (
    <Panel
      id="overview-activity"
      title="Recent activity"
      viewAllHref={locked ? null : viewAllHref}
    >
      {locked ? (
        <PanelNote>{locked}</PanelNote>
      ) : state.kind === 'loading' ? (
        <PanelNote>Loading…</PanelNote>
      ) : state.kind === 'error' ? (
        <PanelNote tone="warning">{state.message}</PanelNote>
      ) : state.rows.length === 0 ? (
        <PanelNote>Nothing to show.</PanelNote>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {state.rows.map((row) => (
            <li
              className="border-muted flex items-center gap-4 border-t py-3"
              key={row.id}
            >
              <span className="text-muted-foreground w-14 shrink-0 text-sm tabular-nums">
                {row.date}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-sm font-semibold">
                  {row.title}
                </span>
                <span className="text-muted-foreground truncate text-xs">
                  {row.sub}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-4">
                {row.amount ? (
                  <span
                    className={cn(
                      'text-right text-sm font-medium tabular-nums',
                      row.amount.tone === 'in' && 'text-success',
                      row.amount.tone === 'plain' && 'text-muted-foreground'
                    )}
                  >
                    {row.amount.text}
                  </span>
                ) : null}
                <span className="flex justify-end sm:w-24">
                  <StatusPill status={row.status} />
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

/** The warning above the balances, as `Main.dc.html`: one per token whose
 * committed payments the balance does not cover. */
export function ShortfallBanner({
  available,
  committed,
  needed,
  onDeposit,
  symbol,
}: {
  available: string
  committed: string
  needed: string
  onDeposit: () => void
  symbol: string
}) {
  return (
    <div
      className="border-warning/30 bg-warning-soft text-warning flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl border px-4 py-3 text-sm"
      role="status"
    >
      <AlertTriangle aria-hidden className="mt-0.5 shrink-0" size={16} />
      <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
        <strong className="font-semibold">
          {needed} {symbol} needed for upcoming payments
        </strong>
        <span className="tabular-nums">
          Payments committed in the next 30 days total {committed} {symbol}.
          Available: {available} {symbol}.
        </span>
      </div>
      <button
        className="shrink-0 cursor-pointer font-semibold underline underline-offset-2 max-sm:ml-7"
        onClick={onDeposit}
        type="button"
      >
        Deposit {symbol}
      </button>
    </div>
  )
}
