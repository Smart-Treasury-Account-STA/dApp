import Link from 'next/link'

import { ShieldAlert, ShieldCheck } from 'lucide-react'

import { Button } from '@/components/ui/button'
import type { ProtectionLine } from '@/features/security/security-state'
import { cn } from '@/lib/utils'

/**
 * The Protection card: the guardians and the approvals a recovery needs, as
 * one line (`protectionLine`). The creator, who manages guardians, gets a
 * link to Members; the card itself changes nothing.
 */
export function ProtectionCard({
  className,
  line,
  manageHref,
}: {
  className: string
  line: ProtectionLine
  manageHref: string | null
}) {
  const warning = line.tone === 'warning'
  const Icon = warning ? ShieldAlert : ShieldCheck
  return (
    <section aria-label="Protection" className={className}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span
          aria-hidden
          className={cn(
            'flex size-10 shrink-0 items-center justify-center rounded-xl',
            warning
              ? 'bg-warning-soft text-warning'
              : 'bg-success-soft text-success'
          )}
        >
          <Icon size={20} strokeWidth={1.8} />
        </span>
        <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-1">
          <h2 className="m-0 text-base font-semibold">Protection</h2>
          <span
            className={cn(
              'text-[13px] leading-normal',
              warning ? 'text-warning' : 'text-muted-foreground'
            )}
          >
            {line.text}
          </span>
        </div>
        {manageHref ? (
          <Button asChild size="sm" variant="outline">
            <Link href={manageHref}>Manage in Members</Link>
          </Button>
        ) : null}
      </div>
    </section>
  )
}
