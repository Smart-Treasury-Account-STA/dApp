import { describe, expect, it } from 'vitest'

import { classifyProbeFailure, isWholePaymentReason } from './policyProbe'

describe('classifyProbeFailure', () => {
  it('maps each contract code to the dimension it rejected', () => {
    expect(classifyProbeFailure('Error(Contract, #2008)')).toEqual({
      allowed: false,
      reason: 'operation',
      code: 2008,
    })
    expect(classifyProbeFailure('Error(Contract, #2003)')).toEqual({
      allowed: false,
      reason: 'asset',
      code: 2003,
    })
    expect(classifyProbeFailure('Error(Contract, #2005)')).toEqual({
      allowed: false,
      reason: 'amount',
      code: 2005,
    })
    expect(classifyProbeFailure('Error(Contract, #2004)')).toEqual({
      allowed: false,
      reason: 'destination',
      code: 2004,
    })
    expect(classifyProbeFailure('Error(Contract, #2006)')).toEqual({
      allowed: false,
      reason: 'version',
      code: 2006,
    })
  })

  it('reports an unrecognised failure as unknown rather than guessing', () => {
    expect(classifyProbeFailure('Bad union switch: 1')).toEqual({
      allowed: false,
      reason: 'unknown',
    })
  })
})

describe('isWholePaymentReason', () => {
  it('treats the per-destination dimensions as belonging to that destination', () => {
    expect(isWholePaymentReason('destination')).toBe(false)
    expect(isWholePaymentReason('amount')).toBe(false)
  })

  it('treats asset, operation and version as belonging to the whole payment', () => {
    // A split checks policy once per destination, so these surface on whichever
    // destination happens to be first -- blaming that entry sends the operator
    // to edit an address that was never the problem.
    expect(isWholePaymentReason('asset')).toBe(true)
    expect(isWholePaymentReason('operation')).toBe(true)
    expect(isWholePaymentReason('version')).toBe(true)
  })

  it('does not blame a destination for a code it could not classify', () => {
    expect(isWholePaymentReason('unknown')).toBe(true)
  })
})
