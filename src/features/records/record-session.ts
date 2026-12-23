import type { QueryClient } from '@tanstack/react-query'

import {
  ensureRelayerSession,
  probeRelayerSession,
} from '@/features/treasury/relayer-client'
import { invalidateSessionQueries } from '@/features/treasury/use-treasury-names'
import { signMessage } from '@/lib/wallet'
import { walletCanSignIn } from '@/lib/walletCapabilities'

/**
 * Whether the record routes will accept this wallet's calls: they answer
 * 401 without a wallet session for the connected address.
 *
 * Called at staging, before anything is signed: `onSigned` runs while the
 * wallet is busy with the transaction and cannot ask for a second
 * signature, so a session it needs must already be open.
 *
 * - `required: false` (a pay-now payment without reference): uses a
 *   session that is already open, never asks for one. The indexer records
 *   the payment anyway.
 * - `required: true` (a reference to keep, a schedule to queue, a
 *   cancellation to block): opens one, one wallet prompt, or throws why
 *   it cannot, so the write is refused before it is signed.
 */
export async function sessionForRecords({
  address,
  queryClient,
  required,
  walletName,
}: {
  address: string
  queryClient: QueryClient
  required: boolean
  walletName: string | null
}): Promise<boolean> {
  const state = await probeRelayerSession()
  if (state.active && state.subject === address) return true
  if (!required) return false
  if (!state.available) {
    throw new Error(
      'Wallet sign-in is not available on this deployment, so this cannot be recorded.'
    )
  }
  if (!walletCanSignIn(walletName)) {
    throw new Error(
      'This wallet cannot sign in, so this cannot be recorded. Connect a wallet that can sign messages, such as Freighter.'
    )
  }
  const opened = await ensureRelayerSession(address, (message) =>
    signMessage(message, address)
  )
  await invalidateSessionQueries(queryClient)
  if (!opened.active || opened.subject !== address) {
    throw new Error('Could not sign in with this wallet. Try again.')
  }
  return true
}
