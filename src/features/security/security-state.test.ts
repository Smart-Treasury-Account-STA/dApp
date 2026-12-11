import { describe, expect, it } from 'vitest'

import {
  describeWriteError,
  emergencyState,
  limitAccess,
  limitRowState,
} from './security-state'

const OWNER = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const OTHER = 'GBFOESUTANPJZVQUZVKC5YCS4FB6AE5SX2R3JEDRK5JHKR22JXV4VNIV'

const pending = { status: 'pending' as const, data: undefined }
const failed = { status: 'error' as const, data: undefined }
function ok<T>(data: T) {
  return { status: 'success' as const, data }
}

describe('limitRowState', () => {
  const sevenDecimals = ok(7)

  it('shows an enabled rule as its limit, in the asset unit', () => {
    expect(
      limitRowState(
        ok({ enabled: true, maxSingleTransfer: 500_000_000n }),
        sevenDecimals
      )
    ).toEqual({ kind: 'limit', amount: '50.00' })
  })

  it('shows a missing rule entry as not enabled, never as a limit of 0', () => {
    expect(limitRowState(ok(null), sevenDecimals)).toEqual({
      kind: 'not-enabled',
    })
  })

  it('shows a disabled rule as not enabled, whatever cap it stored', () => {
    expect(
      limitRowState(
        ok({ enabled: false, maxSingleTransfer: 0n }),
        sevenDecimals
      )
    ).toEqual({ kind: 'not-enabled' })
    expect(
      limitRowState(
        ok({ enabled: false, maxSingleTransfer: 10n }),
        sevenDecimals
      )
    ).toEqual({ kind: 'not-enabled' })
  })

  it('keeps a failed read distinct from not enabled', () => {
    expect(limitRowState(failed, sevenDecimals)).toEqual({
      kind: 'unreadable',
    })
    // A rule known to be off needs no decimals; one with a cap does.
    expect(
      limitRowState(
        ok({ enabled: true, maxSingleTransfer: 500_000_000n }),
        failed
      )
    ).toEqual({ kind: 'unreadable' })
    expect(limitRowState(ok(null), failed)).toEqual({ kind: 'not-enabled' })
  })

  it('waits for both the rule and the decimals before showing a limit', () => {
    expect(limitRowState(pending, sevenDecimals)).toEqual({ kind: 'loading' })
    expect(
      limitRowState(
        ok({ enabled: true, maxSingleTransfer: 500_000_000n }),
        pending
      )
    ).toEqual({ kind: 'loading' })
  })
})

describe('limitAccess', () => {
  it('asks a disconnected visitor to connect', () => {
    expect(limitAccess(null, OWNER)).toBe('connect')
  })

  it('lets the treasury creator edit', () => {
    expect(limitAccess(OWNER, OWNER)).toBe('creator')
  })

  it('shows anyone else the limits read only', () => {
    expect(limitAccess(OTHER, OWNER)).toBe('read-only')
  })
})

describe('emergencyState', () => {
  const active = ok({ paused: false, frozen: false })
  const paused = ok({ paused: true, frozen: false })
  const frozen = ok({ paused: true, frozen: true })

  it('offers the owner Pause and Freeze on an active treasury', () => {
    expect(
      emergencyState({ walletAddress: OWNER, status: active, owner: ok(OWNER) })
    ).toEqual({ kind: 'owner', actions: ['pause', 'freeze'] })
  })

  it('puts Resume in place of Pause once paused', () => {
    expect(
      emergencyState({ walletAddress: OWNER, status: paused, owner: ok(OWNER) })
    ).toEqual({ kind: 'owner', actions: ['resume', 'freeze'] })
  })

  it('offers nothing on a frozen treasury, to anyone', () => {
    for (const walletAddress of [OWNER, OTHER, null]) {
      expect(
        emergencyState({ walletAddress, status: frozen, owner: ok(OWNER) })
      ).toEqual({ kind: 'frozen' })
    }
  })

  it('shows a disconnected visitor the actions, behind a connect step', () => {
    expect(
      emergencyState({ walletAddress: null, status: paused, owner: pending })
    ).toEqual({ kind: 'connect', actions: ['resume', 'freeze'] })
  })

  it('tells a connected non-owner who can act', () => {
    expect(
      emergencyState({ walletAddress: OTHER, status: active, owner: ok(OWNER) })
    ).toEqual({ kind: 'not-owner', paused: false })
    expect(
      emergencyState({ walletAddress: OTHER, status: paused, owner: ok(OWNER) })
    ).toEqual({ kind: 'not-owner', paused: true })
  })

  it('offers nothing while the owner is unknown', () => {
    expect(
      emergencyState({ walletAddress: OWNER, status: active, owner: pending })
    ).toEqual({ kind: 'loading' })
    expect(
      emergencyState({ walletAddress: OWNER, status: active, owner: failed })
    ).toEqual({ kind: 'owner-unknown' })
    expect(
      emergencyState({ walletAddress: OWNER, status: active, owner: ok(null) })
    ).toEqual({ kind: 'owner-unknown' })
  })

  it('offers nothing until the status is read, so Pause never replaces a needed Resume', () => {
    expect(
      emergencyState({
        walletAddress: OWNER,
        status: pending,
        owner: ok(OWNER),
      })
    ).toEqual({ kind: 'loading' })
    expect(
      emergencyState({ walletAddress: OWNER, status: failed, owner: ok(OWNER) })
    ).toEqual({ kind: 'unreadable' })
  })
})

describe('describeWriteError', () => {
  it("explains a contract's own error code", () => {
    expect(
      describeWriteError(
        new Error(
          'simulation failed: HostError: Error(Contract, #8011)\n\nEvent log (newest first):\n 0: [#3] ...'
        )
      )
    ).toMatch(/owner/i)
  })

  it('reads the code from the contract error, not an earlier number', () => {
    expect(
      describeWriteError(
        new Error('step #2 failed: HostError: Error(Contract, #1001)')
      )
    ).toMatch(/not paused/i)
  })

  it('passes any other failure through as it was raised', () => {
    expect(describeWriteError(new Error('User declined the request.'))).toBe(
      'User declined the request.'
    )
    expect(describeWriteError('plain text')).toBe('plain text')
  })
})
