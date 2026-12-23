'use client'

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
import { cancelLabels } from '@/features/records/cancel-state'
import { cancelWarning } from '@/features/records/upcoming-state'
import type {
  CancelCheck,
  CancelTarget,
} from '@/features/records/use-schedule-actions'
import { walletApprovalCountLabel } from '@/lib/display'

/**
 * "Cancel this payment?" / "Cancel this schedule?", as
 * `OverviewCancel.dc.html`. The button is offered only once the check has
 * passed; a refusal is stated in its place.
 */
export function CancelDialog({
  cancelling,
  check,
  onClose,
  onConfirm,
  signInNote,
  target,
}: {
  cancelling: boolean
  check: CancelCheck | { kind: 'error'; reason: string }
  onClose: () => void
  onConfirm: () => void
  /** Said when the wallet will ask to sign in before the approval. */
  signInNote: string | null
  target: CancelTarget | null
}) {
  const labels = cancelLabels(target?.schedule.kind ?? 'deferred')
  const warning = target
    ? target.schedule.kind === 'recurring'
      ? cancelWarning({
          kind: 'recurring',
          name: target.name,
          amount: target.amount,
          schedule: target.schedule,
        })
      : cancelWarning({
          kind: 'deferred',
          name: target.name,
          amount: target.amount,
          date: target.date,
        })
    : ''

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open={target !== null}>
      <DialogContent className="max-w-[480px] gap-5">
        <DialogHeader>
          <DialogTitle className="text-xl">{labels.title}</DialogTitle>
          <DialogDescription className="sr-only">
            Cancels it on chain. It never runs again.
          </DialogDescription>
        </DialogHeader>

        <WarningNote>{warning}</WarningNote>

        {check.kind === 'checking' ? (
          <p className="text-muted-foreground m-0 flex items-center gap-2 text-[13px]">
            <Loader2 aria-hidden className="animate-spin" size={14} />
            Checking that this wallet can cancel it…
          </p>
        ) : check.kind === 'refused' || check.kind === 'error' ? (
          <p
            className="text-danger m-0 text-[13px] leading-normal"
            role="alert"
          >
            {check.reason}
          </p>
        ) : null}

        {check.kind === 'ready' && signInNote ? (
          <p className="text-muted-foreground m-0 text-[13px] leading-normal">
            {signInNote}
          </p>
        ) : null}

        <div className="border-muted flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <span className="text-muted-foreground text-[13px]">
            {walletApprovalCountLabel(1)}
          </span>
          <Button
            className="h-11 rounded-[10px] px-5"
            disabled={check.kind !== 'ready' || cancelling}
            onClick={onConfirm}
            variant="destructive"
          >
            {cancelling ? (
              <Loader2 aria-hidden className="animate-spin" size={16} />
            ) : null}
            {cancelling ? 'Approve in your wallet' : labels.action}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
