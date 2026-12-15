import Image from 'next/image'

import { TOKEN_LOGOS } from '@/components/shell/tokenLogos'
import { cn } from '@/lib/utils'

function logoFor(symbol: string) {
  return Object.hasOwn(TOKEN_LOGOS, symbol)
    ? TOKEN_LOGOS[symbol as keyof typeof TOKEN_LOGOS]
    : undefined
}

/**
 * A token's logo, as the mockups show it (32 px on Overview and Security,
 * 20 px inline). A token without a logo gets its symbol's first letter on
 * the primary tint. Decorative: the symbol is always printed beside it.
 */
export function TokenMark({
  className,
  size = 32,
  symbol,
}: {
  className?: string
  size?: number
  symbol: string
}) {
  const logo = logoFor(symbol)
  if (logo) {
    return (
      <Image
        alt=""
        aria-hidden
        className={cn(
          'shrink-0 object-contain',
          // The XLM mark is black on transparent: white on the dark theme.
          symbol === 'XLM' && 'dark:invert',
          className
        )}
        height={size}
        src={logo}
        style={{ width: size, height: size }}
        width={size}
      />
    )
  }
  return (
    <span
      aria-hidden
      className={cn(
        'bg-primary-soft text-info flex shrink-0 items-center justify-center rounded-full font-semibold',
        className
      )}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
    >
      {symbol.slice(0, 1)}
    </span>
  )
}

/** The mark with the symbol and the token's full name beside it. */
export function TokenLabel({ name, symbol }: { name: string; symbol: string }) {
  return (
    <span className="flex items-center gap-2.5">
      <TokenMark symbol={symbol} />
      <span className="flex flex-col">
        <span className="text-sm font-semibold">{symbol}</span>
        <span className="text-muted-foreground text-xs">{name}</span>
      </span>
    </span>
  )
}
