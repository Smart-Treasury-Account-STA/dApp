import { describe, expect, it } from 'vitest'

import {
  formatAmountInput,
  readPaymentAmount,
} from '@/features/payments/amount-input'

describe('readPaymentAmount', () => {
  it('reads a grouped amount back exactly', () => {
    expect(readPaymentAmount('1,200.00', 7)).toEqual({
      units: '12000000000',
      error: null,
    })
    expect(readPaymentAmount('1,234,567.8901234', 7)).toEqual({
      units: '12345678901234',
      error: null,
    })
  })

  it('reads a plain amount as before', () => {
    expect(readPaymentAmount('1200', 7)).toEqual({
      units: '12000000000',
      error: null,
    })
  })

  it('refuses a second decimal point', () => {
    expect(readPaymentAmount('1.2.3', 7)).toEqual({
      units: '',
      error: 'Enter the amount as digits, with at most one decimal point.',
    })
  })

  it('refuses commas that are not thousands groups', () => {
    expect(readPaymentAmount('1,20.00', 7)).toEqual({
      units: '',
      error: 'Enter the amount without separators. Use one point for decimals.',
    })
    expect(readPaymentAmount('1,5', 7).units).toBe('')
    expect(readPaymentAmount('1200,000', 7).units).toBe('')
  })

  it('still refuses more decimals than the token has', () => {
    expect(readPaymentAmount('1,000.001', 2)).toEqual({
      units: '',
      error:
        'This asset has 2 decimal places. Use at most 2 digits after the point.',
    })
  })

  it('reads nothing while the decimals are unknown or the field empty', () => {
    expect(readPaymentAmount('1,200.00', null)).toEqual({
      units: '',
      error: null,
    })
    expect(readPaymentAmount('  ', 7)).toEqual({ units: '', error: null })
  })
})

describe('formatAmountInput', () => {
  it('groups thousands and shows the cents', () => {
    expect(formatAmountInput('1200', 7)).toBe('1,200.00')
    expect(formatAmountInput('1200.5', 7)).toBe('1,200.50')
    expect(formatAmountInput('0.1', 7)).toBe('0.10')
  })

  it('never drops a typed digit: the field shows what is signed', () => {
    expect(formatAmountInput('1234.5678', 7)).toBe('1,234.5678')
    expect(readPaymentAmount(formatAmountInput('1234.5678', 7), 7)).toEqual(
      readPaymentAmount('1234.5678', 7)
    )
  })

  it('is stable on an amount it already formatted', () => {
    expect(formatAmountInput('1,200.00', 7)).toBe('1,200.00')
  })

  it('shows no fraction for a token without decimals', () => {
    expect(formatAmountInput('1200', 0)).toBe('1,200')
  })

  it('leaves text it cannot read as typed, for the field to explain', () => {
    expect(formatAmountInput('1.2.3', 7)).toBe('1.2.3')
    expect(formatAmountInput('', 7)).toBe('')
    expect(formatAmountInput('1200', null)).toBe('1200')
  })
})
