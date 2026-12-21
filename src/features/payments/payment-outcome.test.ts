import { describe, expect, it } from 'vitest'

import {
  afterNonceCheck,
  afterSubmit,
} from '@/features/payments/payment-outcome'

describe('afterSubmit', () => {
  it('renews the nonce and goes back to Overview once confirmed', () => {
    expect(afterSubmit({ kind: 'receipt', status: 'SUCCESS' })).toEqual({
      nonce: 'renew',
      next: 'overview',
      notice: null,
    })
  })

  it('keeps the nonce and stays when the network rejected it', () => {
    expect(afterSubmit({ kind: 'receipt', status: 'FAILED' })).toEqual({
      nonce: 'keep',
      next: 'stay',
      notice: null,
    })
  })

  it('keeps the nonce and stays while the transaction is still pending', () => {
    expect(afterSubmit({ kind: 'receipt', status: 'PENDING' })).toEqual({
      nonce: 'keep',
      next: 'stay',
      notice: null,
    })
  })

  it('reads a refusal before the transaction was signed as not sent', () => {
    expect(
      afterSubmit({
        kind: 'error',
        signed: false,
        submissionRejected: false,
        detail: 'The wallet refused to sign.',
      })
    ).toEqual({
      nonce: 'keep',
      next: 'stay',
      notice: {
        title: 'Payment not sent',
        detail: 'The wallet refused to sign.',
      },
    })
  })

  it('reads a signed transaction the network refused to accept as not sent', () => {
    expect(
      afterSubmit({
        kind: 'error',
        signed: true,
        submissionRejected: true,
        detail: 'Submission failed: fee too low.',
      })
    ).toEqual({
      nonce: 'keep',
      next: 'stay',
      notice: {
        title: 'Payment not sent',
        detail: 'Submission failed: fee too low.',
      },
    })
  })

  it('reads any other error after signing as an unknown outcome, never as failed', () => {
    expect(
      afterSubmit({
        kind: 'error',
        signed: true,
        submissionRejected: false,
        detail: 'Network request failed.',
      })
    ).toEqual({
      nonce: 'keep',
      next: 'stay',
      notice: {
        title: 'Payment outcome unknown',
        detail:
          'Network request failed. Your wallet signed this payment and it may still go through: check Overview or the explorer before paying again. Paying again from this form is refused once it has gone through.',
      },
    })
  })
})

describe('afterNonceCheck', () => {
  it('lets a fresh nonce through', () => {
    expect(afterNonceCheck(false)).toEqual({ ok: true })
  })

  it('stops and resets the form when the nonce was already used', () => {
    expect(afterNonceCheck(true)).toEqual({
      ok: false,
      notice: {
        title: 'Already paid',
        detail:
          'A previous payment from this form went through. Check Overview or the explorer before paying again.',
      },
    })
  })
})
