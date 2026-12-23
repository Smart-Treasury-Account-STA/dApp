import { readPaymentAmount } from '@/features/payments/amount-input'
import { describeWriteError } from '@/features/security/security-state'
import type { AssetUnit } from '@/lib/amount'
import { formatTokenAmount } from '@/lib/display'

/**
 * The deposit window's "From your wallet" tab: what the wallet can send,
 * and whether the amount typed can go.
 */

/** The parts of a G account's entry and of the network that set how much
 * XLM it must keep: all in stroops but the counts. */
export type NativeAccount = {
  balance: bigint
  numSubEntries: number
  numSponsoring: number
  numSponsored: number
  sellingLiabilities: bigint
  /** The network's base reserve, read from the latest ledger header. */
  baseReserve: bigint
}

/**
 * Kept back on top of the reserve for the deposit's own fee and a later
 * transaction or two: 1 XLM. An assumption, not a network value: a
 * Soroban transfer's fee is far below it on today's networks.
 */
export const FEE_ALLOWANCE_STROOPS = 10_000_000n

/** The network's minimum balance for this account:
 * (2 + subentries + sponsoring − sponsored) × base reserve. */
export function xlmMinimumBalance(account: NativeAccount): bigint {
  const entries =
    2 + account.numSubEntries + account.numSponsoring - account.numSponsored
  return BigInt(Math.max(0, entries)) * account.baseReserve
}

/** The XLM the wallet can deposit and still meet its minimum balance, its
 * open offers and the fee allowance. Never below zero. */
export function xlmSpendable(account: NativeAccount): bigint {
  const spendable =
    account.balance -
    xlmMinimumBalance(account) -
    account.sellingLiabilities -
    FEE_ALLOWANCE_STROOPS
  return spendable > 0n ? spendable : 0n
}

export type WalletHolding =
  | { kind: 'loading' }
  | { kind: 'unreadable' }
  /** The token answered #13: no trustline, so the wallet holds none. */
  | { kind: 'no-trustline' }
  /** `spendable` is `balance` but for XLM, whose reserve stays. */
  | { kind: 'known'; balance: bigint; spendable: bigint }

/** The helper under the amount: the balance, or why there is none. */
export function walletHoldingNote(
  holding: WalletHolding,
  unit: AssetUnit
): string {
  switch (holding.kind) {
    case 'loading':
      return 'Reading your wallet…'
    case 'unreadable':
      return `Could not read your wallet’s ${unit.symbol} balance.`
    case 'no-trustline':
      return `Your wallet has no ${unit.symbol} trustline, so it holds no ${unit.symbol}. Add the trustline in your wallet first.`
    case 'known':
      return `In your wallet: ${formatTokenAmount(holding.balance, unit.decimals)} ${unit.symbol}`
  }
}

export type DepositGate =
  | { ok: true; units: bigint; problem: null }
  | { ok: false; units: null; problem: string | null }

const WAIT: DepositGate = { ok: false, units: null, problem: null }

/** Whether the amount typed can be deposited, and why not. Nothing is
 * offered until the wallet's balance is known. */
export function depositGate({
  holding,
  text,
  unit,
}: {
  holding: WalletHolding
  text: string
  unit: AssetUnit
}): DepositGate {
  if (holding.kind !== 'known') return WAIT
  const read = readPaymentAmount(text, unit.decimals)
  if (read.error) return { ok: false, units: null, problem: read.error }
  if (read.units === '') return WAIT
  const units = BigInt(read.units)
  if (units <= 0n) {
    return {
      ok: false,
      units: null,
      problem: 'Enter an amount greater than zero.',
    }
  }
  if (units > holding.spendable) {
    const most = formatTokenAmount(holding.spendable, unit.decimals)
    return {
      ok: false,
      units: null,
      problem:
        holding.spendable < holding.balance
          ? `You can deposit up to ${most} ${unit.symbol}: the rest stays in your wallet for the network’s minimum reserve and fees.`
          : `More than your wallet holds: ${most} ${unit.symbol}.`,
    }
  }
  return { ok: true, units, problem: null }
}

/** The token's own refusals, raised against the wallet a deposit spends
 * from: the shared wording speaks of the treasury's balance. */
const WALLET_TOKEN_ERRORS: Record<string, string> = {
  '10': 'Your wallet’s balance of this token is too low for this deposit.',
  '11': 'Your wallet’s trustline for this token is not authorized by its issuer.',
  '13': 'Your wallet has no trustline for this token.',
}

/** A deposit's refusal, worded for the wallet it spends from. */
export function describeDepositError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const code = /Error\(Contract, #(\d+)\)/.exec(message)?.[1]
  return (code && WALLET_TOKEN_ERRORS[code]) || describeWriteError(error)
}
