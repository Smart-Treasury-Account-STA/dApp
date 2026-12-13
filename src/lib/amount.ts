import { StrKey } from '@stellar/stellar-sdk'

import { errorMessage } from '@/lib/errorMessage'
import { truncateAddress } from '@/lib/format'

/**
 * Token amounts between what the operator types and what the contracts take.
 *
 * Contracts take an `i128` in the token's base units (stroops for XLM: 10^-7).
 * The operator types and reads decimal amounts in the token's own unit
 * ("5.5" XLM). Drafts keep base units; conversion happens only here, at the
 * input and in displayed text, and only with string and bigint maths so no
 * float ever rounds a payment.
 */

/** What a token's own `decimals()` and `symbol()` say about its unit. */
export type AssetUnit = { decimals: number; symbol: string }

const I128_MAX = (1n << 127n) - 1n
/** i128 holds about 1.7e38, so more decimals than this cannot mean anything. */
const MAX_DECIMALS = 38

function isUsableDecimals(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_DECIMALS
  )
}

function assertDecimals(decimals: number) {
  if (!isUsableDecimals(decimals)) {
    throw new Error(`Unusable asset decimals: ${decimals}.`)
  }
}

/**
 * Parses a typed decimal amount into base units.
 *
 * Strict on purpose: a sign, an exponent or a separator is refused rather
 * than interpreted, since "1,5" means 1.5 or 15 depending on who typed it.
 * More fractional digits than the asset has is refused too, never rounded.
 */
export function parseAmount(input: string, decimals: number): bigint {
  assertDecimals(decimals)
  const text = input.trim()

  if (text === '' || text === '.') throw new Error('Enter an amount.')
  if (/^[\d.]*[eE][+-]?\d*$/.test(text)) {
    throw new Error('Enter the amount as plain digits, without an exponent.')
  }
  if (/[+-]/.test(text)) throw new Error('Enter the amount without a sign.')
  if (/^[\d.]*[,_\s'][\d.,_\s']*$/.test(text)) {
    throw new Error(
      'Enter the amount without separators. Use one point for decimals.'
    )
  }

  const match = /^(\d*)(?:\.(\d*))?$/.exec(text)
  if (!match) {
    throw new Error(
      'Enter the amount as digits, with at most one decimal point.'
    )
  }

  const whole = match[1]
  const fraction = match[2] ?? ''
  if (fraction.length > decimals) {
    throw new Error(
      decimals === 0
        ? 'This asset has no decimal places. Enter a whole number.'
        : `This asset has ${decimals} decimal places. Use at most ${decimals} digits after the point.`
    )
  }

  const units = BigInt(`${whole || '0'}${fraction.padEnd(decimals, '0')}`)
  if (units > I128_MAX) {
    throw new Error('That amount is too large for a token transfer.')
  }
  return units
}

/** Base units as a decimal amount in the token's unit, trailing zeros
 * trimmed: `55000000n` at 7 decimals is `"5.5"`. */
export function formatAmount(units: bigint, decimals: number): string {
  assertDecimals(decimals)
  const sign = units < 0n ? '-' : ''
  const digits = (units < 0n ? -units : units).toString()
  if (decimals === 0) return `${sign}${digits}`

  const padded = digits.padStart(decimals + 1, '0')
  const whole = padded.slice(0, -decimals)
  const fraction = padded.slice(-decimals).replace(/0+$/, '')
  return fraction ? `${sign}${whole}.${fraction}` : `${sign}${whole}`
}

/** An amount as the operator confirms it: what it is in the token's unit,
 * and the exact base units the contract will receive. */
export function describeAmount(units: bigint, unit: AssetUnit): string {
  return `${formatAmount(units, unit.decimals)} ${unit.symbol} (${units} units)`
}

/** Checks a token's `decimals()` reply. Anything unusable is refused, never
 * replaced by a guess: a wrong scale multiplies every amount sent. */
export function readDecimals(value: unknown): number {
  if (!isUsableDecimals(value)) {
    throw new Error("The asset contract's decimals() reply is not usable.")
  }
  return value
}

/** A token's `symbol()` reply as a unit label, or null when there is none.
 * The native asset's contract calls itself "native"; people call it XLM. */
export function assetSymbolLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const symbol = value.trim()
  if (symbol === '') return null
  return symbol === 'native' ? 'XLM' : symbol
}

/**
 * What an amount field holds: the base units to put in the draft, and why
 * there are none.
 *
 * `units` is empty whenever the text does not parse or the decimals are not
 * known yet, so the draft can never keep an earlier value the field no longer
 * shows. The units always come from the text as shown, so a change of asset
 * re-reads the same text with the new decimals.
 */
export function readAmountField(
  text: string,
  decimals: number | null
): { units: string; error: string | null } {
  if (decimals === null || text.trim() === '') {
    return { units: '', error: null }
  }
  try {
    return { units: parseAmount(text, decimals).toString(), error: null }
  } catch (error) {
    return {
      units: '',
      error: errorMessage(error),
    }
  }
}

/** Where reading an asset's unit stands. Only `ready` lets an amount be
 * converted, and so submitted. */
export type AssetUnitState =
  | { status: 'invalid' }
  | { status: 'loading' }
  | { status: 'unreadable' }
  | { status: 'ready'; unit: AssetUnit }

/**
 * Combines an asset's `decimals()` and `symbol()` reads into one unit.
 *
 * The symbol is display only: without one, the shortened contract id stands
 * in. The decimals are not: until they are read the state is not `ready`,
 * and nothing is converted on a guessed scale.
 */
export function resolveAssetUnit(
  assetId: string,
  decimals: { data?: number; isError: boolean },
  symbol: string | null | undefined
): { state: AssetUnitState; label: string } {
  if (!StrKey.isValidContract(assetId)) {
    return { state: { status: 'invalid' }, label: '' }
  }
  const label = symbol ?? truncateAddress(assetId, 4, 5)
  if (decimals.data !== undefined) {
    return {
      state: {
        status: 'ready',
        unit: { decimals: decimals.data, symbol: label },
      },
      label,
    }
  }
  return {
    state: { status: decimals.isError ? 'unreadable' : 'loading' },
    label,
  }
}

/** Why an amount in this asset cannot be converted yet, or null when it
 * can. Shown at the field and on the disabled submit button. */
export function assetUnitProblem(state: AssetUnitState): string | null {
  switch (state.status) {
    case 'invalid':
      return 'Enter a valid asset contract address (C…) first.'
    case 'loading':
      return "Reading this asset's decimals…"
    case 'unreadable':
      return "Could not read this asset's decimals, so the amount cannot be converted to base units. Submission is blocked until they can be read."
    case 'ready':
      return null
  }
}
