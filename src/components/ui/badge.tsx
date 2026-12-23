import * as React from 'react'

import { type VariantProps, cva } from 'class-variance-authority'

import { cn } from '@/lib/utils'

// Mockup status pills: 999 px radius, 12 px / 500, each tone a foreground on
// its soft background. `default` and `destructive` are the old console's
// names for `neutral` and `danger` and render the same.
const neutral = 'bg-neutral-soft text-neutral'
const danger = 'bg-danger-soft text-danger'

const badgeVariants = cva(
  'inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-[3px] text-xs font-medium whitespace-nowrap',
  {
    variants: {
      variant: {
        success: 'bg-success-soft text-success',
        warning: 'bg-warning-soft text-warning',
        info: 'bg-info-soft text-info',
        neutral,
        muted: 'bg-neutral-soft text-muted-foreground',
        danger,
        default: neutral,
        destructive: danger,
      },
    },
    defaultVariants: {
      variant: 'neutral',
    },
  }
)

export type BadgeProps = React.HTMLAttributes<HTMLDivElement> &
  VariantProps<typeof badgeVariants>

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  )
}
