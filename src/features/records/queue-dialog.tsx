'use client'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { WarningNote } from '@/features/members/member-dialogs'
import { queueWording } from '@/features/records/upcoming-state'
import type { UpcomingSchedule } from '@/lib/payments/upcoming'

/**
 * Asked before queueing a schedule without saved dates: the relayer would
 * pay each payment as soon as the network allows, not on the dates
 * Upcoming shows. A schedule with dates is queued without it.
 */
export function QueueDialog({
  onClose,
  onConfirm,
  target,
}: {
  onClose: () => void
  onConfirm: () => void
  target: UpcomingSchedule | null
}) {
  const warning = target ? queueWording(target.plan).warning : null

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open={target !== null}>
      <DialogContent className="max-w-[480px] gap-5">
        <DialogHeader>
          <DialogTitle className="text-xl">
            Queue without saved dates?
          </DialogTitle>
          <DialogDescription className="sr-only">
            The relayer would pay as soon as the network allows.
          </DialogDescription>
        </DialogHeader>

        {warning ? <WarningNote>{warning}</WarningNote> : null}

        <div className="border-muted flex flex-wrap items-center justify-end gap-3 border-t pt-4">
          <Button
            className="h-11 rounded-[10px] px-5"
            onClick={onClose}
            variant="outline"
          >
            Keep unqueued
          </Button>
          <Button className="h-11 rounded-[10px] px-5" onClick={onConfirm}>
            Queue
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
