'use client'

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import Link from 'next/link'

import { Check } from 'lucide-react'

import { cn } from '@/lib/utils'

/**
 * A small popover menu: a trigger and a panel that closes on a click
 * outside, on Escape, and after any item is chosen. Shared by the wallet
 * menu and the treasury switcher (no dropdown package is installed).
 */
export function Menu({
  align = 'left',
  children,
  className,
  panelClassName,
  trigger,
}: {
  align?: 'left' | 'right'
  children: (close: () => void) => ReactNode
  className?: string
  panelClassName?: string
  trigger: (props: {
    open: boolean
    toggle: () => void
    /** Spread onto the trigger button. */
    ariaProps: { 'aria-expanded': boolean; 'aria-haspopup': 'menu' }
  }) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const close = () => setOpen(false)

  return (
    <div className={cn('relative', className)} ref={rootRef}>
      {trigger({
        open,
        toggle: () => setOpen((value) => !value),
        ariaProps: { 'aria-expanded': open, 'aria-haspopup': 'menu' },
      })}
      {open ? (
        <div
          className={cn(
            'border-border bg-card shadow-popover absolute top-[calc(100%+8px)] z-30 flex w-[300px] max-w-[calc(100vw-2rem)] flex-col gap-0.5 rounded-xl border p-2 text-left',
            align === 'right' ? 'right-0' : 'left-0',
            panelClassName
          )}
          role="menu"
        >
          {children(close)}
        </div>
      ) : null}
    </div>
  )
}

const itemClass =
  'text-foreground hover:bg-background flex w-full cursor-pointer items-center gap-2.5 rounded-lg p-2.5 text-left text-sm font-medium'

export function MenuButton({
  children,
  className,
  onClick,
}: {
  children: ReactNode
  className?: string
  onClick: () => void
}) {
  return (
    <button
      className={cn(itemClass, className)}
      onClick={onClick}
      role="menuitem"
      type="button"
    >
      {children}
    </button>
  )
}

/** One choice among several: the chosen one is tinted and carries a check. */
export function MenuRadioItem({
  checked,
  children,
  onSelect,
}: {
  checked: boolean
  children: ReactNode
  onSelect: () => void
}) {
  return (
    <button
      aria-checked={checked}
      className={cn(
        itemClass,
        checked && 'bg-primary-soft hover:bg-primary-soft'
      )}
      onClick={onSelect}
      role="menuitemradio"
      type="button"
    >
      {children}
      {checked ? (
        <Check
          aria-hidden
          className="text-info ml-auto shrink-0"
          size={16}
          strokeWidth={2.2}
        />
      ) : null}
    </button>
  )
}

export function MenuLink({
  children,
  className,
  external = false,
  href,
  onSelect,
}: {
  children: ReactNode
  className?: string
  external?: boolean
  href: string
  onSelect?: () => void
}) {
  if (external) {
    return (
      <a
        className={cn(itemClass, className)}
        href={href}
        onClick={onSelect}
        rel="noopener noreferrer"
        role="menuitem"
        target="_blank"
      >
        {children}
      </a>
    )
  }
  return (
    <Link
      className={cn(itemClass, className)}
      href={href}
      onClick={onSelect}
      role="menuitem"
    >
      {children}
    </Link>
  )
}

/**
 * A run of items that scrolls once it is taller than five rows and a half
 * (a two-line row is 3.625rem). The half row is on purpose: it shows that
 * the list goes on where the system hides scrollbars. In a short window the
 * run shrinks, down to two rows, so the items after it stay in view: 20rem
 * is the room the treasury switcher needs around its list.
 */
export function MenuScrollGroup({
  children,
  label,
}: {
  children: ReactNode
  label: string
}) {
  return (
    <div
      aria-label={label}
      className="flex max-h-[clamp(7.5rem,calc(100dvh-20rem),20.5rem)] flex-col gap-0.5 overflow-y-auto overscroll-contain"
      role="group"
    >
      {children}
    </div>
  )
}

export function MenuSeparator() {
  return <span aria-hidden className="bg-muted my-1 h-px" />
}
