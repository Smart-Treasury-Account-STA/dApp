import { readPaymentAmount } from '@/features/payments/amount-input'
import type { AssetHolding } from '@/lib/assetHolding'
import { describeAssetReadiness } from '@/lib/assetHolding'
import type { AssetRule } from '@/lib/assetRule'
import { formatTokenAmount } from '@/lib/display'
import { findAuthorizingPath } from '@/lib/treasurySecurity'
import type { ContextRule } from '@/types'

/** A read as the page receives it: a TanStack query's `status` and `data`,
 * so a query result can be passed as is. */
export type Read<T> = {
  status: 'pending' | 'error' | 'success'
  data: T | undefined
}

/** The most beneficiaries one payment pays: the mockup's cap, and
 * `MAX_RECIPIENTS` in the split adapter. */
export const MAX_BENEFICIARIES = 20

/** How the amount field sets the rows of a payment to several
 * beneficiaries. */
export type AmountMode = 'same' | 'split'

/**
 * The base units of one cent of a token with `decimals` places: the step a
 * split is cut to, so the rows read the same on screen as they are signed.
 * A token with fewer than two decimals is cut to its base unit.
 */
function centUnits(decimals: number): bigint {
  return decimals >= 2 ? 10n ** BigInt(decimals - 2) : 1n
}

/**
 * "Split a total", as the mockup does it: every row cut to the cent, and the
 * remainder on the last row, so the rows add up to the total exactly. A
 * total below one cent per row leaves rows at zero, which the contract
 * refuses: `payGate` says so.
 */
export function splitTotal(
  total: bigint,
  count: number,
  decimals: number
): bigint[] {
  if (count <= 0) return []
  const cent = centUnits(decimals)
  const rows = BigInt(count)
  const base = (total / rows / cent) * cent
  return Array.from({ length: count }, (_, index) =>
    index === count - 1 ? total - base * (rows - 1n) : base
  )
}

/** Each row's amount: the amount itself in "same amount each", a share of
 * it in "split a total". */
export function rowAmounts({
  amount,
  count,
  decimals,
  mode,
}: {
  amount: bigint
  count: number
  decimals: number
  mode: AmountMode
}): bigint[] {
  return mode === 'split'
    ? splitTotal(amount, count, decimals)
    : Array.from({ length: count }, () => amount)
}

export function sumAmounts(amounts: readonly bigint[]): bigint {
  return amounts.reduce((total, amount) => total + amount, 0n)
}

/** Which rows the per-payment limit refuses. The contract checks each
 * recipient of a split on its own, so the limit is per row, never on the
 * total; a row exactly at the limit passes. */
export function rowsAboveLimit(
  amounts: readonly bigint[],
  limit: bigint
): boolean[] {
  return amounts.map((amount) => amount > limit)
}

export type BalanceRead =
  | { kind: 'loading' }
  /** The read failed: never shown, nor compared, as 0. */
  | { kind: 'unreadable' }
  | { kind: 'known'; units: bigint }

/**
 * The treasury's balance of a token. `loadAssetHolding` returns a null
 * balance both when the token holds no entry for the treasury (`missing`,
 * a real zero) and when the read failed; only the first is 0.
 */
export function availableBalance(holding: Read<AssetHolding>): BalanceRead {
  if (holding.status === 'error') return { kind: 'unreadable' }
  if (holding.data === undefined) return { kind: 'loading' }
  const { balance, missing } = holding.data
  if (balance !== null) return { kind: 'known', units: balance }
  return missing ? { kind: 'known', units: 0n } : { kind: 'unreadable' }
}

/** What would be left once `total` is sent, or null while either is
 * unknown. Negative when the total is above the balance. */
export function balanceAfter(
  balance: BalanceRead,
  total: bigint | null
): bigint | null {
  if (balance.kind !== 'known' || total === null) return null
  return balance.units - total
}

/**
 * The line under the Token field ("Available 1,850.00 · Limit 25,000.00 per
 * payment"), in two parts so the token menu can set them on two lines. A
 * missing or disabled rule reads "Not enabled", never a limit of 0, and a
 * failed read says so.
 */
export function tokenFacts({
  decimals,
  holding,
  per,
  rule,
}: {
  decimals: Read<number>
  holding: Read<AssetHolding>
  per: 'payment' | 'beneficiary'
  rule: Read<AssetRule | null>
}): { available: string; limit: string } {
  const places = decimals.data
  const balance = availableBalance(holding)
  const available =
    balance.kind === 'unreadable' || decimals.status === 'error'
      ? 'Could not read the balance'
      : balance.kind === 'known' && places !== undefined
        ? `Available ${formatTokenAmount(balance.units, places)}`
        : 'Available …'

  let limit: string
  if (rule.status === 'error') limit = 'Could not read the limit'
  else if (rule.data === undefined) limit = 'Limit …'
  else if (rule.data === null || !rule.data.enabled) limit = 'Not enabled'
  else if (decimals.status === 'error') limit = 'Could not read the limit'
  else if (places === undefined) limit = 'Limit …'
  else {
    limit = `Limit ${formatTokenAmount(rule.data.maxSingleTransfer, places)} per ${per}`
  }

  return { available, limit }
}

/** Summary "To" for several beneficiaries: "3 beneficiaries", plus "· 2.00
 * each" when every row is the same amount (no symbol, as the mockup). */
export function summaryRecipients({
  amounts,
  count,
  decimals,
}: {
  amounts: readonly bigint[] | null
  count: number
  decimals: number | null
}): string {
  const people = `${count} beneficiar${count === 1 ? 'y' : 'ies'}`
  const [first] = amounts ?? []
  if (
    first === undefined ||
    decimals === null ||
    count < 2 ||
    amounts?.some((amount) => amount !== first)
  ) {
    return people
  }
  return `${people} · ${formatTokenAmount(first, decimals)} each`
}

/** A chosen beneficiary as the gate sees it: how to name it, and whether
 * the policy engine allows it (`Recipient(addr)`), read for this payment. */
export type RecipientCheck = {
  label: string
  status: 'allowed' | 'not-allowed' | 'checking' | 'unknown'
}

export type PayGateInput = {
  /** `transfer` for a single payment, `split` for several beneficiaries. */
  kind: 'transfer' | 'split'
  mode: AmountMode
  walletAddress: string | null
  rules: Read<ContextRule[]>
  /** So a rule past its `valid_until` is not counted as a way to sign. */
  latestLedger?: number
  status: Read<{ paused: boolean; frozen: boolean }>
  /** `Operation(transfer)` or `Operation(split)`, as `kind` says. */
  operationAllowed: Read<boolean>
  symbol: string
  rule: Read<AssetRule | null>
  decimals: Read<number>
  recipients: readonly RecipientCheck[]
  /** The amount as typed: the amount itself, or the total to split. */
  amountText: string
  holding: Read<AssetHolding>
  /** False for a payment made later (scheduled, recurring): nothing is
   * reserved, and the balance is checked when it is paid. Default true. */
  checkBalance?: boolean
}

/** Where a refusal belongs on the page, so it can be shown by its field. */
export type PayGateField =
  | 'wallet'
  | 'treasury'
  | 'operation'
  | 'token'
  | 'beneficiaries'
  | 'amount'
  | 'balance'
  | 'reference'
  | 'firstDate'
  | 'endDate'

export type PayGate =
  { ok: true } | { ok: false; field: PayGateField; reason: string }

/** A gate with one more problem of the form (a reference, a date) that the
 * payment's own reasons come before. */
export function withFieldProblem(
  gate: PayGate,
  problem: { field: PayGateField; reason: string } | null
): PayGate {
  if (!gate.ok || problem === null) return gate
  return { ok: false, ...problem }
}

function refuse(field: PayGateField, reason: string): PayGate {
  return { ok: false, field, reason }
}

/**
 * Whether "Pay" may open the confirm step, and if not the first reason, in
 * the order an operator fixes them: wallet, treasury, operation, token,
 * beneficiaries, amount, balance.
 *
 * Every read that is pending or failed is its own reason, never a pass and
 * never a false "no": a failed balance read is not a balance of 0, and a
 * failed rule read is not "not enabled". The chain decides again at
 * staging; this only keeps a payment that cannot pass from reaching the
 * wallet.
 */
export function payGate(input: PayGateInput): PayGate {
  const { symbol } = input

  if (!input.walletAddress) return refuse('wallet', 'Connect a wallet to pay.')
  if (input.rules.status === 'error') {
    return refuse(
      'wallet',
      'Could not read who can approve payments for this treasury.'
    )
  }
  if (input.rules.data === undefined) {
    return refuse('wallet', 'Checking that this wallet can approve payments…')
  }
  const path = findAuthorizingPath(
    input.rules.data,
    input.walletAddress,
    input.latestLedger
  )
  if (path.rules.length === 0) {
    return refuse('wallet', 'This wallet is not a signer of this treasury.')
  }

  if (input.status.status === 'error') {
    return refuse('treasury', "Could not read this treasury's status.")
  }
  if (input.status.data === undefined) {
    return refuse('treasury', "Reading this treasury's status…")
  }
  if (input.status.data.frozen) {
    return refuse(
      'treasury',
      'This treasury is frozen. No payment can leave it until a guardian recovery.'
    )
  }
  if (input.status.data.paused) {
    return refuse(
      'treasury',
      'This treasury is paused. Payments resume once its owner resumes it.'
    )
  }

  if (input.operationAllowed.status === 'error') {
    return refuse('operation', 'Could not check that payments are enabled.')
  }
  if (input.operationAllowed.data === undefined) {
    return refuse('operation', 'Checking that payments are enabled…')
  }
  if (!input.operationAllowed.data) {
    return refuse(
      'operation',
      input.kind === 'split'
        ? "Payments to several beneficiaries aren't enabled for this treasury."
        : "Payments aren't enabled for this treasury."
    )
  }

  if (input.rule.status === 'error') {
    return refuse('token', `Could not read the ${symbol} limit.`)
  }
  if (input.rule.data === undefined) {
    return refuse('token', `Reading the ${symbol} limit…`)
  }
  if (input.rule.data === null || !input.rule.data.enabled) {
    return refuse('token', `${symbol} payments aren't enabled.`)
  }
  const limit = input.rule.data.maxSingleTransfer

  const recipientRefusal = checkRecipients(input.kind, input.recipients)
  if (recipientRefusal) return recipientRefusal

  if (input.decimals.status === 'error') {
    return refuse(
      'amount',
      `Could not read ${symbol}'s decimals, so no amount can be sent.`
    )
  }
  if (input.decimals.data === undefined) {
    return refuse('amount', `Reading ${symbol}'s decimals…`)
  }
  const decimals = input.decimals.data
  if (input.amountText.trim() === '') {
    return refuse('amount', 'Enter an amount.')
  }
  const field = readPaymentAmount(input.amountText, decimals)
  if (field.error !== null) return refuse('amount', field.error)
  const amount = BigInt(field.units)
  if (amount <= 0n) return refuse('amount', 'Enter an amount above zero.')

  const amounts = rowAmounts({
    amount,
    count: input.recipients.length,
    decimals,
    mode: input.kind === 'split' ? input.mode : 'same',
  })
  const shown = (units: bigint) =>
    `${formatTokenAmount(units, decimals)} ${symbol}`
  if (amounts.some((row) => row <= 0n)) {
    return refuse(
      'amount',
      `The total is too small to split: each beneficiary needs at least ${shown(centUnits(decimals))}.`
    )
  }
  const above = rowsAboveLimit(amounts, limit).indexOf(true)
  if (above !== -1) {
    if (input.kind === 'transfer') {
      return refuse('amount', `Above the limit of ${shown(limit)} per payment.`)
    }
    return refuse(
      'amount',
      input.mode === 'split'
        ? `${input.recipients[above]?.label ?? 'A beneficiary'} would receive ${shown(amounts[above] ?? 0n)}, above the limit of ${shown(limit)} per beneficiary.`
        : `Above the limit of ${shown(limit)} per beneficiary.`
    )
  }

  if (input.checkBalance === false) return { ok: true }
  const problem = balanceProblem({
    holding: input.holding,
    total: sumAmounts(amounts),
    symbol,
    decimals,
    several: input.kind === 'split',
  })
  return problem ? refuse('balance', problem) : { ok: true }
}

function checkRecipients(
  kind: PayGateInput['kind'],
  recipients: readonly RecipientCheck[]
): PayGate | null {
  if (kind === 'transfer' && recipients.length === 0) {
    return refuse('beneficiaries', 'Choose a beneficiary.')
  }
  if (kind === 'split' && recipients.length < 2) {
    return refuse(
      'beneficiaries',
      'Add at least 2 beneficiaries, or use Single payment.'
    )
  }
  if (recipients.length > MAX_BENEFICIARIES) {
    return refuse(
      'beneficiaries',
      `At most ${MAX_BENEFICIARIES} beneficiaries per payment.`
    )
  }
  if (recipients.some((recipient) => recipient.status === 'checking')) {
    return refuse('beneficiaries', 'Checking the beneficiaries…')
  }
  const unknown = recipients.find((recipient) => recipient.status === 'unknown')
  if (unknown) {
    return refuse(
      'beneficiaries',
      `Could not check whether ${unknown.label} can be paid.`
    )
  }
  const refused = recipients.find(
    (recipient) => recipient.status === 'not-allowed'
  )
  if (refused) {
    return refuse(
      'beneficiaries',
      `${refused.label} is not a beneficiary of this treasury.`
    )
  }
  return null
}

/**
 * Why the treasury cannot send `total` of the token, or null when it can:
 * the token's own gate (no trustline, not authorized, nothing held), then
 * the balance. Shared by the gate and by the fresh check at staging. A
 * failed read is a reason of its own, never a balance of 0.
 */
export function balanceProblem({
  decimals,
  holding,
  several,
  symbol,
  total,
}: {
  decimals: number
  holding: Read<AssetHolding>
  several: boolean
  symbol: string
  total: bigint
}): string | null {
  const balance = availableBalance(holding)
  if (balance.kind === 'unreadable') {
    return `Could not read the ${symbol} balance.`
  }
  if (balance.kind === 'loading' || holding.data === undefined) {
    return `Reading the ${symbol} balance…`
  }
  const readiness = describeAssetReadiness(holding.data, undefined, {
    name: symbol,
    decimals,
  })
  if (!readiness.ready) return readiness.message
  if (total > balance.units) {
    const available = `${formatTokenAmount(balance.units, decimals)} ${symbol}`
    return several
      ? `The total, ${formatTokenAmount(total, decimals)} ${symbol}, is above the available balance of ${available}.`
      : `Above the available balance of ${available}.`
  }
  return null
}
