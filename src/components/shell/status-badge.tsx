import { Badge } from '@/components/ui/badge'
import { treasuryStatus } from '@/lib/display'
import { cn } from '@/lib/utils'

/** A treasury's Active / Paused / Frozen pill, from its read status, as
 * `Main.dc.html`: 2 px by 10 px, with the brighter green dot when active. */
export function TreasuryStatusBadge({
  status,
}: {
  status: { paused: boolean; frozen: boolean }
}) {
  const { label, tone } = treasuryStatus(status)
  return (
    <Badge className="py-0.5" variant={tone}>
      <span
        aria-hidden
        className={cn(
          'size-1.5 rounded-full',
          label === 'Active' ? 'bg-signal-success' : 'bg-current'
        )}
      />
      {label}
    </Badge>
  )
}
