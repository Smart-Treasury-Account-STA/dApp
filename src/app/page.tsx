'use client'

import { useEffect } from 'react'

import { useRouter } from 'next/navigation'

import { SignIn } from '@/features/access/sign-in'
import { useWallet } from '@/providers/wallet-provider'

/** Sign in. Once a wallet is connected, My treasuries. While the wallet
 * of the last visit is being reconnected, neither: a reload must not flash
 * the Connect panel before it moves on. */
export default function HomePage() {
  const router = useRouter()
  const { wallet, restoring } = useWallet()

  useEffect(() => {
    if (wallet.connected) router.replace('/treasuries')
  }, [router, wallet.connected])

  if (restoring || wallet.connected) {
    return (
      <main className="bg-background text-foreground grid min-h-screen place-items-center">
        <p className="text-muted-foreground text-sm">Loading…</p>
      </main>
    )
  }

  return <SignIn />
}
