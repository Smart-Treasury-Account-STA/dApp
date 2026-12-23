import { Check, TriangleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { type RunnerRow, rowLines } from './runner-rows'

/** One row of the Create step's progress list, as `CreateTreasury.dc.html`. */
export function RunnerRowItem({
  canRetry,
  onRetry,
  row,
}: {
  canRetry: boolean
  onRetry: () => void
  row: RunnerRow
}) {
  const busy = row.status === 'running' || row.status === 'checking'
  const lines = rowLines(row)
  const asked = row.status === 'running' && row.prompts
  return (
    <li
      className={cn(
        'flex items-center gap-3.5 p-4',
        asked && 'bg-card-highlight'
      )}
      data-status={row.status}
    >
      <StatusCircle busy={busy} status={row.status} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            'text-sm',
            asked ? 'text-info font-semibold' : 'font-medium'
          )}
        >
          {lines.title}
        </span>
        {lines.sub ? (
          <span className="text-muted-foreground text-xs">{lines.sub}</span>
        ) : null}
        {row.status === 'failed' && row.error ? (
          <span className="text-warning text-[13px]" role="alert">
            {row.error}
          </span>
        ) : null}
      </div>
      {lines.aside ? (
        <span className="text-success shrink-0 text-xs font-medium">
          {lines.aside}
        </span>
      ) : null}
      {row.status === 'failed' && canRetry ? (
        <Button onClick={onRetry} size="sm" variant="secondary">
          Retry
        </Button>
      ) : null}
    </li>
  )
}

/** The row's 28 px status: a green check, a ring spinner, a warning, or an
 * empty ring for what is still to come. */
function StatusCircle({
  busy,
  status,
}: {
  busy: boolean
  status: RunnerRow['status']
}) {
  if (status === 'done') {
    return (
      <span className="bg-success-soft text-success flex size-7 shrink-0 items-center justify-center rounded-full">
        <Check aria-hidden size={14} strokeWidth={2.6} />
      </span>
    )
  }
  if (busy) {
    return (
      <span
        aria-hidden
        className="border-spinner-track border-t-primary size-7 shrink-0 animate-spin rounded-full border-[3px] motion-reduce:animate-none"
      />
    )
  }
  if (status === 'failed' || status === 'stopped') {
    return (
      <span className="bg-warning-soft text-warning flex size-7 shrink-0 items-center justify-center rounded-full">
        <TriangleAlert aria-hidden size={14} />
      </span>
    )
  }
  return (
    <span
      aria-hidden
      className="border-step-border bg-card size-7 shrink-0 rounded-full border"
    />
  )
}
