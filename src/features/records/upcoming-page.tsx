'use client'

import { PageHeading } from '@/components/shell/page-heading'
import { Button } from '@/components/ui/button'
import { CancelDialog } from '@/features/records/cancel-dialog'
import { cancelSignInNote } from '@/features/records/cancel-state'
import { useUpcoming } from '@/features/records/queries'
import { QueueDialog } from '@/features/records/queue-dialog'
import {
  BeneficiaryCell,
  DateCell,
  SearchableCard,
} from '@/features/records/record-table'
import type {
  RecordColumn,
  SearchableRow,
} from '@/features/records/record-table'
import { StatusPill } from '@/features/records/status-pill'
import {
  amountLabel,
  countLabel,
  dateColumnWidth,
  occurrencePaymentText,
  scheduleFrequencyText,
  scheduleNote,
  upcomingCards,
  upcomingDate,
  upcomingStatus,
  upcomingTime,
} from '@/features/records/upcoming-state'
import type { TokenUnit } from '@/features/records/upcoming-state'
import { useScheduleActions } from '@/features/records/use-schedule-actions'
import type { CancelTarget } from '@/features/records/use-schedule-actions'
import {
  useNameOf,
  useTreasuryTokens,
} from '@/features/records/use-treasury-tokens'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { useSessionFor } from '@/features/treasury/use-treasury-names'
import { shortAddress } from '@/lib/display'
import type { UpcomingSchedule, UpcomingView } from '@/lib/payments/upcoming'
import { walletCanSignIn } from '@/lib/walletCapabilities'
import { useWallet } from '@/providers/wallet-provider'

export type ScheduleActions = {
  onCancel: (target: CancelTarget) => void
  onQueue: (schedule: UpcomingSchedule) => void
  /** The schedule being queued, if any. */
  queueing: UpcomingSchedule | null
}

function Actions({
  actions,
  schedule,
  target,
}: {
  actions: ScheduleActions
  schedule: UpcomingSchedule
  target: CancelTarget
}) {
  return (
    <span className="flex justify-end gap-2">
      {schedule.queued || schedule.notServed ? null : (
        <Button
          disabled={actions.queueing !== null}
          onClick={() => actions.onQueue(schedule)}
          size="sm"
          variant="outline"
        >
          {actions.queueing?.paymentId === schedule.paymentId
            ? 'Queueing…'
            : 'Queue'}
        </Button>
      )}
      <Button
        onClick={() => actions.onCancel(target)}
        size="sm"
        variant="outline"
      >
        Cancel
      </Button>
    </span>
  )
}

/**
 * The three cards of Upcoming payments, from the upcoming view: deferred
 * payments and schedules (not windowed, each with Cancel), and the next
 * 30 days of the schedules' payments. Props only, so it renders without
 * a server. `actions` is null without a wallet: nothing can be cancelled.
 */
export function UpcomingCards({
  actions,
  nameOf,
  unitOf,
  view,
}: {
  actions: ScheduleActions | null
  nameOf: (address: string) => string | null
  unitOf: (asset: string) => TokenUnit | null
  view: UpcomingView
}) {
  const cards = upcomingCards(view)
  const asOfYear = new Date(view.asOf.closeTime).getUTCFullYear()
  const dateOf = (at: string, estimated: boolean) =>
    upcomingDate(at, estimated, {
      year: new Date(at).getUTCFullYear() !== asOfYear,
    })
  const overdue = new Set(
    view.occurrences.filter((row) => row.overdue).map((row) => row.paymentId)
  )
  const schedules = new Map(view.schedules.map((row) => [row.paymentId, row]))
  const listed = new Map<string, number>()
  for (const row of view.occurrences) {
    listed.set(row.paymentId, (listed.get(row.paymentId) ?? 0) + 1)
  }

  function people(destination: string) {
    const name = nameOf(destination)
    const short = shortAddress(destination)
    return { name, short, cell: <BeneficiaryCell name={name} short={short} /> }
  }

  function scheduleRow(
    schedule: UpcomingSchedule,
    middle: string | null
  ): SearchableRow {
    const who = people(schedule.destination)
    const amount = amountLabel(schedule.amount, unitOf(schedule.asset))
    const date = dateOf(schedule.next.at, schedule.next.estimated)
    const note = scheduleNote(schedule, listed.get(schedule.paymentId) ?? 0)
    const target: CancelTarget = {
      schedule,
      name: who.name ?? who.short,
      amount,
      date,
    }
    return {
      key: schedule.paymentId,
      search: [who.name, who.short, middle],
      cells: [
        <DateCell
          date={date}
          key="date"
          time={upcomingTime(schedule.next.at)}
        />,
        who.cell,
        note ? (
          <span className="flex min-w-0 flex-col" key="middle">
            <span className="text-neutral text-[13px]">{middle ?? '—'}</span>
            <span className="text-warning text-xs">{note}</span>
          </span>
        ) : (
          <span className="text-neutral text-[13px]" key="middle">
            {middle ?? '—'}
          </span>
        ),
        <span
          className="font-semibold whitespace-nowrap tabular-nums"
          key="amount"
        >
          {amount}
        </span>,
        <StatusPill
          key="status"
          status={upcomingStatus({
            overdue: overdue.has(schedule.paymentId),
            queued: schedule.queued,
          })}
        />,
        actions ? (
          <Actions
            actions={actions}
            key="actions"
            schedule={schedule}
            target={target}
          />
        ) : null,
      ],
    }
  }

  const nextRows: SearchableRow[] = cards.nextOccurrences.flatMap((row) => {
    const schedule = schedules.get(row.paymentId)
    if (!schedule) return []
    const who = people(row.destination)
    const payment = occurrencePaymentText(row, schedule)
    return [
      {
        key: `${row.paymentId}:${row.sequence}`,
        search: [who.name, who.short, payment],
        cells: [
          <DateCell
            date={dateOf(row.at, row.estimated)}
            key="date"
            time={upcomingTime(row.at)}
          />,
          who.cell,
          <span className="text-neutral text-[13px]" key="payment">
            {payment}
          </span>,
          <span
            className="font-semibold whitespace-nowrap tabular-nums"
            key="amount"
          >
            {amountLabel(row.amount, unitOf(row.asset))}
          </span>,
          <StatusPill key="status" status={upcomingStatus(row)} />,
        ],
      },
    ]
  })

  // The mockup's tracks. Its actions column holds Cancel (76 px); a card
  // with an unqueued schedule also shows Queue, so it gets the room for
  // both buttons.
  const actionWidth = (rows: readonly UpcomingSchedule[]) =>
    actions && rows.some((row) => !row.queued && !row.notServed) ? 152 : 76
  const action = (rows: readonly UpcomingSchedule[]): RecordColumn => ({
    label: '',
    align: 'right',
    width: `${actionWidth(rows)}px`,
  })
  const date = (label: string, dates: readonly string[]): RecordColumn => ({
    label,
    width: `${dateColumnWidth(dates)}px`,
  })
  const nextDates = (rows: readonly UpcomingSchedule[]) =>
    rows.map((row) => dateOf(row.next.at, row.next.estimated))
  const occurrenceDates = cards.nextOccurrences.map((row) =>
    dateOf(row.at, row.estimated)
  )
  // The mockup's tables scroll below 820 px (760 without actions), sized
  // for a 72 px date and a 76 px Cancel: a wider track widens the table
  // rather than squeezing the names.
  const scheduleTableWidth = (rows: readonly UpcomingSchedule[]) =>
    820 + dateColumnWidth(nextDates(rows)) - 72 + actionWidth(rows) - 76
  const beneficiary: RecordColumn = {
    label: 'Beneficiary',
    width: 'minmax(0,1.2fr)',
  }
  const middle = (label: string): RecordColumn => ({
    label,
    width: 'minmax(0,1fr)',
  })
  const amount: RecordColumn = {
    label: 'Amount',
    align: 'right',
    width: '160px',
  }
  const status: RecordColumn = {
    label: 'Status',
    align: 'right',
    width: '110px',
  }
  return (
    <div className="flex flex-col gap-6">
      <SearchableCard
        columns={[
          date('Date', nextDates(cards.deferred)),
          beneficiary,
          middle('Reference'),
          amount,
          status,
          action(cards.deferred),
        ]}
        count={countLabel('deferred', cards.deferred.length)}
        id="upcoming-deferred"
        minWidth={scheduleTableWidth(cards.deferred)}
        rows={cards.deferred.map((row) => scheduleRow(row, row.reference))}
        title="Deferred payments"
      />
      <SearchableCard
        columns={[
          date('Next', nextDates(cards.schedules)),
          beneficiary,
          middle('Frequency'),
          amount,
          status,
          action(cards.schedules),
        ]}
        count={countLabel('schedules', cards.schedules.length)}
        id="upcoming-schedules"
        minWidth={scheduleTableWidth(cards.schedules)}
        rows={cards.schedules.map((row) =>
          scheduleRow(row, scheduleFrequencyText(row))
        )}
        title="Schedules"
      />
      <SearchableCard
        columns={[
          date('Date', occurrenceDates),
          beneficiary,
          middle('Payment'),
          amount,
          status,
        ]}
        count={countLabel('next', nextRows.length)}
        id="upcoming-next"
        minWidth={760 + dateColumnWidth(occurrenceDates) - 72}
        rows={nextRows}
        title="Next 30 days of schedules"
      />
    </div>
  )
}

/** Upcoming payments, as `OverviewUpcoming.dc.html`. Everyone reads it;
 * names and references are the creator's only (user, 2026-12-21). */
export function UpcomingPage() {
  const { contracts, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const upcoming = useUpcoming(smartAccountId, wallet.address)
  const { unitOf, unitsReady } = useTreasuryTokens()
  const nameOf = useNameOf()
  const actions = useScheduleActions({ contracts, smartAccountId, wallet })
  const session = useSessionFor(wallet.address)

  return (
    <>
      <PageHeading>Upcoming payments</PageHeading>
      {upcoming.data && unitsReady ? (
        <UpcomingCards
          actions={
            wallet.address
              ? {
                  onCancel: actions.openCancel,
                  onQueue: actions.queue,
                  queueing: actions.queueing ?? null,
                }
              : null
          }
          nameOf={nameOf}
          unitOf={unitOf}
          view={upcoming.data}
        />
      ) : upcoming.isError ? (
        <p className="text-warning m-0 text-sm">
          Could not load the upcoming payments.
        </p>
      ) : (
        <p className="text-muted-foreground m-0 text-sm">Loading…</p>
      )}
      <CancelDialog
        cancelling={actions.cancelling}
        check={actions.check}
        onClose={actions.closeCancel}
        onConfirm={actions.confirmCancel}
        signInNote={cancelSignInNote({
          canSignIn: walletCanSignIn(wallet.walletName),
          sessionActive: session.active,
          sessionAvailable: session.available,
        })}
        target={actions.target}
      />
      <QueueDialog
        onClose={actions.closeQueue}
        onConfirm={actions.confirmQueue}
        target={actions.queueTarget}
      />
    </>
  )
}
