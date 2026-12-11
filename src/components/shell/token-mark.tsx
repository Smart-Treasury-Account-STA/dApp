import { cn } from '@/lib/utils'

/**
 * A token's round mark: its symbol's first letter on the primary tint. The
 * mockups' token logos are not part of this repository, so no logo is
 * imitated here.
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
