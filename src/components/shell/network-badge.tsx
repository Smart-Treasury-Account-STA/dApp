import { STELLAR_CONFIG } from '@/config'
import { networkLabel } from '@/lib/display'
import { cn } from '@/lib/utils'

/** The pill naming the network this deployment signs for. The dot is green
 * on mainnet and amber elsewhere, so a testnet tab is told apart at a
 * glance. */
export function NetworkBadge({ className }: { className?: string }) {
  const label = networkLabel(STELLAR_CONFIG.networkPassphrase)
  return (
    <span
      className={cn(
        'border-border text-foreground inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium',
        className
      )}
    >
      <span
        aria-hidden
        className={cn(
          'size-2 rounded-full',
          label === 'Stellar Mainnet'
            ? 'bg-signal-success'
            : 'bg-signal-warning'
        )}
      />
      {label}
    </span>
  )
}
