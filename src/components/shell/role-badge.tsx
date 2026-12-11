import { KeyRound, PenLine, Shield } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import type { MemberRole } from '@/lib/shell'
import { cn } from '@/lib/utils'

const ROLE_BADGE: Record<MemberRole, { icon: LucideIcon; title: string }> = {
  Owner: {
    icon: KeyRound,
    title: 'Manages rules, guardians and emergency controls.',
  },
  Signer: { icon: PenLine, title: 'Authorized to approve payments.' },
  Guardian: {
    icon: Shield,
    title: 'Can freeze this treasury and approve its recovery.',
  },
}

/** A role pill, as the mockups show them: `sm` in the sidebar switcher,
 * `md` on the My treasuries cards. */
export function RoleBadge({
  role,
  size = 'sm',
}: {
  role: MemberRole
  size?: 'sm' | 'md'
}) {
  const { icon: Icon, title } = ROLE_BADGE[role]
  return (
    <span
      className={cn(
        'bg-primary-soft text-info inline-flex items-center rounded-full font-medium',
        size === 'sm'
          ? 'gap-1 px-2 py-[3px] text-[11px]'
          : 'gap-[5px] px-2.5 py-1 text-xs'
      )}
      title={title}
    >
      <Icon aria-hidden size={size === 'sm' ? 12 : 13} strokeWidth={2} />
      {role}
    </span>
  )
}
