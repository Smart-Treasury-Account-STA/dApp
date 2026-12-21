import { describe, expect, it } from 'vitest'

import {
  displayOperation,
  paymentApprovalText,
  paymentLabels,
  paymentSummary,
  preparePayment,
} from '@/features/payments/payment-request'
import type { PaymentRequest } from '@/features/payments/payment-request'
import {
  validatePaymentDraft,
  validateSplitDraft,
} from '@/features/treasury/drafts'

const TREASURY = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const ADA = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const GRACE = 'GBFOESUTANPJZVQUZVKC5YCS4FB6AE5SX2R3JEDRK5JHKR22JXV4VNIV'
const unit = { decimals: 7, symbol: 'USDC' }

const transfer: PaymentRequest = {
  kind: 'transfer',
  asset: USDC,
  unit,
  recipient: { address: ADA, name: 'Ada' },
  amount: 15_000_000n,
}

const split: PaymentRequest = {
  kind: 'split',
  asset: USDC,
  unit,
  recipients: [
    { beneficiary: { address: ADA, name: 'Ada' }, amount: 333_300_000n },
    { beneficiary: { address: GRACE, name: null }, amount: 333_400_000n },
  ],
}

describe('preparePayment', () => {
  it('builds the transfer draft the existing builder signs', () => {
    const prepared = preparePayment(transfer, {
      nonce: '42',
      policyVersion: 3,
    })
    expect(prepared).toEqual({
      kind: 'transfer',
      draft: {
        asset: USDC,
        destination: ADA,
        amount: '15000000',
        nonce: '42',
        expectedPolicyVersion: 3,
      },
    })
    if (prepared.kind === 'transfer') {
      expect(() => validatePaymentDraft(prepared.draft)).not.toThrow()
    }
  })

  it('builds the split draft, one row per beneficiary in order', () => {
    const prepared = preparePayment(split, { nonce: '7', policyVersion: 1 })
    expect(prepared).toEqual({
      kind: 'split',
      draft: {
        asset: USDC,
        destinations: [
          { destination: ADA, amount: '333300000' },
          { destination: GRACE, amount: '333400000' },
        ],
        nonce: '7',
        expectedPolicyVersion: 1,
      },
    })
    if (prepared.kind === 'split') {
      expect(() => validateSplitDraft(prepared.draft)).not.toThrow()
    }
  })
})

describe('paymentSummary', () => {
  it('states the exact amount and the full address', () => {
    expect(paymentSummary(transfer)).toBe(
      `Pay 1.5 USDC to Ada (${ADA}), now, from this treasury.`
    )
  })

  it('states the total and every row of several, unnamed rows by address', () => {
    expect(paymentSummary(split)).toBe(
      `Pay 66.67 USDC in total to 2 beneficiaries, now, from this treasury: 33.33 USDC to Ada (${ADA}); 33.34 USDC to ${GRACE}.`
    )
  })
})

describe('displayOperation', () => {
  it('describes a smart account write, so the confirm step checks the rule', () => {
    const operation = displayOperation(transfer, TREASURY, '42')
    expect(operation).toMatchObject({
      contractId: TREASURY,
      functionName: 'execute_transfer_payment',
      strategy: 'custom-account',
      summary: paymentSummary(transfer),
    })
    expect(displayOperation(split, TREASURY, '7').functionName).toBe(
      'execute_split_payment'
    )
  })
})

describe('paymentLabels', () => {
  it('states the amount in the token unit for a single payment', () => {
    expect(paymentLabels(transfer)).toEqual({
      confirmedTitle: 'Payment sent',
      submittedTitle: 'Payment submitted',
      amountUnit: { assetId: USDC, unit },
    })
  })

  it('counts the beneficiaries of several', () => {
    expect(paymentLabels(split)).toMatchObject({
      confirmedTitle: 'Payment sent to 2 beneficiaries',
    })
  })
})

describe('paymentApprovalText', () => {
  it('counts one approval and says the wallet asks twice', () => {
    expect(
      paymentApprovalText(displayOperation(transfer, TREASURY, '42'))
    ).toBe(
      '1 wallet approval. Your wallet asks twice: first to authorize the payment, then to sign the transaction.'
    )
  })

  it('says nothing while no payment is staged', () => {
    expect(paymentApprovalText(undefined)).toBeNull()
  })
})
