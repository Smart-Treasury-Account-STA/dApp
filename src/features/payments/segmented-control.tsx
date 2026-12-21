'use client'

import { useRef } from 'react'
import type { KeyboardEvent } from 'react'

import { cn } from '@/lib/utils'

/**
 * Two or more exclusive choices side by side, as the mockup draws "How to
 * set amounts": a radio group of buttons. Only the checked one is in the
 * tab order; the arrow keys move the choice, as in any radio group.
 */
export function SegmentedControl<T extends string>({
  disabled = false,
  label,
  onChange,
  options,
  value,
}: {
  disabled?: boolean
  label: string
  onChange: (value: T) => void
  options: readonly { value: T; label: string }[]
  value: T
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0
    if (step === 0) return
    event.preventDefault()
    const next = (index + step + options.length) % options.length
    const option = options[next]
    if (!option) return
    onChange(option.value)
    refs.current[next]?.focus()
  }

  return (
    <div
      aria-label={label}
      className="bg-muted inline-flex shrink-0 gap-0.5 rounded-lg p-0.5"
      role="radiogroup"
    >
      {options.map((option, index) => {
        const checked = option.value === value
        return (
          <button
            aria-checked={checked}
            disabled={disabled}
            className={cn(
              'focus-visible:ring-ring rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60',
              checked
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            )}
            key={option.value}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            ref={(element) => {
              refs.current[index] = element
            }}
            role="radio"
            tabIndex={checked ? 0 : -1}
            type="button"
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
