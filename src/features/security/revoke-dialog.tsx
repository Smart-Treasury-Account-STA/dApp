'use client'

import { useRef, useState } from 'react'

import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { WarningNote } from '@/features/members/member-dialogs'
import { formatWhen } from '@/features/members/members-state'
import { recordKeys } from '@/features/records/queries'
import { sessionForRecords } from '@/features/records/record-session'
import { postIntentCancellation } from '@/features/records/records-client'
import {
  type RevokeRowStatus,
  describeWriteError,
  revokeProgress,
  revokeSignInNote,
  revokeStep,
  runRevocations,
} from '@/features/security/security-state'
import { useAssetDecimals, useAssetSymbol } from '@/features/treasury/queries'
import { useSessionFor } from '@/features/treasury/use-treasury-names'
import {
  formatTokenAmount,
  shortAddress,
  walletApprovalCountLabel,
} from '@/lib/display'
import type { ContractSet } from '@/lib/env'
import { estimateLedgerTime, retentionDays } from '@/lib/ledgerClock'
import { describeReceipt, isConfirmed } from '@/lib/receipt'
import type { RelayerJobRecord } from '@/lib/relayer/types'
import type { ScheduledIntentRecord } from '@/lib/scheduledIntents'
import { getLatestLedger, loadScheduledIntent } from '@/lib/stellarClient'
import { cancelScheduledPaymentOperation } from '@/lib/treasuryWrites'
import { walletCanSignIn } from '@/lib/walletCapabilities'
import { executeWriteOperation, walletSigner } from '@/lib/writeAuth'

type RowStatus = RevokeRowStatus

function statusText(status: RowStatus): string {
  switch (status.kind) {
    case 'waiting':
      return 'Waiting'
    case 'signing':
      return 'Approve in your wallet'
    case 'cancelled':
      return 'Cancelled'
    case 'skipped':
      return 'No longer active (skipped)'
    case 'failed':
      return `Failed (${status.reason})`
  }
}

const statusTone: Record<RowStatus['kind'], string> = {
  waiting: 'text-muted-foreground',
  signing: 'text-info',
  cancelled: 'text-success',
  skipped: 'text-muted-foreground',
  failed: 'text-danger',
}

function ScheduleRow({
  intent,
  latestLedger,
  nextDueLedger,
  readAt,
  status,
}: {
  intent: ScheduledIntentRecord
  latestLedger: number
  nextDueLedger: number | null
  /** Unix milliseconds: when `latestLedger` was read. */
  readAt: number
  status: RowStatus
}) {
  const decimalsQuery = useAssetDecimals(intent.asset ?? '')
  const symbolQuery = useAssetSymbol(intent.asset ?? '')
  const amount =
    intent.amount !== null && decimalsQuery.data !== undefined
      ? `${formatTokenAmount(intent.amount, decimalsQuery.data)} ${symbolQuery.data ?? ''}`.trim()
      : null
  // The relayer's next run when it runs this schedule, otherwise the start
  // of one that has not started yet. Nothing is guessed beyond that.
  const nextLedger =
    nextDueLedger ??
    (intent.startLedger !== null && intent.startLedger > latestLedger
      ? intent.startLedger
      : null)
  const next =
    nextLedger !== null
      ? formatWhen(
          estimateLedgerTime(nextLedger, {
            referenceLedger: latestLedger,
            referenceCloseTime: readAt / 1000,
          })
        )
      : null

  return (
    <li className="border-muted flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-3.5 py-3 last:border-b-0">
      <span className="flex min-w-0 flex-[1_1_200px] flex-col gap-0.5">
        {intent.unreadable || !intent.destination ? (
          <span className="text-warning text-[13px] font-medium">
            Could not read this scheduled payment
          </span>
        ) : (
          <span className="font-mono text-[13px]">
            {shortAddress(intent.destination)}
          </span>
        )}
        <span className="text-muted-foreground text-xs">
          {[amount, next ? `Next ${next}` : null].filter(Boolean).join(' · ') ||
            '—'}
        </span>
      </span>
      <span
        className={`text-xs font-medium ${statusTone[status.kind]}`}
        role="status"
      >
        {statusText(status)}
      </span>
    </li>
  )
}

/**
 * "Revoke all automations?": one `cancel_scheduled_payment` per schedule,
 * each its own transaction, confirmed before the next starts (the user's
 * decision of 2026-12-21). Every schedule is listed before the first
 * prompt. Just before each prompt the schedule is read again, and one
 * cancelled, used up or ended meanwhile is skipped. A failure marks its row
 * and the run goes on, so one schedule never blocks the others; Stop ends
 * the run before the next prompt, and Retry failed tries the failed ones
 * again. The window never says everything was revoked while one failed.
 */
export function RevokeDialog({
  contracts,
  intents,
  latestLedger,
  onClose,
  partial,
  readAt,
  relayerJobs,
  retentionLedgers,
  smartAccountId,
  walletAddress,
  walletName,
}: {
  contracts: ContractSet
  /** The schedules to cancel, fixed when the window opened; null closes it. */
  intents: ScheduledIntentRecord[] | null
  latestLedger: number
  onClose: () => void
  /** The event scan stopped early: the list may miss some schedules. */
  partial: boolean
  /** Unix milliseconds: when the list was read. */
  readAt: number
  relayerJobs: readonly RelayerJobRecord[]
  retentionLedgers: number | undefined
  smartAccountId: string
  walletAddress: string | null
  /** The connected wallet's kit name, to know whether it can sign in. */
  walletName: string | null
}) {
  const queryClient = useQueryClient()
  const session = useSessionFor(walletAddress)
  const [statuses, setStatuses] = useState<Record<string, RowStatus>>({})
  const [running, setRunning] = useState(false)
  const stopRequested = useRef(false)
  // Whether a wallet session was had for this run: what recording each
  // cancellation needs.
  const recordable = useRef(false)
  const [stopping, setStopping] = useState(false)
  const list = intents ?? []
  const statusOf = (intentId: string): RowStatus =>
    statuses[intentId] ?? { kind: 'waiting' }
  const progress = revokeProgress(
    list.map((intent) => intent.intentId),
    statuses
  )
  const days = retentionDays(retentionLedgers)

  function close() {
    if (running) return
    setStatuses({})
    onClose()
  }

  /** Cancels one schedule, or skips it when it can no longer run. Throws
   * with the reason it failed, refused or was not confirmed. */
  async function attempt(intentId: string): Promise<'cancelled' | 'skipped'> {
    if (!walletAddress) throw new Error('Connect a wallet first.')
    // A schedule that cannot be read now is still attempted: it may run,
    // and the contract refuses a cancellation that cannot apply.
    const fresh = await loadScheduledIntent(
      walletAddress,
      intentId,
      contracts
    ).catch(() => null)
    if (fresh && revokeStep(fresh, await getLatestLedger()) === 'skip') {
      return 'skipped'
    }
    const receipt = await executeWriteOperation(
      cancelScheduledPaymentOperation({ intentId, contracts }),
      walletSigner(walletAddress),
      contracts
    )
    if (!isConfirmed(receipt)) {
      throw new Error(
        describeReceipt(receipt, {
          confirmedTitle: 'Cancelled',
          submittedTitle: 'Submitted, not confirmed yet',
        }).title
      )
    }
    // Recorded by its intent (the server finds the order, however old),
    // which blocks its relayer job at once. Never an error: the cancel
    // happened on chain whatever the record says.
    if (recordable.current) {
      void postIntentCancellation(smartAccountId, intentId, receipt.hash).then(
        (result) => {
          if (!result.ok) {
            console.warn('The cancellation was not recorded:', result.error)
          }
        }
      )
    }
    return 'cancelled'
  }

  async function run() {
    if (!walletAddress || progress.next.length === 0) return
    stopRequested.current = false
    setStopping(false)
    setRunning(true)
    try {
      recordable.current = await openRecordSession(walletAddress)
      await runRevocations({
        intentIds: progress.next,
        attempt,
        describe: describeWriteError,
        onStatus: (intentId, status) =>
          setStatuses((previous) => ({ ...previous, [intentId]: status })),
        shouldStop: () => stopRequested.current,
      })
    } finally {
      setRunning(false)
      void queryClient.invalidateQueries({ queryKey: ['treasury'] })
      void queryClient.invalidateQueries({
        queryKey: ['relayer-jobs', smartAccountId],
      })
      void queryClient.invalidateQueries({
        queryKey: recordKeys.all(smartAccountId),
      })
    }
  }

  /** A wallet session to record the cancellations (one sign-in prompt
   * when there is none). False when none can be had: the cancels still
   * run, unrecorded until the indexer finds them. */
  async function openRecordSession(address: string): Promise<boolean> {
    try {
      await sessionForRecords({
        address,
        queryClient,
        required: true,
        walletName,
      })
      return true
    } catch {
      return false
    }
  }

  const signInNote = revokeSignInNote({
    canSignIn: walletCanSignIn(walletName),
    sessionActive: session.active,
    sessionAvailable: session.available,
  })
  const count = list.length
  const runLabel =
    progress.nextKind === 'retry'
      ? `Retry failed (${walletApprovalCountLabel(progress.next.length)})`
      : progress.nextKind === 'continue'
        ? `Continue (${walletApprovalCountLabel(progress.next.length)})`
        : `Revoke automations (${walletApprovalCountLabel(count)})`
  const footer = progress.done
    ? 'Done.'
    : progress.nextKind === 'retry'
      ? progress.failed === 1
        ? '1 scheduled payment could not be cancelled and may still run.'
        : `${progress.failed} scheduled payments could not be cancelled and may still run.`
      : 'One wallet approval per scheduled payment.'

  return (
    <Dialog onOpenChange={(next) => !next && close()} open={intents !== null}>
      <DialogContent className="max-w-[560px] gap-5">
        <DialogHeader>
          <DialogTitle className="text-xl">Revoke all automations?</DialogTitle>
          <DialogDescription className="sr-only">
            Cancels every scheduled payment listed, one wallet approval each.
          </DialogDescription>
        </DialogHeader>

        <WarningNote>
          {count === 1
            ? 'The scheduled payment is blocked permanently. Immediate payments keep working.'
            : `The ${count} scheduled payments are blocked permanently. Immediate payments keep working.`}
        </WarningNote>

        <div className="grid gap-2">
          <ul
            aria-label="Scheduled payments to revoke"
            className="border-muted m-0 max-h-[320px] list-none overflow-y-auto rounded-xl border p-0"
          >
            {list.map((intent) => (
              <ScheduleRow
                intent={intent}
                key={intent.intentId}
                latestLedger={latestLedger}
                readAt={readAt}
                nextDueLedger={
                  relayerJobs.find((job) => job.intentId === intent.intentId)
                    ?.nextDueLedger ?? null
                }
                status={statusOf(intent.intentId)}
              />
            ))}
          </ul>
          <span className="text-muted-foreground text-xs leading-normal">
            {days
              ? `Lists the scheduled payments created in the last ${days} days and those the relayer runs.`
              : 'Lists the scheduled payments the network still has events for and those the relayer runs.'}{' '}
            An older one the relayer does not run is not listed.
            {partial
              ? ' Not every recent event could be read, so this list may be incomplete.'
              : null}
          </span>
        </div>

        <div className="border-muted flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <span className="grid max-w-[280px] gap-1.5 text-[13px] leading-snug">
            <span
              className={
                progress.nextKind === 'retry'
                  ? 'text-danger font-medium'
                  : 'text-muted-foreground'
              }
            >
              {footer}
            </span>
            {signInNote && !progress.done ? (
              <span className="text-muted-foreground">{signInNote}</span>
            ) : null}
          </span>
          {progress.done ? (
            <Button className="h-11 rounded-[10px] px-5" onClick={close}>
              Close
            </Button>
          ) : (
            <span className="flex flex-wrap items-center gap-2">
              {running ? (
                <Button
                  className="h-11 rounded-[10px] px-5"
                  disabled={stopping}
                  onClick={() => {
                    stopRequested.current = true
                    setStopping(true)
                  }}
                  variant="outline"
                >
                  {stopping ? 'Stopping…' : 'Stop after this one'}
                </Button>
              ) : null}
              <Button
                className="h-11 rounded-[10px] px-5"
                disabled={running || !walletAddress}
                onClick={() => void run()}
                variant="destructive"
              >
                {running ? <Loader2 className="size-4 animate-spin" /> : null}
                {running ? 'Revoking…' : runLabel}
              </Button>
            </span>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
