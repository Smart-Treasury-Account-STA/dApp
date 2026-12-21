import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  describeSimulationFailure,
  explainContractError,
  explainSmartAccountError,
  makeNonce,
} from './format'

describe('makeNonce', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("draws from the platform CSPRNG with sta-sdk's layout: 30 high bits, 32 low bits", () => {
    // sta-sdk's randomNonce (auth.ts): high = words[0] & 0x3fffffff,
    // low = words[1]. All-ones words pin both masks and the shift.
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(
      (array) => {
        ;(array as Uint32Array).fill(0xffff_ffff)
        return array
      }
    )

    expect(makeNonce()).toBe(((0x3fff_ffffn << 32n) | 0xffff_ffffn).toString())
  })

  it('never uses Math.random', () => {
    const random = vi.spyOn(Math, 'random')

    makeNonce()

    expect(random).not.toHaveBeenCalled()
  })

  it('gives 1,000 distinct nonces, each a non-negative 62-bit integer', () => {
    const nonces = Array.from({ length: 1_000 }, () => makeNonce())

    expect(new Set(nonces).size).toBe(1_000)
    for (const nonce of nonces) {
      const value = BigInt(nonce)
      expect(value >= 0n && value < 1n << 62n).toBe(true)
    }
  })
})

describe('describeSimulationFailure', () => {
  it('attributes a contract error code to the contract, with its meaning', () => {
    const result = describeSimulationFailure(
      'HostError: Error(Contract, #2006)\n  0: [Diagnostic Event] ...'
    )

    expect(result.rejectedByContract).toBe(true)
    expect(result.detail).toMatch(/Policy version changed/)
  })

  it('still attributes an unmapped contract code to the contract', () => {
    const result = describeSimulationFailure(
      'HostError: Error(Contract, #9999)'
    )

    expect(result.rejectedByContract).toBe(true)
    expect(result.detail).toMatch(/#9999/)
  })

  it('does not blame the contract for a malformed-argument host error', () => {
    const result = describeSimulationFailure(
      'HostError: Error(Object, InvalidInput)\n  data:"ScMap was not sorted by key for conversion to host object"'
    )

    expect(result.rejectedByContract).toBe(false)
    // Must not read as an enforcement decision the way the old copy did
    // ("The testnet policy engine rejected this payment").
    expect(result.detail).not.toMatch(
      /policy engine rejected|rejected this payment/i
    )
    expect(result.detail).toMatch(/could not be encoded/i)
    expect(result.detail).toMatch(/client-side fault/i)
  })

  it('does not blame the contract for a client-side response parse failure', () => {
    const result = describeSimulationFailure('Bad union switch: 1')

    expect(result.rejectedByContract).toBe(false)
    expect(result.detail).toMatch(/could not read|response/i)
  })

  it('classifies a missing-authorization error as authorization, not a client fault', () => {
    // Simulating execute_transfer_payment without the SmartAccount custom auth
    // entries is expected to fail this way during preflight. It is neither a
    // policy rejection nor a bug.
    const result = describeSimulationFailure(
      'HostError: Error(Auth, InvalidAction)'
    )

    expect(result.kind).toBe('authorization')
    expect(result.rejectedByContract).toBe(false)
    expect(result.detail).toMatch(/authoriz/i)
  })

  it('labels an encoding fault distinctly from an authorization one', () => {
    expect(
      describeSimulationFailure('HostError: Error(Object, InvalidInput)').kind
    ).toBe('encoding')
  })

  it('reports an archived-state hint when the response cannot be parsed', () => {
    const result = describeSimulationFailure('Bad union switch: 1')

    expect(result.detail).toMatch(/archiv/i)
  })
})

describe('explainContractError — Stellar Asset Contract codes', () => {
  // These four were reproduced against the live testnet SAC. The token raises
  // them from a range no contract in this project uses, and before they were
  // mapped an operator saw only "Contract rejected with code #11", which says
  // nothing about what to do.
  it('explains a deauthorized trustline (#11) rather than echoing the number', () => {
    const result = explainContractError('HostError: Error(Contract, #11)')

    expect(result).toMatch(/trustline/i)
    expect(result).toMatch(/not authorized/i)
    expect(result).not.toMatch(/code #11/)
  })

  it('explains an insufficient balance (#10)', () => {
    expect(explainContractError('HostError: Error(Contract, #10)')).toMatch(
      /balance/i
    )
  })

  it('explains a missing trustline (#13)', () => {
    expect(explainContractError('HostError: Error(Contract, #13)')).toMatch(
      /no trustline/i
    )
  })

  it('explains a negative amount (#8)', () => {
    expect(explainContractError('HostError: Error(Contract, #8)')).toMatch(
      /positive/i
    )
  })

  it('still falls back to the raw code for an asset error that was not verified', () => {
    // Guessing at an unreproduced code risks showing a confidently wrong
    // explanation, which is worse than showing the number.
    expect(explainContractError('HostError: Error(Contract, #9)')).toBe(
      'Contract rejected with code #9.'
    )
  })
})

describe('explainContractError — emergency controls', () => {
  it('explains unpausing a treasury that is not paused (#1001)', () => {
    const result = explainContractError('HostError: Error(Contract, #1001)')

    expect(result).toMatch(/not paused/i)
    expect(result).not.toMatch(/code #1001/)
  })

  it('explains a pause or resume from a wallet that is not the owner (#8011)', () => {
    const result = explainContractError('HostError: Error(Contract, #8011)')

    expect(result).toMatch(/owner/i)
    expect(result).not.toMatch(/code #8011/)
  })

  it('does not guess at the neighbouring pausable code (#1000)', () => {
    expect(explainContractError('HostError: Error(Contract, #1000)')).toBe(
      'Contract rejected with code #1000.'
    )
  })
})

describe('explainContractError — recovery manager guardian changes', () => {
  it.each([
    [4002, 'A recovery needs at least 1 guardian approval.'],
    [4003, 'This address is already a guardian.'],
    [4004, 'This address is not a guardian.'],
    [4016, 'No removal is scheduled for this guardian.'],
    [4017, 'No change to the guardian approvals is proposed.'],
    [4018, 'The delay of about 24 hours has not passed yet.'],
    [4021, 'Recovery would need more guardians than this treasury would have.'],
  ])('explains #%i', (code, message) => {
    expect(explainContractError(`Error(Contract, #${code})`)).toBe(message)
  })
})

describe('explainContractError — recovery and guardian freeze', () => {
  it.each([
    [4005, 'A recovery request with this id already exists.'],
    [4006, 'This recovery request was not found.'],
    [4007, 'This guardian has already approved this recovery.'],
    [4008, 'Not enough guardian approvals to finalize this recovery yet.'],
    [4009, 'This recovery cannot be finalized yet: its delay has not passed.'],
    [4010, 'This recovery was cancelled.'],
    [4011, 'This recovery is already finalized.'],
    [4012, 'This recovery already has the most approvals it can hold (20).'],
    [
      4013,
      'The recovery would open with less than its 24-hour delay. Start it again.',
    ],
    [
      4014,
      'This guardian is not active yet: a new guardian counts about 24 hours after it is added.',
    ],
    [
      4015,
      'This wallet is neither an active guardian nor the recovery admin of this treasury.',
    ],
    [4020, 'A recovery needs at least one new signer.'],
    [8009, 'This recovery is not finalized yet, so it cannot be applied.'],
    [8010, 'This recovery was already applied.'],
    [8012, 'There is no new guardian freeze request to apply.'],
  ])('explains #%i', (code, message) => {
    expect(explainContractError(`Error(Contract, #${code})`)).toBe(message)
  })
})

describe('explainSmartAccountError', () => {
  it("resolves #3007 to smart_account's own DuplicateSigner meaning, not intent_registry's collision at the same code", () => {
    // intent_registry's IntentRegistryError also defines #3007 ("execution
    // window is not open yet") -- explainContractError's map (scoped to
    // payment/schedule flows) uses that meaning. This is a *different*
    // function specifically so a signer-management error never picks up
    // the wrong contract's explanation for the same numeric code.
    const message =
      'HostError: Error(Contract, #3007)\n  ...data:[1, [Delegated, GB2K...]]'

    expect(explainSmartAccountError(message)).toMatch(/already a signer/i)
  })

  it('falls back to a generic message for a mapped-range code without specific copy', () => {
    expect(explainSmartAccountError('HostError: Error(Contract, #3001)')).toBe(
      'Contract rejected with code #3001.'
    )
  })

  it('returns null for a message with no contract error code', () => {
    expect(explainSmartAccountError('Connect a wallet first.')).toBeNull()
  })
})
