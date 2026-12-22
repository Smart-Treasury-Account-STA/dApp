import { STELLAR_CONFIG } from '@/config'
import { formatAmount } from '@/lib/amount'
import { describeNetwork } from '@/lib/network'
import type { WriteOperation } from '@/lib/treasuryWrites'

/**
 * An address as the mockups print it: first four, an ellipsis, last four
 * (`GB2K…EQ4T`). Anything nine characters or shorter already fits and is
 * returned as is.
 */
export function shortAddress(addr: string): string {
  if (addr.length <= 9) return addr
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`
}

/**
 * The network badge's label. Only the two networks this app is deployed to
 * get a name; futurenet or a local node reads as plain "Stellar", so no other
 * passphrase can label itself mainnet or testnet.
 */
export function networkLabel(
  passphrase: string
): 'Stellar Mainnet' | 'Stellar Testnet' | 'Stellar' {
  switch (describeNetwork(passphrase).id) {
    case 'mainnet':
      return 'Stellar Mainnet'
    case 'testnet':
      return 'Stellar Testnet'
    default:
      return 'Stellar'
  }
}

/**
 * A link to the configured explorer. A `G…` address is an `account`, a `C…`
 * address a `contract`; `tx` takes a transaction hash.
 */
export function explorerUrl(
  kind: 'account' | 'contract' | 'tx',
  id: string
): string {
  const base = STELLAR_CONFIG.explorerBaseUrl.replace(/\/+$/, '')
  return `${base}/${kind}/${id}`
}

export type TreasuryStatusLabel = {
  label: 'Active' | 'Paused' | 'Frozen'
  tone: 'success' | 'warning' | 'danger'
}

/**
 * The status badge for a treasury. Frozen wins over paused: a frozen
 * treasury stays frozen whatever its pause flag says, and only a guardian
 * recovery lifts it.
 */
export function treasuryStatus(s: {
  paused: boolean
  frozen: boolean
}): TreasuryStatusLabel {
  if (s.frozen) return { label: 'Frozen', tone: 'danger' }
  if (s.paused) return { label: 'Paused', tone: 'warning' }
  return { label: 'Active', tone: 'success' }
}

/**
 * Base units as the new screens print an amount: thousands grouped, and two
 * decimals (`1,850.00`, `4,812.50`) when the asset has them. Digits past the
 * cent are cut, never rounded up (`0.1111100` USDC reads `0.11`), so a
 * balance or a limit is never shown above what it is; a negative amount is
 * cut toward zero. The maths stays on strings and bigints so no float
 * touches the amount. `decimals` is the asset's own, as `useAssetDecimals`
 * reads it.
 *
 * For display only: anything signed, prefilled or parsed back uses the exact
 * `formatAmount`.
 */
export function formatTokenAmount(units: bigint, decimals: number): string {
  const plain = formatAmount(units, decimals)
  const negative = plain.startsWith('-')
  const [whole, fraction = ''] = (negative ? plain.slice(1) : plain).split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const places = Math.min(2, decimals)
  const shown = fraction.slice(0, places).padEnd(places, '0')
  const zero = /^[0,]*$/.test(grouped) && /^0*$/.test(shown)
  return `${negative && !zero ? '-' : ''}${grouped}${shown ? `.${shown}` : ''}`
}

/**
 * An amount as a confirm step states it: grouped like `formatTokenAmount`,
 * at least the cents shown, but never cut (`0.005` stays `0.005`), because
 * what a person confirms must be exactly what is signed. `10,000.00` for a
 * round cap, `1,234.5678901` for one that is not.
 */
export function formatExactTokenAmount(
  units: bigint,
  decimals: number
): string {
  const plain = formatAmount(units, decimals)
  const negative = plain.startsWith('-')
  const [whole, fraction = ''] = (negative ? plain.slice(1) : plain).split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const shown = fraction.padEnd(Math.min(2, decimals), '0')
  return `${negative ? '-' : ''}${grouped}${shown ? `.${shown}` : ''}`
}

/**
 * How many times the wallet will be asked to sign, as the dialogs state it.
 * Each operation is submitted on its own and asks once: a `source-account`
 * write for the transaction, a `custom-account` write for its single
 * authorization entry.
 */
export function walletApprovalsLabel(
  operations: readonly Pick<WriteOperation, 'strategy'>[]
): string {
  return walletApprovalCountLabel(operations.length)
}

/** The same words for a count known before the operations are built: an
 * "Add" window shows it while the address is still being typed. */
export function walletApprovalCountLabel(count: number): string {
  return `${count} wallet approval${count === 1 ? '' : 's'}`
}
