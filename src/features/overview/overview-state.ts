import type { AssetHolding } from '@/lib/assetHolding'
import { formatTokenAmount } from '@/lib/display'

type Read<T> = {
  status: 'pending' | 'error' | 'success'
  data: T | undefined
}

export type BalanceView =
  | { kind: 'loading' }
  | { kind: 'unreadable' }
  | { kind: 'amount'; amount: string }

/**
 * One balance card's "Available" figure.
 *
 * `loadAssetHolding` returns a null balance both when the token reported no
 * entry for the holder (`missing`, #13) and when the read simply failed.
 * Only the first is a real zero; the second is unreadable, and is never
 * shown as 0.
 */
export function balanceView(
  holding: Read<AssetHolding>,
  decimals: Read<number>
): BalanceView {
  if (holding.status === 'error' || decimals.status === 'error') {
    return { kind: 'unreadable' }
  }
  if (holding.data === undefined || decimals.data === undefined) {
    return { kind: 'loading' }
  }
  const { balance, missing } = holding.data
  if (balance === null) {
    return missing
      ? { kind: 'amount', amount: formatTokenAmount(0n, decimals.data) }
      : { kind: 'unreadable' }
  }
  return { kind: 'amount', amount: formatTokenAmount(balance, decimals.data) }
}
