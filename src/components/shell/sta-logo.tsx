import { useId } from 'react'

const PALETTES = {
  // On a light surface (headers, sidebar).
  light: { from: '#2F8BFF', to: '#3B2BE6', dot: '#1F5FF2' },
  // On the sign-in page's dark panel.
  dark: { from: '#4E9BFF', to: '#5A48FF', dot: '#4E8DFF' },
} as const

/** The STA mark from the mockups. Each instance gets its own gradient id,
 * so two logos on one page never share (or lose) a definition. */
export function StaLogo({
  className,
  height = 28,
  tone = 'light',
}: {
  className?: string
  height?: number
  tone?: keyof typeof PALETTES
}) {
  const gradientId = `sta-${useId().replace(/:/g, '')}`
  const palette = PALETTES[tone]
  const fill = `url(#${gradientId})`

  return (
    <svg
      aria-label="STA"
      className={className}
      height={height}
      role="img"
      viewBox="0 0 300 280"
      width={(height * 300) / 280}
    >
      <defs>
        <linearGradient id={gradientId} x1="1" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={palette.from} />
          <stop offset="1" stopColor={palette.to} />
        </linearGradient>
      </defs>
      <path
        d="M295 5H100A95 95 0 0 0 5 100V150H105V130H40V100A60 60 0 0 1 100 40H260Z"
        fill={fill}
      />
      <circle cx="150" cy="140" fill={palette.dot} r="17" />
      <rect fill={fill} height="20" rx="3" width="98" x="195" y="130" />
      <path
        d="M232 178H267V180A95 95 0 0 1 172 275H8L43 240H172A60 60 0 0 0 232 180Z"
        fill={fill}
      />
    </svg>
  )
}

/** The logo with the spaced "STA" word mark, as the headers show it. In
 * the dark theme the mark takes the dark panel's palette, whose violet end
 * stays visible on a dark surface; CSS picks it, so nothing waits for the
 * theme to be read. */
export function StaWordmark() {
  return (
    <span className="text-foreground flex items-center gap-3">
      <StaLogo className="dark:hidden" />
      <StaLogo className="hidden dark:block" tone="dark" />
      <span className="text-lg font-semibold tracking-[0.3em]">STA</span>
    </span>
  )
}
