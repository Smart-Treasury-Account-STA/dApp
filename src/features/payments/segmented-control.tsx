'use client'

import { useRef } from 'react'
import type { KeyboardEvent } from 'react'

import { cn } from '@/lib/utils'

/**
 * Two or more exclusive choices side by side on a muted track, as the
 * mockups draw them.
 *
 * - `segment` ("How to set amounts", "Frequency"): a radio group of
 *   buttons, as wide as their words.
 * - `tabs` ("Deposit method"): a tab list filling the row, each tab
 *   controlling `panelId`.
 *
 * Only the chosen one is in the tab order; the arrow keys move the choice.
 */
export function SegmentedControl<T extends string>({
  disabled = false,
  label,
  onChange,
  options,
  panelId,
  value,
  variant = 'segment',
  wide = false,
}: {
  disabled?: boolean
  label: string
  onChange: (value: T) => void
  options: readonly { value: T; label: string }[]
  /** The tab panel the tabs control (`tabs` only). */
  panelId?: string
  value: T
  variant?: 'segment' | 'tabs'
  /** Roomier buttons (16 px sides), as "Frequency" draws them. */
  wide?: boolean
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const tabs = variant === 'tabs'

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
      className={cn(
        'bg-segment-track gap-1 rounded-[10px] p-1',
        tabs ? 'flex w-full' : 'inline-flex shrink-0'
      )}
      role={tabs ? 'tablist' : 'radiogroup'}
    >
      {options.map((option, index) => {
        const checked = option.value === value
        return (
          <button
            aria-checked={tabs ? undefined : checked}
            aria-controls={tabs ? panelId : undefined}
            aria-selected={tabs ? checked : undefined}
            className={cn(
              'focus-visible:ring-ring rounded-lg border-0 font-medium transition-colors outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-60',
              tabs
                ? 'h-10 flex-1 text-sm'
                : cn('py-2 text-[13px]', wide ? 'px-4' : 'px-3.5'),
              checked
                ? cn(
                    'bg-card-raised text-foreground',
                    tabs ? 'shadow-tab' : 'shadow-segment font-semibold'
                  )
                : cn(
                    'hover:text-foreground',
                    tabs ? 'text-muted-foreground' : 'text-neutral'
                  )
            )}
            disabled={disabled}
            key={option.value}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            ref={(element) => {
              refs.current[index] = element
            }}
            role={tabs ? 'tab' : 'radio'}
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
