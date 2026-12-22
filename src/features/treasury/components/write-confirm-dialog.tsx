'use client'

import { useState } from 'react'
import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { WriteOperation } from '@/lib/treasuryWrites'
import type { WriteWarning } from '@/lib/writeWarnings'

export type StagedWrite = {
  operation: WriteOperation
  warnings: WriteWarning[]
}

/** Strkey addresses as they appear inside a `WriteOperation.summary`:
 * `G...` accounts and `C...` contracts, 56 chars of base32. */
const STRKEY_PATTERN = /\b[GC][A-Z2-7]{55}\b/g

/**
 * Renders an operation summary with any full address in it set as code.
 *
 * Nothing is truncated here. A summary that names an address in full (a
 * guardian, a signer, a recovery's new owner) stays readable in full,
 * because substituting the address is what this confirmation lets an
 * operator catch: guardians, signers, beneficiaries and tokens without a
 * known symbol are all named by their full address. `<code>` gets
 * `overflow-wrap: anywhere` from globals.css, which keeps a 56-character
 * strkey from breaking the dialog's layout without hiding any of it.
 */
function summaryWithAddresses(summary: string): ReactNode[] {
  const parts: ReactNode[] = []
  let cursor = 0

  for (const match of summary.matchAll(STRKEY_PATTERN)) {
    const start = match.index
    if (start > cursor) parts.push(summary.slice(cursor, start))
    parts.push(
      <code className="text-xs" key={`${start}-${match[0]}`}>
        {match[0]}
      </code>
    )
    cursor = start + match[0].length
  }

  if (cursor < summary.length) parts.push(summary.slice(cursor))
  return parts
}

/** The consequences `collectWriteWarnings` found, as the confirm step lists
 * them. Renders nothing when there are none. */
export function WriteWarningList({ warnings }: { warnings: WriteWarning[] }) {
  if (warnings.length === 0) return null
  return (
    <ul className="grid gap-2">
      {warnings.map((warning) => (
        <li
          className={
            warning.severity === 'block'
              ? 'border-danger/40 bg-danger/10 text-danger rounded-md border p-3 text-xs leading-relaxed font-medium'
              : 'border-warning/40 bg-warning/10 text-warning rounded-md border p-3 text-xs leading-relaxed'
          }
          key={warning.message}
        >
          {warning.message}
        </li>
      ))}
    </ul>
  )
}

/**
 * The confirm step every write in this dApp passes through: summary, the
 * consequences `collectWriteWarnings` found, then sign.
 *
 * Shared by the Signers and Policy sections so the two cannot drift in what
 * they show an operator before a signature.
 */
export function WriteConfirmDialog({
  description,
  lockWhileSubmitting = false,
  onCancel,
  onSubmit,
  pending,
  submitting,
}: {
  /** The approvals the write asks for ("1 wallet approval"), with a step
   * prefix where it is one of several. Plain words only, as the mockups'
   * "Owner approval": how the wallet signs is not the person's concern. */
  description: ReactNode
  /** Keep the dialog open, Cancel disabled, while the wallet signs: for a
   * write that is sent once signed whatever the page shows (a payment). */
  lockWhileSubmitting?: boolean
  onCancel: () => void
  onSubmit: () => void
  pending: StagedWrite | null
  submitting: boolean
}) {
  // Which staged write the operator has acknowledged the blocks on, held by
  // object identity rather than a boolean or an operation id. Staging always
  // builds a fresh object, so this resets itself on the next write and on a
  // retry of the same one, while staying ticked across the re-renders that
  // happen while the wallet prompt is up -- no effect, and nothing to clear.
  const [acknowledgedWrite, setAcknowledgedWrite] =
    useState<StagedWrite | null>(null)

  const blocks =
    pending?.warnings.filter((warning) => warning.severity === 'block') ?? []
  const acknowledged = pending !== null && acknowledgedWrite === pending
  const locked = lockWhileSubmitting && submitting

  return (
    <Dialog
      onOpenChange={(open) => !open && !locked && onCancel()}
      open={pending !== null}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirm this change</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <p className="text-sm leading-relaxed">
          {pending ? summaryWithAddresses(pending.operation.summary) : null}
        </p>

        {pending ? <WriteWarningList warnings={pending.warnings} /> : null}

        {pending && blocks.length > 0 ? (
          // The escape hatch that keeps a "block" from being a dead end. Every
          // block this dApp raises describes a rule it cannot satisfy on its
          // own, not a rule nobody can satisfy: the signatures can be collected
          // outside the dApp, and the operator may know something the read path
          // cannot see (a signer the console could not decode). So the block
          // costs a deliberate second action rather than forbidding the write.
          <label className="text-muted-foreground flex cursor-pointer items-start gap-2 text-xs">
            <input
              checked={acknowledged}
              className="accent-destructive mt-0.5 size-4 shrink-0"
              onChange={(event) =>
                setAcknowledgedWrite(event.target.checked ? pending : null)
              }
              type="checkbox"
            />
            <span>
              I understand
              {blocks.length === 1
                ? ' this consequence'
                : ' these consequences'}{' '}
              and want to submit anyway.
            </span>
          </label>
        ) : null}

        <DialogFooter>
          <Button disabled={locked} onClick={onCancel} variant="secondary">
            Cancel
          </Button>
          <Button
            disabled={
              !pending || submitting || (blocks.length > 0 && !acknowledged)
            }
            onClick={onSubmit}
          >
            {submitting ? 'Awaiting wallet…' : 'Sign and submit'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
