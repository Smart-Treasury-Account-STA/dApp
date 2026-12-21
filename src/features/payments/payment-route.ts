import type { AmountMode } from '@/features/payments/payment-state'

/** The four payment cards. Pay now: `single`, `several`. Pay later:
 * `scheduled`, `recurring`. */
export type PaymentType = 'single' | 'several' | 'scheduled' | 'recurring'

const TYPES: readonly PaymentType[] = [
  'single',
  'several',
  'scheduled',
  'recurring',
]

function isPaymentType(value: string | null): value is PaymentType {
  return TYPES.some((type) => type === value)
}

/**
 * The payment the URL asks for: `?type=single|several|scheduled|recurring`,
 * and `&mode=same|split` for several beneficiaries. Anything else falls
 * back to a single payment, "same amount each".
 */
export function paymentRoute(params: {
  get: (name: string) => string | null
}): {
  type: PaymentType
  mode: AmountMode
} {
  const type = params.get('type')
  return {
    type: isPaymentType(type) ? type : 'single',
    mode: params.get('mode') === 'split' ? 'split' : 'same',
  }
}

/** The link to a payment type on the Payments page at `pathname`; the
 * amount mode is kept for several beneficiaries only. */
export function paymentHref(
  pathname: string,
  type: PaymentType,
  mode?: AmountMode
): string {
  const query = new URLSearchParams({ type })
  if (type === 'several' && mode) query.set('mode', mode)
  return `${pathname}?${query.toString()}`
}
