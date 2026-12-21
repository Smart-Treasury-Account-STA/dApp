'use client'

import { Loader2, TriangleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { walletApprovalCountLabel } from '@/lib/display'
import type { WriteOperation } from '@/lib/treasuryWrites'

/**
 * "Freeze this treasury?", as `Security.dc.html`. Freezing is one-way: only
 * a guardian recovery (`apply_recovery`) clears it, so with no active
 * guardian it is permanent. Confirming here stages the write; the shared
 * confirm dialog then shows its summary before anything is signed.
 *
 * A guardian's freeze is two transactions (`request_guardian_freeze`, then
 * `apply_guardian_freeze`), so it passes `approvals={2}`.
 */
export function FreezeDialog({
  approvals = 1,
  onCancel,
  onConfirm,
  operation,
  staging,
}: {
  approvals?: number
  onCancel: () => void
  onConfirm: () => void
  /** The freeze to be signed, or null while the dialog is closed. */
  operation: WriteOperation | null
  staging: boolean
}) {
  return (
    <Dialog
      onOpenChange={(open) => !open && onCancel()}
      open={operation !== null}
    >
      <DialogContent className="max-w-[480px] gap-5">
        <DialogHeader>
          <DialogTitle className="text-xl">Freeze this treasury?</DialogTitle>
          <DialogDescription className="sr-only">
            Freezing stops payments until a guardian recovery lifts it.
          </DialogDescription>
        </DialogHeader>

        <div className="bg-warning-soft text-warning flex gap-2.5 rounded-[10px] px-3.5 py-3 text-[13px] leading-normal">
          <TriangleAlert
            aria-hidden
            className="mt-0.5 shrink-0"
            size={16}
            strokeWidth={1.8}
          />
          <span className="grid gap-1.5">
            <span>
              All payments and scheduled payments stop. Only a guardian recovery
              can lift it.
            </span>
            <span className="font-medium">
              If this treasury has no active guardian, it can never be unfrozen.
            </span>
          </span>
        </div>

        <div className="border-muted flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <span className="text-muted-foreground text-[13px]">
            {operation ? walletApprovalCountLabel(approvals) : null}
          </span>
          <Button
            className="h-11 rounded-[10px] px-5"
            disabled={staging}
            onClick={onConfirm}
            variant="destructive"
          >
            {staging ? <Loader2 className="size-4 animate-spin" /> : null}
            {staging ? 'Checking…' : 'Freeze'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
