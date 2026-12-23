import { describe, expect, it } from 'vitest'

import {
  cancelLabels,
  cancelSignInNote,
  signerRefusal,
} from '@/features/records/cancel-state'
import { findAuthorizingPath } from '@/lib/treasurySecurity'
import type { ContextRule } from '@/types'

const WALLET = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const OTHER = 'GBFOESUTANPJZVQUZVKC5YCS4FB6AE5SX2R3JEDRK5JHKR22JXV4VNIV'

function rule(overrides: Partial<ContextRule> & { id: number }): ContextRule {
  return {
    name: `rule ${overrides.id}`,
    contextType: 'default',
    signerCount: 1,
    signers: [],
    signerAddresses: [WALLET],
    policyCount: 0,
    ...overrides,
  }
}

describe('signerRefusal: rules', () => {
  it('lets a sole signer cancel', () => {
    const path = findAuthorizingPath([rule({ id: 0 })], WALLET)
    expect(signerRefusal(path)).toBeNull()
  })

  it('lets a policy decide when the wallet is on a policy rule', () => {
    const path = findAuthorizingPath(
      [
        rule({
          id: 0,
          signerCount: 2,
          signerAddresses: [WALLET, OTHER],
          policyCount: 1,
        }),
      ],
      WALLET
    )
    expect(signerRefusal(path)).toBeNull()
  })

  it('refuses when every rule of the wallet needs more signers', () => {
    const path = findAuthorizingPath(
      [rule({ id: 0, signerCount: 2, signerAddresses: [WALLET, OTHER] })],
      WALLET
    )
    expect(signerRefusal(path)).toBe(
      'Cancelling needs the approval of 2 signers, and this app collects only this wallet’s. Nothing was sent.'
    )
  })

  it('names the smallest number of signers among the rules', () => {
    const path = findAuthorizingPath(
      [
        rule({ id: 0, signerCount: 3, signerAddresses: [WALLET, OTHER, 'G3'] }),
        rule({ id: 1, signerCount: 2, signerAddresses: [WALLET, OTHER] }),
      ],
      WALLET
    )
    expect(signerRefusal(path)).toMatch(
      /^Cancelling needs the approval of 2 signers/
    )
  })

  it('refuses a wallet that signs on no rule of the treasury', () => {
    const path = findAuthorizingPath(
      [rule({ id: 0, signerAddresses: [OTHER] })],
      WALLET
    )
    expect(signerRefusal(path)).toBe(
      'This wallet does not sign for this treasury, so it cannot cancel this. Nothing was sent.'
    )
  })
})

describe('cancelLabels', () => {
  it('words a deferred payment', () => {
    expect(cancelLabels('deferred')).toEqual({
      title: 'Cancel this payment?',
      action: 'Cancel payment',
      confirmedTitle: 'Payment cancelled',
    })
  })

  it('words a recurring schedule', () => {
    expect(cancelLabels('recurring')).toEqual({
      title: 'Cancel this schedule?',
      action: 'Cancel schedule',
      confirmedTitle: 'Schedule cancelled',
    })
  })
})

describe('signerRefusal', () => {
  it('answers before the on-chain id is looked up', () => {
    const path = findAuthorizingPath(
      [rule({ id: 0, signerAddresses: [OTHER] })],
      WALLET
    )
    expect(signerRefusal(path)).toBe(
      'This wallet does not sign for this treasury, so it cannot cancel this. Nothing was sent.'
    )
  })

  it('has nothing to say for a sole signer', () => {
    expect(signerRefusal(findAuthorizingPath([rule({ id: 0 })], WALLET))).toBe(
      null
    )
  })
})

describe('cancelSignInNote', () => {
  const ready = {
    canSignIn: true,
    sessionActive: false,
    sessionAvailable: true,
  }

  it('says the wallet asks to sign in before the approval', () => {
    expect(cancelSignInNote(ready)).toBe(
      'Before the approval, your wallet asks you to sign in once, so the cancellation is recorded. Signing in sends no transaction.'
    )
  })

  it('says nothing once a session is open', () => {
    expect(cancelSignInNote({ ...ready, sessionActive: true })).toBeNull()
  })

  it('says nothing when this wallet cannot sign in', () => {
    expect(cancelSignInNote({ ...ready, canSignIn: false })).toBeNull()
  })

  it('says nothing when sign-in is not available here', () => {
    expect(cancelSignInNote({ ...ready, sessionAvailable: false })).toBeNull()
  })
})
