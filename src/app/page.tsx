'use client'

import { useEffect } from 'react'

import { useRouter } from 'next/navigation'

import { SignIn } from '@/features/access/sign-in'
import { useWallet } from '@/providers/wallet-provider'

/** Sign in. Once a wallet is connected, My treasuries. */
export default function HomePage() {
  const router = useRouter()
  const { wallet } = useWallet()

  useEffect(() => {
    if (wallet.connected) router.replace('/treasuries')
  }, [router, wallet.connected])

  return <SignIn />
}
