import { describe, expect, it } from 'vitest'

import {
  canStageEnable,
  enablePaymentsLabels,
  paymentsState,
} from '@/features/security/payments-state'
import type { Read } from '@/features/security/security-state'

const ok = (data: boolean): Read<boolean> => ({ status: 'success', data })
const pending: Read<boolean> = { status: 'pending', data: undefined }
const failed: Read<boolean> = { status: 'error', data: undefined }

describe('paymentsState', () => {
  it('is enabled when transfer and split are both allowed', () => {
    expect(paymentsState(ok(true), ok(true))).toEqual({ kind: 'enabled' })
  })

  it('lists transfer when only it is missing', () => {
    expect(paymentsState(ok(false), ok(true))).toEqual({
      kind: 'disabled',
      missing: ['transfer'],
    })
  })

  it('lists split when only it is missing', () => {
    expect(paymentsState(ok(true), ok(false))).toEqual({
      kind: 'disabled',
      missing: ['split'],
    })
  })

  it('lists both, transfer first, when neither is allowed', () => {
    expect(paymentsState(ok(false), ok(false))).toEqual({
      kind: 'disabled',
      missing: ['transfer', 'split'],
    })
  })

  it('is unreadable, never disabled, when either read failed', () => {
    expect(paymentsState(failed, ok(true))).toEqual({ kind: 'unreadable' })
    expect(paymentsState(ok(false), failed)).toEqual({ kind: 'unreadable' })
    expect(paymentsState(failed, pending)).toEqual({ kind: 'unreadable' })
  })

  it('is loading while either read is pending', () => {
    expect(paymentsState(pending, ok(true))).toEqual({ kind: 'loading' })
    expect(paymentsState(ok(false), pending)).toEqual({ kind: 'loading' })
  })
})

describe('enablePaymentsLabels', () => {
  it('says what remains when two operations are missing', () => {
    expect(enablePaymentsLabels(['transfer', 'split'])).toEqual({
      operation: 'transfer',
      labels: {
        confirmedTitle:
          'Transfers enabled. One more approval enables payments.',
        submittedTitle: 'Transfers enabling submitted',
      },
    })
  })

  it('says payments are enabled only for the last missing operation', () => {
    expect(enablePaymentsLabels(['split'])).toEqual({
      operation: 'split',
      labels: {
        confirmedTitle: 'Payments enabled',
        submittedTitle: 'Enabling payments submitted',
      },
    })
    expect(enablePaymentsLabels(['transfer'])?.labels.confirmedTitle).toBe(
      'Payments enabled'
    )
  })

  it('labels split first when transfer is allowed but two remain', () => {
    expect(
      enablePaymentsLabels(['split', 'transfer'])?.labels.confirmedTitle
    ).toMatch(/^Splits enabled/)
  })

  it('has nothing to stage when nothing is missing', () => {
    expect(enablePaymentsLabels([])).toBeNull()
  })
})

describe('canStageEnable', () => {
  it('is enabled only when nothing is staging, submitting or refetching', () => {
    const idle = { staging: false, submitting: false, fetching: false }
    expect(canStageEnable(idle)).toBe(true)
    expect(canStageEnable({ ...idle, staging: true })).toBe(false)
    expect(canStageEnable({ ...idle, submitting: true })).toBe(false)
    expect(canStageEnable({ ...idle, fetching: true })).toBe(false)
  })
})
