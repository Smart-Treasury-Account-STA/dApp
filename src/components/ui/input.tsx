import * as React from 'react'

import { cn } from '@/lib/utils'

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, ...props }, ref) => (
    <input
      className={cn(
        'border-field-border bg-card text-foreground placeholder:text-faint focus-visible:border-primary focus-visible:ring-primary/20 flex min-h-11 w-full rounded-lg border px-3 py-2 text-sm transition-colors focus-visible:ring-3 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
        className
      )}
      ref={ref}
      {...props}
    />
  )
)

Input.displayName = 'Input'
