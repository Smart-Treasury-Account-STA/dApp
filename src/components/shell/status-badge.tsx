import { Badge } from '@/components/ui/badge'
import { treasuryStatus } from '@/lib/display'

/** A treasury's Active / Paused / Frozen pill, from its read status. */
export function TreasuryStatusBadge({
  status,
}: {
  status: { paused: boolean; frozen: boolean }
}) {
  const { label, tone } = treasuryStatus(status)
  return (
    <Badge variant={tone}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {label}
    </Badge>
  )
}
