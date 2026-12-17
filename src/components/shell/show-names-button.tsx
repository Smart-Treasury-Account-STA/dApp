'use client'

import { useState } from 'react'

import { Eye } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { useSessionFor } from '@/features/treasury/use-treasury-names'
import { useWallet } from '@/providers/wallet-provider'

/** Opens the wallet session so treasury names can load. Hidden once the
 * session is live, and where this deployment cannot open sessions. */
export function ShowNamesButton({ className }: { className?: string }) {
  const { wallet } = useWallet()
  const { active, available, open } = useSessionFor(wallet.address)
  const [busy, setBusy] = useState(false)

  if (!wallet.address || active || !available) return null

  return (
    <Button
      className={className}
      disabled={busy}
      onClick={() => {
        setBusy(true)
        void open().finally(() => setBusy(false))
      }}
      size="sm"
      type="button"
      variant="ghost"
    >
      <Eye aria-hidden size={14} />
      Show names (sign in)
    </Button>
  )
}
