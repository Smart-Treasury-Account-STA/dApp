import { Keypair } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import {
  bannerCopy,
  onChainAddresses,
  planRows,
  plannedStatus,
  recheckDismiss,
  recheckReplace,
  validateReplacement,
} from './guardian-resume'

const OWNER = Keypair.random().publicKey()
const A = Keypair.random().publicKey()
const B = Keypair.random().publicKey()
const NEW = Keypair.random().publicKey()
const C = Keypair.random().publicKey()
const contact = (address: string, name: string) => ({
  address,
  name,
  role: 'guardian' as const,
})

describe('onChainAddresses', () => {
  it('keeps only addresses whose check succeeded with true', () => {
    expect(
      onChainAddresses({ [A]: 'yes', [B]: 'loading', x: 'error', y: 'no' })
    ).toEqual(new Set([A]))
  })
})

describe('planRows', () => {
  const contacts = [contact(A, 'Ana'), contact(B, 'Ben')]

  it('drops confirmed on-chain guardians and lets a spare one be dismissed', () => {
    const rows = planRows({
      contacts,
      statuses: { [A]: 'no', [B]: 'yes' },
      count: 2,
      threshold: 2,
      recoveryFetching: false,
    })
    expect(rows.map((r) => r.contact.address)).toEqual([A])
    // added 2 + others 0 >= 2
    expect(rows[0].canDismiss).toBe(true)
  })

  it('refuses a dismissal that leaves recovery unreachable', () => {
    const rows = planRows({
      contacts: [contact(A, 'Ana')],
      statuses: { [A]: 'no' },
      count: 1,
      threshold: 2,
      recoveryFetching: false,
    })
    expect(rows[0].canDismiss).toBe(false)
  })

  it('allows dismissing one of two when the other still reaches the threshold', () => {
    const rows = planRows({
      contacts,
      statuses: { [A]: 'no', [B]: 'no' },
      count: 1,
      threshold: 2,
      recoveryFetching: false,
    })
    expect(rows.map((r) => r.canDismiss)).toEqual([true, true])
  })

  it('offers no dismissal while any status is loading or errored', () => {
    for (const unknown of ['loading', 'error'] as const) {
      const rows = planRows({
        contacts,
        statuses: { [A]: 'no', [B]: unknown },
        count: 5,
        threshold: 1,
        recoveryFetching: false,
      })
      expect(rows.map((r) => r.canDismiss)).toEqual([false, false])
    }
  })

  it('treats a missing status as loading and ignores other roles', () => {
    const rows = planRows({
      contacts: [
        { ...contact(B, 'Ben'), role: 'signer' as never },
        contact(A, 'Ana'),
      ],
      statuses: {},
      count: 3,
      threshold: 1,
      recoveryFetching: false,
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].canDismiss).toBe(false)
  })

  it('uses 1 when the threshold is not stored', () => {
    const rows = planRows({
      contacts: [contact(A, 'Ana')],
      statuses: { [A]: 'no' },
      count: 0,
      threshold: null,
      recoveryFetching: false,
    })
    expect(rows[0].canDismiss).toBe(false)
  })
})

describe('plannedStatus', () => {
  it('maps a refetch of a not-yet answer to loading so a stale no is never believed', () => {
    expect(
      plannedStatus({ isError: false, isFetching: true, data: false })
    ).toBe('loading')
    expect(
      plannedStatus({ isError: true, isFetching: true, data: undefined })
    ).toBe('loading')
  })

  it('keeps a confirmed guardian as yes while it refetches or after a failed refetch', () => {
    expect(
      plannedStatus({ isError: false, isFetching: true, data: true })
    ).toBe('yes')
    expect(
      plannedStatus({ isError: true, isFetching: false, data: true })
    ).toBe('yes')
  })

  it('maps a failed refetch of a not-yet answer to error', () => {
    expect(
      plannedStatus({ isError: true, isFetching: false, data: false })
    ).toBe('error')
  })

  it('maps settled results', () => {
    expect(
      plannedStatus({ isError: true, isFetching: false, data: undefined })
    ).toBe('error')
    expect(
      plannedStatus({ isError: false, isFetching: false, data: undefined })
    ).toBe('loading')
    expect(
      plannedStatus({ isError: false, isFetching: false, data: true })
    ).toBe('yes')
    expect(
      plannedStatus({ isError: false, isFetching: false, data: false })
    ).toBe('no')
  })
})

describe('planRows replace gate', () => {
  it('offers Replace on a settled row, never while its check is loading', () => {
    const rows = planRows({
      contacts: [contact(A, 'Ana'), contact(B, 'Ben'), contact(C, 'Cy')],
      statuses: { [A]: 'no', [B]: 'loading', [C]: 'error' },
      count: 0,
      threshold: 2,
      recoveryFetching: false,
    })
    expect(rows.map((r) => [r.contact.address, r.canReplace])).toEqual([
      [A, true],
      [B, false],
      [C, true],
    ])
  })

  it('keeps a confirmed guardian out of the list while its check refetches', () => {
    const refetching = plannedStatus({
      isError: false,
      isFetching: true,
      data: true,
    })
    const rows = planRows({
      contacts: [contact(A, 'Ana'), contact(B, 'Ben')],
      statuses: { [A]: refetching, [B]: 'no' },
      count: 1,
      threshold: 2,
      recoveryFetching: false,
    })
    expect(rows.map((r) => r.contact.address)).toEqual([B])
  })
})

describe('planRows threshold hint', () => {
  const contacts = [contact(A, 'Ana'), contact(B, 'Ben')]

  it('blames the threshold only when every check has settled', () => {
    const settled = planRows({
      contacts: [contact(A, 'Ana')],
      statuses: { [A]: 'no' },
      count: 1,
      threshold: 2,
      recoveryFetching: false,
    })
    expect(settled[0].thresholdBlocks).toBe(true)
  })

  it('does not blame the threshold while another check or the count is unsettled', () => {
    for (const unknown of ['loading', 'error'] as const) {
      const rows = planRows({
        contacts,
        statuses: { [A]: 'no', [B]: unknown },
        count: 0,
        threshold: 3,
        recoveryFetching: false,
      })
      expect(rows.map((r) => r.thresholdBlocks)).toEqual([false, false])
    }
    const refetching = planRows({
      contacts: [contact(A, 'Ana')],
      statuses: { [A]: 'no' },
      count: 1,
      threshold: 2,
      recoveryFetching: true,
    })
    expect(refetching[0].thresholdBlocks).toBe(false)
  })

  it('does not blame the threshold when Dismiss is allowed', () => {
    const rows = planRows({
      contacts,
      statuses: { [A]: 'no', [B]: 'no' },
      count: 1,
      threshold: 2,
      recoveryFetching: false,
    })
    expect(rows.map((r) => r.thresholdBlocks)).toEqual([false, false])
  })
})

describe('recheckReplace', () => {
  it('replaces only when neither address is a guardian', () => {
    expect(recheckReplace({ oldIsGuardian: false, newIsGuardian: false })).toBe(
      'replace'
    )
  })

  it('refuses a new address that is already a guardian', () => {
    expect(recheckReplace({ oldIsGuardian: false, newIsGuardian: true })).toBe(
      'new-is-guardian'
    )
  })

  it('stops when the old address became a guardian, whatever the new one', () => {
    // Checked first: the old row, and the form inside it, then disappear, so
    // a field error would land nowhere.
    expect(recheckReplace({ oldIsGuardian: true, newIsGuardian: false })).toBe(
      'changed'
    )
    expect(recheckReplace({ oldIsGuardian: true, newIsGuardian: true })).toBe(
      'changed'
    )
  })
})

describe('recheckDismiss', () => {
  const contacts = [contact(A, 'Ana'), contact(B, 'Ben')]

  it('dismisses when the fresh reads still allow it', () => {
    expect(
      recheckDismiss({
        address: A,
        contacts,
        recovery: { count: 1, threshold: 2 },
        isGuardian: { [A]: false, [B]: false },
      })
    ).toBe('dismiss')
  })

  it('refuses when the fresh reads no longer allow it', () => {
    expect(
      recheckDismiss({
        address: A,
        contacts,
        recovery: { count: 0, threshold: 2 },
        isGuardian: { [A]: false, [B]: false },
      })
    ).toBe('changed')
    // A became a guardian meanwhile: its row is gone.
    expect(
      recheckDismiss({
        address: A,
        contacts,
        recovery: { count: 2, threshold: 2 },
        isGuardian: { [A]: true, [B]: false },
      })
    ).toBe('changed')
  })

  it('stops without a fresh recovery state even when the fallback would allow it', () => {
    expect(
      recheckDismiss({
        address: A,
        contacts,
        recovery: null,
        isGuardian: { [A]: false, [B]: false },
      })
    ).toBe('unconfirmed')
  })
})

describe('planRows while the recovery state refetches', () => {
  it('offers no dismissal until the recovery query has settled', () => {
    const args = {
      contacts: [contact(A, 'Ana')],
      statuses: { [A]: 'no' as const },
      count: 2,
      threshold: 1,
    }
    expect(planRows({ ...args, recoveryFetching: true })[0].canDismiss).toBe(
      false
    )
    expect(planRows({ ...args, recoveryFetching: false })[0].canDismiss).toBe(
      true
    )
  })
})

describe('bannerCopy', () => {
  const base = {
    count: 0,
    threshold: 1 as number | null,
    sessionActive: false,
    available: true,
  }

  it('says there are no guardians and links to add them', () => {
    expect(bannerCopy(base)).toEqual({
      line: 'No guardians yet. No one can recover this treasury if your wallet is lost.',
      addGuardiansLink: true,
      seePlannedButton: true,
    })
  })

  it('offers the sign-in button only without a session on an available host', () => {
    expect(bannerCopy({ ...base, sessionActive: true }).seePlannedButton).toBe(
      false
    )
    expect(bannerCopy({ ...base, available: false }).seePlannedButton).toBe(
      false
    )
  })

  it('pluralises the shortfall sentence', () => {
    expect(bannerCopy({ ...base, count: 1, threshold: 2 })).toMatchObject({
      line: 'Recovery needs 2 guardians and only 1 is added.',
      addGuardiansLink: false,
    })
    expect(bannerCopy({ ...base, count: 1, threshold: 3 }).line).toBe(
      'Recovery needs 3 guardians and only 1 is added.'
    )
    expect(bannerCopy({ ...base, count: 2, threshold: 3 }).line).toBe(
      'Recovery needs 3 guardians and only 2 are added.'
    )
  })

  it('shows no line when recovery is not short', () => {
    expect(bannerCopy({ ...base, count: 2, threshold: 2 }).line).toBeNull()
    expect(bannerCopy({ ...base, threshold: null }).line).toBeNull()
  })
})

describe('validateReplacement', () => {
  const ctx = {
    ownerAddress: OWNER,
    contactAddresses: [A, B],
    onChain: new Set<string>(),
  }

  it('accepts a fresh name and address', () => {
    expect(validateReplacement({ name: ' Cy ', address: NEW }, ctx)).toEqual({
      ok: true,
      value: { name: 'Cy', address: NEW },
    })
  })

  it('applies the row rules', () => {
    const r = validateReplacement({ name: '', address: 'nope' }, ctx)
    expect(r).toEqual({
      ok: false,
      errors: {
        name: 'Name must be 1 to 64 characters.',
        address: 'Enter a valid Stellar address (G… or C…).',
      },
    })
  })

  it('refuses the owner, an existing contact and an on-chain guardian', () => {
    const msg = (address: string, onChain = new Set<string>()) => {
      const r = validateReplacement({ name: 'X', address }, { ...ctx, onChain })
      return r.ok ? null : r.errors.address
    }
    expect(msg(OWNER)).toBe("Your own wallet can't be its guardian.")
    expect(msg(A)).toBe('This address is already in the list.')
    expect(msg(NEW, new Set([NEW]))).toBe('This address is already a guardian.')
  })
})
