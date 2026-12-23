'use client'

import { useState } from 'react'
import type { ReactNode } from 'react'

import { PageHeading } from '@/components/shell/page-heading'
import { Button } from '@/components/ui/button'
import {
  activityRow,
  distinctListings,
  searchActivity,
} from '@/features/records/activity-state'
import type { ActivityRow } from '@/features/records/activity-state'
import { useActivity } from '@/features/records/queries'
import {
  DateCell,
  RecordTable,
  SearchField,
} from '@/features/records/record-table'
import type { ActivityFilter } from '@/features/records/records-client'
import { StatusPill } from '@/features/records/status-pill'
import { useActivityContext } from '@/features/records/use-treasury-tokens'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { useSessionFor } from '@/features/treasury/use-treasury-names'
import { explorerUrl, shortAddress } from '@/lib/display'
import { cn } from '@/lib/utils'
import { useWallet } from '@/providers/wallet-provider'

const FILTERS: { id: ActivityFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'payments', label: 'Payments' },
  { id: 'deposits', label: 'Deposits' },
  { id: 'changes', label: 'Changes' },
]

function FilterPills({
  filter,
  onChange,
}: {
  filter: ActivityFilter
  onChange: (filter: ActivityFilter) => void
}) {
  return (
    <div aria-label="Show" className="flex flex-wrap gap-2" role="group">
      {FILTERS.map((option) => (
        <button
          aria-pressed={option.id === filter}
          className={cn(
            'focus-visible:ring-ring h-8 cursor-pointer rounded-full border px-3 text-[13px] font-medium outline-none focus-visible:ring-2',
            option.id === filter
              ? 'border-primary bg-primary-soft text-info'
              : 'border-border-strong bg-card text-foreground hover:bg-background'
          )}
          key={option.id}
          onClick={() => onChange(option.id)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** The Activity table, as `OverviewActivity.dc.html`. Props only, so it
 * renders without a server. */
export function ActivityTable({ rows }: { rows: ActivityRow[] }) {
  return (
    <RecordTable
      columns={[
        { label: 'Date', width: '72px' },
        { label: 'Description', width: 'minmax(0,1fr)' },
        { label: 'Amount', align: 'right', width: '150px' },
        { label: 'Status', align: 'right', width: '110px' },
        { label: 'Transaction', align: 'right', width: '110px' },
      ]}
      label="Activity"
      minWidth={760}
      rows={rows.map((row) => ({
        key: row.id,
        cells: [
          <DateCell date={row.date} key="date" time={row.time} />,
          <span className="flex min-w-0 flex-col" key="description">
            <span className="font-medium">{row.title}</span>
            <span className="text-muted-foreground text-xs">{row.sub}</span>
          </span>,
          row.amount ? (
            <span
              className={cn(
                'font-semibold whitespace-nowrap tabular-nums',
                row.amount.tone === 'in' && 'text-success',
                row.amount.tone === 'plain' && 'text-muted-foreground'
              )}
              key="amount"
            >
              {row.amount.text}
            </span>
          ) : (
            <span className="text-muted-foreground" key="amount">
              —
            </span>
          ),
          <StatusPill key="status" status={row.status} />,
          row.txHash ? (
            <a
              aria-label={`View transaction ${shortAddress(row.txHash)} on the explorer`}
              className="text-info font-mono text-xs"
              href={explorerUrl('tx', row.txHash)}
              key="tx"
              rel="noopener noreferrer"
              target="_blank"
            >
              {shortAddress(row.txHash)}
            </a>
          ) : (
            <span className="text-muted-foreground" key="tx">
              —
            </span>
          ),
        ],
      }))}
    />
  )
}

function Note({ children }: { children: ReactNode }) {
  return (
    <p className="text-muted-foreground border-border bg-card m-0 rounded-2xl border px-5 py-6 text-sm">
      {children}
    </p>
  )
}

/**
 * Activity: the treasury's payments, deposits and changes, newest first,
 * 50 at a time. The creator's only, behind their wallet session (user,
 * 2026-12-21). The search covers the rows loaded so far.
 */
export function ActivityPage() {
  const { record, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const isCreator =
    wallet.address !== null && wallet.address === record.ownerAddress
  const session = useSessionFor(wallet.address)
  const [filter, setFilter] = useState<ActivityFilter>('all')
  const [query, setQuery] = useState('')
  const activity = useActivity({
    enabled: isCreator && session.active,
    filter,
    smartAccountId,
    viewer: wallet.address,
  })
  const context = useActivityContext()
  const rows = distinctListings(
    (activity.data?.pages ?? []).flatMap((page) => page.items)
  ).map((item) => activityRow(item, context))
  const shown = searchActivity(rows, query)

  return (
    <>
      <PageHeading
        actions={
          isCreator && session.active ? (
            <div className="flex flex-wrap items-center gap-3">
              <FilterPills filter={filter} onChange={setFilter} />
              <SearchField
                className="w-[200px]"
                label="Search the activity"
                onChange={setQuery}
                value={query}
              />
            </div>
          ) : null
        }
      >
        Activity
      </PageHeading>

      {!wallet.address ? (
        <Note>Connect the creator&apos;s wallet to see the activity.</Note>
      ) : !isCreator ? (
        <Note>The activity is visible to the treasury creator only.</Note>
      ) : !session.active ? (
        <Note>
          Sign in with your wallet to see the activity.{' '}
          <button
            className="text-info cursor-pointer font-medium"
            onClick={() => void session.open()}
            type="button"
          >
            Sign in
          </button>
        </Note>
      ) : activity.isError ? (
        <p className="text-warning m-0 text-sm">Could not load the activity.</p>
      ) : !activity.data || !context.unitsReady ? (
        <p className="text-muted-foreground m-0 text-sm">Loading…</p>
      ) : (
        <section
          aria-label="Activity"
          className="border-border bg-card min-w-0 rounded-2xl border py-2"
        >
          <ActivityTable rows={shown} />
          {activity.hasNextPage ? (
            <div className="border-muted flex justify-center border-t p-4">
              <Button
                disabled={activity.isFetchingNextPage}
                onClick={() => void activity.fetchNextPage()}
                variant="outline"
              >
                {activity.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </Button>
            </div>
          ) : null}
        </section>
      )}
    </>
  )
}
