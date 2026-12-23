import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

/** The wizard's primary button, as `CreateTreasury.dc.html`: h48, 15/600. */
export const wizardPrimaryClass = 'h-12 rounded-[10px] px-6 text-[15px]'

/** The wizard's outline button ("Skip for now"): h48, 15/500. */
export const wizardOutlineClass = 'h-12 rounded-[10px] px-5 text-[15px]'

/** Back and Cancel: plain text on the footer's left, 14/500. */
export const wizardTextButtonClass =
  'text-neutral hover:text-foreground focus-visible:ring-ring inline-flex h-12 cursor-pointer items-center rounded-lg px-1 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none'

/** The grey "Optional" pill beside a step title. */
export function OptionalPill() {
  return (
    <span className="bg-segment-track text-neutral rounded-full px-2.5 py-[3px] text-xs font-medium">
      Optional
    </span>
  )
}

/** A step's title (26/600, the page's only heading level 1) and its intro. */
export function StepHeading({
  children,
  optional = false,
  title,
}: {
  children?: ReactNode
  optional?: boolean
  title: string
}) {
  return (
    <div className="flex flex-col gap-2">
      <h1 className="m-0 flex flex-wrap items-center gap-3 text-[26px] leading-tight font-semibold">
        {title}
        {optional ? <OptionalPill /> : null}
      </h1>
      {children}
    </div>
  )
}

/** The footer under a divider: Back or Cancel on the left, the rest right. */
export function WizardFooter({
  children,
  className,
  start,
}: {
  children: ReactNode
  className?: string
  start?: ReactNode
}) {
  return (
    <div
      className={cn(
        'border-muted flex flex-wrap items-center justify-between gap-3 border-t pt-2',
        className
      )}
    >
      <div>{start}</div>
      <div className="flex flex-wrap gap-3">{children}</div>
    </div>
  )
}
