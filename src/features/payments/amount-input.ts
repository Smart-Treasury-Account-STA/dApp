import { formatAmount, readAmountField } from '@/lib/amount'

/**
 * The payment forms' amount text, as the mockup shows it once typed:
 * "1,200.00". Commas are accepted only as thousands groups, so the text
 * a blur produced reads back to the same base units; any other comma is
 * still refused by `parseAmount`, which never guesses what "1,5" meant.
 */

const GROUPED = /^\d{1,3}(,\d{3})+(\.\d*)?$/

function ungrouped(text: string) {
  const trimmed = text.trim()
  return GROUPED.test(trimmed) ? trimmed.replaceAll(',', '') : trimmed
}

/** `readAmountField`, accepting the grouped form the field displays. */
export function readPaymentAmount(text: string, decimals: number | null) {
  return readAmountField(ungrouped(text), decimals)
}

/**
 * The text a field shows on blur: thousands grouped and at least the
 * cents, every digit typed kept. Cutting to the cent here would show an
 * amount other than the one signed. Text that does not read is left as
 * typed, for the field's error to explain.
 */
export function formatAmountInput(
  text: string,
  decimals: number | null
): string {
  const { units, error } = readPaymentAmount(text, decimals)
  if (decimals === null || units === '' || error !== null) return text
  const [whole, fraction = ''] = formatAmount(BigInt(units), decimals).split(
    '.'
  )
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const places = Math.max(fraction.length, Math.min(2, decimals))
  return places === 0 ? grouped : `${grouped}.${fraction.padEnd(places, '0')}`
}
