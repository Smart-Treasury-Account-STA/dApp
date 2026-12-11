import type { ReactNode } from 'react'

/** A page's h1 and the line under it, as the mockups set them. `actions`
 * sit on the right, aligned to the bottom of the heading. */
export function PageHeading({
  actions,
  children,
  subtitle,
}: {
  actions?: ReactNode
  children: ReactNode
  subtitle?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex flex-col gap-2">
        <h1 className="text-foreground m-0 text-[30px] font-semibold tracking-[-0.01em]">
          {children}
        </h1>
        {subtitle ? (
          <div className="text-muted-foreground m-0 text-sm">{subtitle}</div>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-3">{actions}</div> : null}
    </div>
  )
}
