import { Badge } from '@/components/ui/badge'
import type { StatusTone } from '@/features/records/upcoming-state'

/** A record's status pill, as the mockup's: a tone and a word. */
export function StatusPill({
  status,
}: {
  status: { label: string; tone: StatusTone }
}) {
  return <Badge variant={status.tone}>{status.label}</Badge>
}
