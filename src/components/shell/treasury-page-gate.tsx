'use client'

import { useEffect } from 'react'
import type { ReactNode } from 'react'

import { useRouter } from 'next/navigation'

import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { useTreasuryNavPages } from '@/features/treasury/use-treasury-nav'
import { treasuryHref } from '@/lib/shell'
import type { TreasuryPage } from '@/lib/shell'

/**
 * Sends a wallet to Overview when it opens a section its sidebar does not
 * list (a guardian on Payments or Members), instead of showing it.
 */
export function TreasuryPageGate({
  children,
  page,
}: {
  children: ReactNode
  page: TreasuryPage | null
}) {
  const router = useRouter()
  const { smartAccountId } = useTreasuryContext()
  const pages = useTreasuryNavPages()
  const refused = page !== null && !pages.includes(page)

  useEffect(() => {
    if (refused) router.replace(treasuryHref(smartAccountId, 'overview'))
  }, [refused, router, smartAccountId])

  if (refused) {
    return <p className="text-muted-foreground text-sm">Opening Overview…</p>
  }
  return children
}
