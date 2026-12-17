import { describe, expect, it } from 'vitest'

import {
  canDismissPlanned,
  guardianThreshold,
  plannedGuardians,
} from './guardians'
import type { TreasuryContact } from './treasuryRegistry/types'

const contact = (
  address: string,
  role: TreasuryContact['role']
): TreasuryContact => ({ address, role, name: address })

describe('guardianThreshold', () => {
  it.each([
    [0, 1],
    [1, 1],
    [2, 2],
    [3, 2],
    [4, 4],
    [5, 5],
  ])('%i guardians need %i', (count, expected) => {
    expect(guardianThreshold(count)).toBe(expected)
  })
})

describe('plannedGuardians', () => {
  it('keeps guardian contacts that are not on chain yet', () => {
    const contacts = [
      contact('GA', 'guardian'),
      contact('GB', 'guardian'),
      contact('GC', 'signer'),
      contact('GD', 'beneficiary'),
    ]
    expect(plannedGuardians(contacts, new Set(['GA']))).toEqual([contacts[1]])
  })
})

describe('canDismissPlanned', () => {
  it('is false while the threshold cannot be met', () => {
    expect(
      canDismissPlanned({ added: 1, plannedOthers: 0, threshold: 2 })
    ).toBe(false)
  })
  it('is true once added plus the other planned guardians reach it', () => {
    expect(
      canDismissPlanned({ added: 1, plannedOthers: 1, threshold: 2 })
    ).toBe(true)
  })
})
