import type { AssetHolding } from '@/lib/assetHolding'

type Read<T> = {
  status: 'pending' | 'error' | 'success'
  data: T | undefined
}

export type SortBalance =
  | { kind: 'loading' }
  | { kind: 'unreadable' }
  | { kind: 'amount'; units: bigint }

/**
 * One treasury's balance of the token My treasuries is sorted by, in base
 * units: every treasury is compared on the same token, so its decimals do
 * not matter.
 *
 * Reads like the card's `balanceView`. A balance the token could not report
 * is unreadable, never 0; only a holder with no balance entry at all holds
 * none. A read counts as loading until it has data, not while it refetches,
 * so a background refresh does not drop the order.
 */
export function sortBalance(holding: Read<AssetHolding>): SortBalance {
  if (holding.status === 'error') return { kind: 'unreadable' }
  if (holding.data === undefined) return { kind: 'loading' }
  const { balance, missing } = holding.data
  if (balance === null) {
    return missing ? { kind: 'amount', units: 0n } : { kind: 'unreadable' }
  }
  return { kind: 'amount', units: balance }
}

/**
 * My treasuries in the order the Sort menu asks for: the chosen token's
 * balance, high to low.
 *
 * `balances` is keyed by smart account id; `null` means no sort is chosen and
 * the registry order stays. Equal balances keep the registry order, and
 * unreadable ones go last. While any balance is still loading (or was never
 * read) the order given is returned as is: sorting on half the balances
 * would move the cards a second time when the rest arrive.
 */
export function sortByTokenBalance<T extends { smartAccountId: string }>(
  records: readonly T[],
  balances: Readonly<Record<string, SortBalance>> | null
): T[] {
  if (balances === null) return [...records]

  const rows = records.map((record, index) => ({
    record,
    index,
    balance: Object.hasOwn(balances, record.smartAccountId)
      ? balances[record.smartAccountId]
      : ({ kind: 'loading' } satisfies SortBalance),
  }))
  if (rows.some((row) => row.balance.kind === 'loading')) return [...records]

  return rows
    .sort((a, b) => {
      const left = a.balance.kind === 'amount' ? a.balance.units : null
      const right = b.balance.kind === 'amount' ? b.balance.units : null
      if (left !== null && right !== null && left !== right) {
        return left > right ? -1 : 1
      }
      if (left === null && right !== null) return 1
      if (left !== null && right === null) return -1
      return a.index - b.index
    })
    .map((row) => row.record)
}
