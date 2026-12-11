'use client'

import { Alert } from '@/components/ui/alert'
import { STELLAR_CONFIG } from '@/config'
import { describeWalletNetwork } from '@/lib/walletNetwork'
import { useWallet } from '@/providers/wallet-provider'

/**
 * Says, once a wallet is connected, whether it is on the network this
 * deployment signs for: a blocking notice when the wallet reports another
 * network (signing refuses in that case), a quiet one when it cannot say.
 * Nothing when it matches.
 */
export function WalletNetworkBanner() {
  const { wallet, network } = useWallet()
  if (!wallet.connected || network === null) return null

  const banner = describeWalletNetwork(
    network,
    STELLAR_CONFIG.networkPassphrase
  )
  if (!banner) return null

  return (
    <Alert
      role={banner.tone === 'block' ? 'alert' : 'status'}
      variant={banner.tone === 'block' ? 'destructive' : 'default'}
    >
      <strong>{banner.title}</strong>
      <span>{banner.message}</span>
    </Alert>
  )
}
