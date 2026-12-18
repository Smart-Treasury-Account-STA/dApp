import type { ReactNode } from 'react'

import { X } from 'lucide-react'

import { cn } from '@/lib/utils'

/**
 * The pieces the three Members lists share, as `Members.dc.html` draws them:
 * a card with its title and "Add" button, a header row, and one row per
 * member with its name, its short address and what can be done with it.
 */
export function MemberCard({
  action,
  children,
  footnote,
  intro,
  title,
}: {
  action?: ReactNode
  children: ReactNode
  footnote?: ReactNode
  /** The line under the title. */
  intro?: ReactNode
  title: string
}) {
  return (
    <section
      aria-label={title}
      className="border-border bg-card flex flex-col gap-4 rounded-2xl border p-6 max-sm:p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="flex flex-[1_1_280px] flex-col gap-1">
          <h2 className="m-0 text-base font-semibold">{title}</h2>
          {intro ? (
            <div className="text-muted-foreground text-[13px] leading-normal">
              {intro}
            </div>
          ) : null}
        </div>
        {action}
      </div>
      {children}
      {footnote ? (
        <p className="text-muted-foreground m-0 text-xs leading-normal">
          {footnote}
        </p>
      ) : null}
    </section>
  )
}

/** The bordered list of a card, with its column names. */
export function MemberTable({
  children,
  columns,
}: {
  children: ReactNode
  columns: readonly string[]
}) {
  return (
    <div className="border-muted flex flex-col rounded-xl border">
      <div
        aria-hidden
        className="border-muted text-muted-foreground flex gap-4 border-b px-4 py-2.5 text-xs font-medium max-sm:hidden"
      >
        {columns.map((column, index) => (
          <span
            className={index === 0 ? 'flex-[1_1_180px]' : 'flex-[1_1_140px]'}
            key={column}
          >
            {column}
          </span>
        ))}
        {/* Room for the row actions, so the columns line up with the rows. */}
        <span className="w-9 shrink-0" />
      </div>
      {children}
    </div>
  )
}

export function MemberRow({
  actions,
  address,
  children,
  name,
  status,
  steps,
  tag,
}: {
  /** The row's icon button, in a cell as wide as one: a wider action goes
   * in `steps`, or this row's columns leave the line of the others. */
  actions?: ReactNode
  /** Shown short; the full address is its title. Null for a signer with no
   * address (a passkey). */
  address: string | null
  /** A line under the row: a pending step, or why an action is refused. */
  children?: ReactNode
  name: ReactNode
  /** The third column, when the list has one. */
  status?: ReactNode
  /** Text buttons for what is left to do on this member ("Finish adding",
   * "Cancel removal"). They sit under the row, after its line. */
  steps?: ReactNode
  tag?: ReactNode
}) {
  return (
    <div className="border-muted flex flex-col gap-2 border-b px-4 py-3.5 last:border-b-0">
      {/* The columns wrap among themselves on a narrow screen; the icon
          button keeps its cell at the end of the first line. */}
      <div className="flex items-start gap-4">
        <div
          className={cn(
            'flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2',
            // As tall as the icon button, so the text sits level with it.
            actions ? 'min-h-9' : null
          )}
        >
          <span className="flex flex-[1_1_180px] items-center gap-2.5 text-sm font-semibold">
            <span className="min-w-0 break-words">{name}</span>
            {tag}
          </span>
          <span
            className="text-muted-foreground flex-[1_1_140px] font-mono text-[13px]"
            title={address ?? undefined}
          >
            {address ? shortened(address) : '—'}
          </span>
          {status !== undefined ? (
            <span className="flex-[1_1_140px] text-[13px]">{status}</span>
          ) : null}
        </div>
        <span className="flex w-9 shrink-0 items-center justify-end">
          {actions}
        </span>
      </div>
      {children || steps ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {children}
          {steps}
        </div>
      ) : null}
    </div>
  )
}

function shortened(address: string): string {
  return address.length <= 9
    ? address
    : `${address.slice(0, 4)}…${address.slice(-4)}`
}

/** The "You" pill beside the connected wallet's own row. */
export function YouTag() {
  return (
    <span className="bg-primary-soft text-info rounded-full px-2 py-[3px] text-[11px] font-medium">
      You
    </span>
  )
}

/** The row's remove button. Disabled, its `title` says why. */
export function RemoveButton({
  disabled,
  label,
  onClick,
  title,
}: {
  disabled?: boolean
  /** Names the member, for screen readers: "Remove Alice". */
  label: string
  onClick: () => void
  title?: string
}) {
  return (
    <button
      aria-label={label}
      className={cn(
        'text-muted-foreground focus-visible:ring-ring grid size-9 place-items-center rounded-lg focus:outline-none focus-visible:ring-2',
        disabled
          ? 'cursor-not-allowed opacity-40'
          : 'hover:bg-muted hover:text-danger'
      )}
      disabled={disabled}
      onClick={onClick}
      title={title ?? label}
      type="button"
    >
      <X aria-hidden size={16} strokeWidth={2} />
    </button>
  )
}

/** A card's one-line state: empty, loading, or who may see the list. */
export function MemberNote({ children }: { children: ReactNode }) {
  return (
    <p className="text-muted-foreground m-0 text-sm leading-normal">
      {children}
    </p>
  )
}
