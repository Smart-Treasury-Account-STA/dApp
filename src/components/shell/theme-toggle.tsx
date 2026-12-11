'use client'

import { useSyncExternalStore } from 'react'

import { Moon, Sun } from 'lucide-react'
import { useTheme } from 'next-themes'

import { Button } from '@/components/ui/button'
import { themeToggle } from '@/lib/shell'
import { cn } from '@/lib/utils'

const subscribeNever = () => () => {}

/** False on the server and while hydrating, true from then on, so the
 * first client render matches the server's. */
function useHydrated() {
  return useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false
  )
}

/**
 * The light/dark switcher in the headers: an outline icon button sized as
 * the header controls (40 px, 8 px radius). The server cannot know the
 * stored theme, so until hydrated an inert box of the same size holds the
 * place: no hydration mismatch, and nothing beside it moves.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { resolvedTheme, setTheme } = useTheme()
  const hydrated = useHydrated()

  if (!hydrated) {
    return (
      <span
        aria-hidden
        className={cn(
          'border-border-strong bg-card inline-block size-10 shrink-0 rounded-lg border',
          className
        )}
      />
    )
  }

  const { next, label } = themeToggle(resolvedTheme)
  const Icon = next === 'dark' ? Moon : Sun
  return (
    <Button
      aria-label={label}
      className={cn('shrink-0', className)}
      onClick={() => setTheme(next)}
      size="icon"
      title={label}
      variant="outline"
    >
      <Icon aria-hidden size={18} strokeWidth={1.8} />
    </Button>
  )
}
