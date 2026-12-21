import { describe, expect, it } from 'vitest'

import { paymentHref, paymentRoute } from '@/features/payments/payment-route'

const params = (query: string) => new URLSearchParams(query)

describe('paymentRoute', () => {
  it('opens a single payment by default', () => {
    expect(paymentRoute(params(''))).toEqual({ type: 'single', mode: 'same' })
  })

  it('reads the type and the amount mode', () => {
    expect(paymentRoute(params('type=several&mode=split'))).toEqual({
      type: 'several',
      mode: 'split',
    })
    expect(paymentRoute(params('type=recurring'))).toEqual({
      type: 'recurring',
      mode: 'same',
    })
  })

  it('falls back to the defaults for an unknown type or mode', () => {
    expect(paymentRoute(params('type=later&mode=half'))).toEqual({
      type: 'single',
      mode: 'same',
    })
  })
})

describe('paymentHref', () => {
  const page = '/treasuries/CABC/payments'

  it('links a payment type', () => {
    expect(paymentHref(page, 'scheduled')).toBe(`${page}?type=scheduled`)
  })

  it('keeps the amount mode for several beneficiaries only', () => {
    expect(paymentHref(page, 'several', 'split')).toBe(
      `${page}?type=several&mode=split`
    )
    expect(paymentHref(page, 'single', 'split')).toBe(`${page}?type=single`)
  })
})
