import { describe, expect, it } from 'vitest'

import type { GuardianEntry } from '@/lib/guardianLedger'
import type { RecoveryRequest } from '@/lib/recoveryRequests'
import type { ScheduledIntentRecord } from '@/lib/scheduledIntents'
import type { RecoveryRequestsRead } from '@/lib/securityReads'
import type { ContextRule } from '@/types'

import {
  describeOpenRecoveryError,
  describeWriteError,
  emergencyState,
  finalizeCaption,
  freezeView,
  guardianRole,
  limitAccess,
  limitRowState,
  pausedSinceTag,
  protectionLine,
  protectionPill,
  recoveryEarliestLedger,
  recoveryView,
  revocableIntents,
  revokeDescription,
  revokeProgress,
  revokeSignInNote,
  revokeStep,
  revokeView,
  runRevocations,
  showsPaymentLimits,
  timeLeftLabel,
  validateNewWallet,
  viewerGuardianRole,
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

const GUARDIAN = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const GUARDIAN_2 = 'GAHNF7XSYXDT7XUGPCQVT3LIA2EHHHS3U3QVMWIQJXOEFXB4RRVXSAWN'
const NEW_WALLET = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const SMART_ACCOUNT = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const RECOVERY_MANAGER =
  'CCHC4YKVYS3CAZUOUYWYTEMQ6TZDW75WB2BGENUC2CDWDX5RH7NMKZWU'

describe('guardianRole', () => {
  it('is active from the ledger the guardian activates at', () => {
    expect(guardianRole({ activatesAt: 100, removalAt: null }, 100)).toEqual({
      kind: 'active',
    })
  })

  it('is activating one ledger before', () => {
    expect(guardianRole({ activatesAt: 100, removalAt: null }, 99)).toEqual({
      kind: 'activating',
      activatesAt: 100,
    })
  })

  it('stays active while a removal is only scheduled, as the contract does', () => {
    expect(guardianRole({ activatesAt: 100, removalAt: 500 }, 600)).toEqual({
      kind: 'active',
    })
  })

  it('is none without an entry', () => {
    expect(guardianRole({ activatesAt: null, removalAt: null }, 600)).toEqual({
      kind: 'none',
    })
    expect(guardianRole(undefined, 600)).toEqual({ kind: 'none' })
  })
})

describe('showsPaymentLimits', () => {
  it('hides the limits from a wallet that is only a guardian', () => {
    expect(
      showsPaymentLimits({
        isOwner: false,
        isCreator: false,
        isSigner: false,
        isGuardian: true,
      })
    ).toBe(false)
  })

  it('shows them to anyone else, connected or not', () => {
    expect(
      showsPaymentLimits({
        isOwner: false,
        isCreator: false,
        isSigner: true,
        isGuardian: true,
      })
    ).toBe(true)
    expect(
      showsPaymentLimits({
        isOwner: false,
        isCreator: false,
        isSigner: false,
        isGuardian: false,
      })
    ).toBe(true)
  })
})

describe('protectionPill', () => {
  const settings = (threshold: number | null, count: number) =>
    ok({ threshold, count, pendingThreshold: null })

  it('says Protected where the Protection card reads ok', () => {
    expect(protectionPill(settings(2, 3))).toBe('protected')
    expect(protectionPill(settings(null, 1))).toBe('protected')
  })

  it('says Protection pending with no guardian', () => {
    expect(protectionPill(settings(null, 0))).toBe('pending')
  })

  it('says Protection pending while the threshold is above the guardians', () => {
    expect(protectionPill(settings(3, 2))).toBe('pending')
  })

  it('stays Protected with the threshold at the guardian count', () => {
    expect(protectionPill(settings(2, 2))).toBe('protected')
  })

  it('shows nothing while reading, after a failed read or without settings', () => {
    expect(protectionPill(pending)).toBeNull()
    expect(protectionPill(failed)).toBeNull()
    expect(protectionPill(ok(null))).toBeNull()
  })

  it('never disagrees with the Protection card', () => {
    for (const [threshold, count] of [
      [null, 0],
      [1, 1],
      [2, 1],
      [2, 3],
      [3, 3],
    ] as const) {
      const recovery = settings(threshold, count)
      expect(protectionPill(recovery) === 'protected').toBe(
        protectionLine({ recovery }).tone === 'ok'
      )
    }
  })
})

describe('protectionLine', () => {
  const settings = (threshold: number | null, count: number) =>
    ok({ threshold, count, pendingThreshold: null })

  it('counts the guardians and the approvals recovery needs', () => {
    expect(protectionLine({ recovery: settings(2, 3) })).toEqual({
      tone: 'ok',
      text: '3 guardians · Recovery needs 2 of 3',
    })
  })

  it('speaks of one guardian in the singular', () => {
    expect(protectionLine({ recovery: settings(1, 1) })).toEqual({
      tone: 'ok',
      text: '1 guardian · Recovery needs 1 of 1',
    })
  })

  it('warns when there is no guardian', () => {
    expect(protectionLine({ recovery: settings(1, 0) })).toEqual({
      tone: 'warning',
      text: 'No guardians. No one can recover this treasury if your wallet is lost.',
    })
  })

  it('warns when recovery needs more guardians than there are', () => {
    expect(protectionLine({ recovery: settings(3, 2) })).toEqual({
      tone: 'warning',
      text: 'Recovery needs 3 guardians and only 2 are added.',
    })
  })

  it('reads a missing threshold as 1, as the contract does', () => {
    expect(protectionLine({ recovery: settings(null, 2) }).text).toBe(
      '2 guardians · Recovery needs 1 of 2'
    )
  })

  it('adds the scheduled removals for the creator, never 0', () => {
    expect(
      protectionLine({ recovery: settings(2, 3), removalsScheduled: 1 }).text
    ).toBe('3 guardians · Recovery needs 2 of 3 · 1 removal scheduled')
    expect(
      protectionLine({ recovery: settings(2, 3), removalsScheduled: 2 }).text
    ).toBe('3 guardians · Recovery needs 2 of 3 · 2 removals scheduled')
    expect(
      protectionLine({ recovery: settings(2, 3), removalsScheduled: 0 }).text
    ).toBe('3 guardians · Recovery needs 2 of 3')
  })

  it('adds a pending threshold change with its date', () => {
    expect(
      protectionLine({
        recovery: ok({
          threshold: 1,
          count: 3,
          pendingThreshold: { newThreshold: 2, effectiveLedger: 900 },
        }),
        pendingThresholdAt: 'Dec 22, 9:00 AM',
      }).text
    ).toBe(
      '3 guardians · Recovery needs 1 of 3 · Changes to 2 of 3 from Dec 22, 9:00 AM'
    )
  })

  it('tells a guardian its own status', () => {
    expect(
      protectionLine({
        recovery: settings(2, 3),
        guardianStatus: 'Active',
      }).text
    ).toBe('You are a guardian · Active · Recovery needs 2 of 3')
  })

  it('says so when the settings cannot be read', () => {
    expect(protectionLine({ recovery: failed })).toEqual({
      tone: 'warning',
      text: 'Could not read the recovery settings.',
    })
    expect(protectionLine({ recovery: ok(null) })).toEqual({
      tone: 'warning',
      text: 'Could not read the recovery settings.',
    })
    expect(protectionLine({ recovery: pending })).toEqual({
      tone: 'muted',
      text: 'Reading the recovery settings…',
    })
  })
})

function request(overrides: Partial<RecoveryRequest> = {}): RecoveryRequest {
  return {
    requestId: 'ab'.repeat(32),
    replacementOwner: NEW_WALLET,
    replacementSigners: [{ kind: 'delegated', address: NEW_WALLET }],
    replacementPolicies: [],
    unreadablePolicies: false,
    earliestLedger: 1_000,
    approvers: [],
    cancelled: false,
    finalized: false,
    ...overrides,
  }
}

function requestsRead(
  overrides: Partial<RecoveryRequestsRead> = {}
): RecoveryRequestsRead {
  return {
    requests: [],
    applied: {},
    approverEntries: {},
    nextIndex: 0,
    latestLedger: 500,
    readAt: 1_000_000,
    eventsTruncated: false,
    moreRequests: false,
    ...overrides,
  }
}

const activeEntry: GuardianEntry = { activatesAt: 10, removalAt: null }

describe('recoveryView', () => {
  const base = {
    threshold: 2,
    walletAddress: GUARDIAN,
    guardian: { kind: 'active' as const },
    recoveryAdmin: OWNER,
  }

  it('waits for the read, and says when it failed', () => {
    expect(recoveryView({ ...base, read: pending })).toEqual({
      kind: 'loading',
    })
    expect(recoveryView({ ...base, read: failed })).toEqual({
      kind: 'unreadable',
    })
  })

  it('is idle only after a complete read, and offers an active guardian Start', () => {
    expect(recoveryView({ ...base, read: ok(requestsRead()) })).toEqual({
      kind: 'idle',
      start: 'can-start',
    })
  })

  it('offers an activating guardian no Start yet', () => {
    expect(
      recoveryView({
        ...base,
        guardian: { kind: 'activating', activatesAt: 900 },
        read: ok(requestsRead()),
      })
    ).toEqual({ kind: 'idle', start: 'activating' })
  })

  it('offers the owner and everyone else no Start', () => {
    expect(
      recoveryView({
        ...base,
        walletAddress: OWNER,
        guardian: { kind: 'none' },
        read: ok(requestsRead()),
      })
    ).toEqual({ kind: 'idle', start: null })
  })

  it('leaves cancelled and applied requests out', () => {
    const read = requestsRead({
      requests: [
        {
          request: request({ requestId: '01'.repeat(32), cancelled: true }),
          openedLedger: null,
        },
        {
          request: request({ requestId: '02'.repeat(32), finalized: true }),
          openedLedger: null,
        },
      ],
      applied: { ['02'.repeat(32)]: true },
    })
    expect(recoveryView({ ...base, read: ok(read) })).toEqual({
      kind: 'idle',
      start: 'can-start',
    })
  })

  it('lists a finalized request not applied yet, for anyone to apply', () => {
    const read = requestsRead({
      requests: [{ request: request({ finalized: true }), openedLedger: null }],
      applied: { ['ab'.repeat(32)]: false },
    })
    expect(recoveryView({ ...base, read: ok(read) })).toEqual({
      kind: 'requests',
      items: [
        {
          kind: 'finalized',
          requestId: 'ab'.repeat(32),
          newWallet: NEW_WALLET,
          review: null,
        },
      ],
      // A finalized request waits to be applied: no new one meanwhile.
      start: null,
    })
  })

  it('shows an open request with its live approvals and what is missing', () => {
    const read = requestsRead({
      requests: [
        { request: request({ approvers: [GUARDIAN_2] }), openedLedger: 400 },
      ],
      approverEntries: { [GUARDIAN_2]: activeEntry },
      latestLedger: 500,
    })
    expect(recoveryView({ ...base, read: ok(read) })).toEqual({
      kind: 'requests',
      items: [
        {
          kind: 'open',
          requestId: 'ab'.repeat(32),
          newWallet: NEW_WALLET,
          openedLedger: 400,
          earliestLedger: 1_000,
          liveApprovals: 1,
          threshold: 2,
          missingApprovals: 1,
          ledgersLeft: 500,
          finalizable: false,
          approval: 'can-approve',
          canCancel: false,
          review: null,
        },
      ],
      start: 'can-start',
    })
  })

  it('tells a guardian that already approved', () => {
    const read = requestsRead({
      requests: [
        { request: request({ approvers: [GUARDIAN] }), openedLedger: null },
      ],
      approverEntries: { [GUARDIAN]: activeEntry },
    })
    const view = recoveryView({ ...base, read: ok(read) })
    expect(view.kind === 'requests' && view.items[0]).toMatchObject({
      approval: 'approved',
      liveApprovals: 1,
    })
  })

  it('tells a former guardian its approval no longer counts', () => {
    const read = requestsRead({
      requests: [
        { request: request({ approvers: [GUARDIAN] }), openedLedger: null },
      ],
      approverEntries: { [GUARDIAN]: { activatesAt: null, removalAt: null } },
    })
    const view = recoveryView({
      ...base,
      guardian: { kind: 'none' },
      read: ok(read),
    })
    expect(view.kind === 'requests' && view.items[0]).toMatchObject({
      approval: 'approved-not-counted',
      liveApprovals: 0,
    })
  })

  it('tells an activating guardian when it may approve', () => {
    const read = requestsRead({
      requests: [{ request: request(), openedLedger: null }],
    })
    const view = recoveryView({
      ...base,
      guardian: { kind: 'activating', activatesAt: 900 },
      read: ok(read),
    })
    expect(view.kind === 'requests' && view.items[0]).toMatchObject({
      approval: 'activating',
    })
  })

  it('offers no approval to a wallet that is not a guardian', () => {
    const read = requestsRead({
      requests: [{ request: request(), openedLedger: null }],
    })
    const view = recoveryView({
      ...base,
      walletAddress: OWNER,
      guardian: { kind: 'none' },
      read: ok(read),
    })
    expect(view.kind === 'requests' && view.items[0]).toMatchObject({
      approval: null,
      canCancel: true,
    })
  })

  it('can be finalized once approvals and delay are both met', () => {
    const read = requestsRead({
      requests: [
        {
          request: request({ approvers: [GUARDIAN, GUARDIAN_2] }),
          openedLedger: null,
        },
      ],
      approverEntries: { [GUARDIAN]: activeEntry, [GUARDIAN_2]: activeEntry },
      latestLedger: 1_000,
    })
    const view = recoveryView({ ...base, read: ok(read) })
    expect(view.kind === 'requests' && view.items[0]).toMatchObject({
      finalizable: true,
      missingApprovals: 0,
      ledgersLeft: 0,
    })
  })
})

describe('recoveryView: requests not opened by the app', () => {
  const base = {
    threshold: 2,
    walletAddress: GUARDIAN,
    guardian: { kind: 'active' as const },
    recoveryAdmin: GUARDIAN,
  }
  const POLICY = 'CCOUVA654JH2V6B7LNTKHJP5DF3QA553RS2IIWXSGPDFH2N3QILIVU5L'
  const rogue = request({
    replacementSigners: [
      { kind: 'delegated', address: NEW_WALLET },
      { kind: 'delegated', address: OTHER },
    ],
    replacementPolicies: [POLICY],
  })

  it('lists every signer and policy an open request would install', () => {
    const view = recoveryView({
      ...base,
      read: ok(
        requestsRead({ requests: [{ request: rogue, openedLedger: null }] })
      ),
    })
    expect(view.kind === 'requests' && view.items[0]).toMatchObject({
      kind: 'open',
      canCancel: true,
      review: {
        signers: [
          { kind: 'delegated', address: NEW_WALLET },
          { kind: 'delegated', address: OTHER },
        ],
        policies: [POLICY],
      },
    })
  })

  it('lists them on a finalized request too, before anyone applies it', () => {
    const view = recoveryView({
      ...base,
      read: ok(
        requestsRead({
          requests: [
            { request: { ...rogue, finalized: true }, openedLedger: null },
          ],
          applied: { ['ab'.repeat(32)]: false },
        })
      ),
    })
    expect(view.kind === 'requests' && view.items[0]).toMatchObject({
      kind: 'finalized',
      review: { policies: [POLICY] },
    })
  })
})

describe('recoveryView: Start while requests are listed', () => {
  const base = {
    threshold: 2,
    walletAddress: GUARDIAN,
    recoveryAdmin: OWNER,
  }

  it('keeps Start for an active guardian while a request is open', () => {
    const view = recoveryView({
      ...base,
      guardian: { kind: 'active' },
      read: ok(
        requestsRead({ requests: [{ request: request(), openedLedger: null }] })
      ),
    })
    expect(view.kind === 'requests' && view.start).toBe('can-start')
  })

  it('tells an activating guardian when it may start, beside an open request', () => {
    const view = recoveryView({
      ...base,
      guardian: { kind: 'activating', activatesAt: 900 },
      read: ok(
        requestsRead({ requests: [{ request: request(), openedLedger: null }] })
      ),
    })
    expect(view.kind === 'requests' && view.start).toBe('activating')
  })
})

describe('recoveryView: Start beside a finalized request', () => {
  const base = {
    threshold: 2,
    walletAddress: GUARDIAN,
    guardian: { kind: 'active' as const },
    recoveryAdmin: OWNER,
  }

  it('keeps Start beside a finalized request the app would not apply, which no one can cancel', () => {
    const view = recoveryView({
      ...base,
      read: ok(
        requestsRead({
          requests: [
            {
              request: request({
                finalized: true,
                replacementSigners: [{ kind: 'delegated', address: OTHER }],
              }),
              openedLedger: null,
            },
          ],
          applied: { ['ab'.repeat(32)]: false },
        })
      ),
    })
    expect(view.kind === 'requests' && view.start).toBe('can-start')
  })
})

describe('recoveryView: the viewer’s guardian read', () => {
  const read = ok(
    requestsRead({
      requests: [
        { request: request({ approvers: [GUARDIAN] }), openedLedger: null },
      ],
      approverEntries: { [GUARDIAN]: activeEntry },
    })
  )
  const base = { threshold: 2, walletAddress: GUARDIAN, recoveryAdmin: OWNER }

  it('claims nothing about an approval while the read is under way', () => {
    const view = recoveryView({ ...base, guardian: { kind: 'checking' }, read })
    expect(view.kind === 'requests' && view.items[0]).toMatchObject({
      approval: null,
    })
    expect(view.kind === 'requests' && view.start).toBeNull()
  })

  it('says the read failed, never that an approval no longer counts', () => {
    const view = recoveryView({
      ...base,
      guardian: { kind: 'unreadable' },
      read,
    })
    expect(view.kind === 'requests' && view.items[0]).toMatchObject({
      approval: 'unreadable',
    })
    expect(view.kind === 'requests' && view.start).toBe('unreadable')
  })
})

describe('viewerGuardianRole', () => {
  it('is none without a wallet', () => {
    expect(viewerGuardianRole({ walletAddress: null, read: pending })).toEqual({
      kind: 'none',
    })
  })

  it('is checking while the entry is read, and unreadable when that failed', () => {
    expect(
      viewerGuardianRole({ walletAddress: GUARDIAN, read: pending })
    ).toEqual({
      kind: 'checking',
    })
    expect(
      viewerGuardianRole({ walletAddress: GUARDIAN, read: failed })
    ).toEqual({
      kind: 'unreadable',
    })
  })

  it('reads the role from the entry once it is read', () => {
    expect(
      viewerGuardianRole({
        walletAddress: GUARDIAN,
        read: ok({ entries: { [GUARDIAN]: activeEntry }, latestLedger: 20 }),
      })
    ).toEqual({ kind: 'active' })
    expect(
      viewerGuardianRole({
        walletAddress: GUARDIAN,
        read: ok({ entries: {}, latestLedger: 20 }),
      })
    ).toEqual({ kind: 'none' })
  })
})

describe('describeOpenRecoveryError', () => {
  it('says what to do when another request took the id first', () => {
    expect(
      describeOpenRecoveryError(
        new Error('HostError: Error(Contract, #4005) in open_recovery')
      )
    ).toBe(
      'Another recovery request took this id just before yours. Nothing was opened: start the recovery again.'
    )
  })

  it('explains any other failure as usual', () => {
    expect(describeOpenRecoveryError(new Error('Error(Contract, #4013)'))).toBe(
      'The recovery would open with less than its 24-hour delay. Start it again.'
    )
  })
})

describe('timeLeftLabel', () => {
  it.each([
    [17_280 * 5, '24 h 0 min left'],
    [3_600 + 25 * 60, '1 h 25 min left'],
    [40 * 60, '40 min left'],
    [59, 'Less than a minute left'],
    [0, null],
  ])('words %i seconds', (seconds, label) => {
    expect(timeLeftLabel(seconds)).toBe(label)
  })
})

describe('freezeView', () => {
  const read = (freezeEpoch: number, appliedFreezeEpoch: number) =>
    ok({ recoveryAdmin: OWNER, freezeEpoch, appliedFreezeEpoch })

  it('finds a freeze requested and not applied', () => {
    expect(
      freezeView({
        frozen: false,
        freeze: read(2, 1),
        guardian: { kind: 'none' },
      })
    ).toEqual({ pendingApply: true, guardianFreeze: null })
  })

  it('offers an active guardian the freeze', () => {
    expect(
      freezeView({
        frozen: false,
        freeze: read(1, 1),
        guardian: { kind: 'active' },
      })
    ).toEqual({ pendingApply: false, guardianFreeze: 'can' })
  })

  it('tells an activating guardian it cannot freeze yet', () => {
    expect(
      freezeView({
        frozen: false,
        freeze: read(0, 0),
        guardian: { kind: 'activating', activatesAt: 50 },
      })
    ).toEqual({ pendingApply: false, guardianFreeze: 'activating' })
  })

  it('offers nothing on a frozen treasury', () => {
    expect(
      freezeView({
        frozen: true,
        freeze: read(2, 1),
        guardian: { kind: 'active' },
      })
    ).toEqual({ pendingApply: false, guardianFreeze: null })
  })

  it('says when the guardian status could not be read', () => {
    expect(
      freezeView({
        frozen: false,
        freeze: read(1, 1),
        guardian: { kind: 'unreadable' },
      })
    ).toEqual({ pendingApply: false, guardianFreeze: 'unreadable' })
  })

  it('shows no half-done freeze when the epochs could not be read', () => {
    expect(
      freezeView({ frozen: false, freeze: failed, guardian: { kind: 'none' } })
    ).toEqual({ pendingApply: false, guardianFreeze: null })
  })
})

function intent(
  overrides: Partial<ScheduledIntentRecord> = {}
): ScheduledIntentRecord {
  return {
    intentId: '0f'.repeat(32),
    asset: 'CCOUVA654JH2V6B7LNTKHJP5DF3QA553RS2IIWXSGPDFH2N3QILIVU5L',
    destination: OTHER,
    amount: 10_000_000n,
    startLedger: 100,
    endLedger: 10_000,
    maxExecutions: 5,
    executionCount: 1,
    policyVersion: 1,
    cancelled: false,
    unreadable: false,
    ...overrides,
  }
}

describe('revocableIntents', () => {
  it('keeps running, waiting and unreadable schedules, drops finished ones', () => {
    const live = intent({ intentId: '01'.repeat(32) })
    const waiting = intent({ intentId: '02'.repeat(32), startLedger: 900 })
    const unreadable = intent({ intentId: '03'.repeat(32), unreadable: true })
    expect(
      revocableIntents(
        [
          live,
          waiting,
          unreadable,
          intent({ intentId: '04'.repeat(32), cancelled: true }),
          intent({ intentId: '05'.repeat(32), executionCount: 5 }),
          intent({ intentId: '06'.repeat(32), endLedger: 400 }),
        ],
        500
      )
    ).toEqual([live, waiting, unreadable])
  })
})

describe('revokeStep', () => {
  it('cancels a schedule that can still run', () => {
    expect(revokeStep(intent(), 500)).toBe('cancel')
  })

  it('skips one cancelled or finished since the list was read', () => {
    expect(revokeStep(intent({ cancelled: true }), 500)).toBe('skip')
    expect(revokeStep(intent({ executionCount: 5 }), 500)).toBe('skip')
    expect(revokeStep(intent({ endLedger: 400 }), 500)).toBe('skip')
  })
})

function rule(overrides: Partial<ContextRule> = {}): ContextRule {
  return {
    id: 0,
    name: 'default',
    contextType: 'Default',
    signerCount: 1,
    signers: [],
    signerAddresses: [OWNER],
    policyCount: 0,
    ...overrides,
  }
}

describe('revokeView', () => {
  const active = { paused: false, frozen: false }
  const schedules = ok({
    intents: [intent()],
    latestLedger: 500,
    retentionLedgers: 120_960,
    truncated: false,
  })

  it('is hidden from a wallet that signs no rule', () => {
    expect(
      revokeView({
        walletAddress: GUARDIAN,
        rules: ok([rule()]),
        status: active,
        schedules,
      })
    ).toEqual({ kind: 'hidden' })
  })

  it('is hidden on a frozen treasury', () => {
    expect(
      revokeView({
        walletAddress: OWNER,
        rules: ok([rule()]),
        status: { paused: true, frozen: true },
        schedules,
      })
    ).toEqual({ kind: 'hidden' })
  })

  it('is disabled on a paused treasury, which refuses cancellations', () => {
    expect(
      revokeView({
        walletAddress: OWNER,
        rules: ok([rule()]),
        status: { paused: true, frozen: false },
        schedules,
      })
    ).toEqual({ kind: 'paused' })
  })

  it('is disabled for a signer whose rule needs every signer', () => {
    expect(
      revokeView({
        walletAddress: OWNER,
        rules: ok([rule({ signerAddresses: [OWNER, OTHER], signerCount: 2 })]),
        status: active,
        schedules,
      })
    ).toEqual({ kind: 'blocked' })
  })

  it('lists the schedules a signer that can approve alone would revoke', () => {
    expect(
      revokeView({
        walletAddress: OWNER,
        rules: ok([rule()]),
        status: active,
        schedules,
      })
    ).toEqual({
      kind: 'ready',
      intents: [intent()],
      latestLedger: 500,
      retentionLedgers: 120_960,
      partial: false,
    })
  })

  it('says when there is nothing to revoke', () => {
    expect(
      revokeView({
        walletAddress: OWNER,
        rules: ok([rule()]),
        status: active,
        schedules: ok({
          intents: [intent({ cancelled: true })],
          latestLedger: 500,
          retentionLedgers: undefined,
          truncated: false,
        }),
      })
    ).toEqual({ kind: 'none', partial: false })
  })

  it('says the list may be incomplete when the event scan stopped early', () => {
    const partial = (intents: ScheduledIntentRecord[]) =>
      revokeView({
        walletAddress: OWNER,
        rules: ok([rule()]),
        status: active,
        schedules: ok({
          intents,
          latestLedger: 500,
          retentionLedgers: undefined,
          truncated: true,
        }),
      })
    expect(partial([])).toEqual({ kind: 'none', partial: true })
    expect(partial([intent()])).toMatchObject({ kind: 'ready', partial: true })
  })

  it('never lists from a failed read', () => {
    expect(
      revokeView({
        walletAddress: OWNER,
        rules: ok([rule()]),
        status: active,
        schedules: failed,
      })
    ).toEqual({ kind: 'unreadable' })
  })
})

describe('revokeDescription', () => {
  it.each([
    [
      1,
      'Permanently blocks the scheduled payment. Immediate payments keep working.',
    ],
    [
      3,
      'Permanently blocks the 3 scheduled payments. Immediate payments keep working.',
    ],
  ])('words %i schedules', (count, text) => {
    expect(revokeDescription(count)).toBe(text)
  })
})

describe('revokeSignInNote', () => {
  const NOTE =
    'Before the first approval, your wallet asks you to sign in once, so each cancellation is recorded. Signing in sends no transaction.'

  it('says a sign-in comes first when one will be asked', () => {
    expect(
      revokeSignInNote({
        sessionActive: false,
        sessionAvailable: true,
        canSignIn: true,
      })
    ).toBe(NOTE)
  })

  it('says nothing when the wallet is already signed in', () => {
    expect(
      revokeSignInNote({
        sessionActive: true,
        sessionAvailable: true,
        canSignIn: true,
      })
    ).toBeNull()
  })

  it('says nothing when no sign-in can be asked', () => {
    expect(
      revokeSignInNote({
        sessionActive: false,
        sessionAvailable: false,
        canSignIn: true,
      })
    ).toBeNull()
    expect(
      revokeSignInNote({
        sessionActive: false,
        sessionAvailable: true,
        canSignIn: false,
      })
    ).toBeNull()
  })
})

describe('pausedSinceTag', () => {
  it('dates the pause when its event was found', () => {
    expect(
      pausedSinceTag(
        {
          sinceLedger: 400,
          latestLedger: 400,
          readAt: Date.UTC(2026, 11, 19, 14, 5),
        },
        'UTC'
      )
    ).toBe('Since Dec 19, 2:05 PM')
  })

  it('shows nothing when it was not', () => {
    expect(
      pausedSinceTag({ sinceLedger: null, latestLedger: 400, readAt: 0 })
    ).toBeNull()
  })
})

describe('validateNewWallet', () => {
  const context = {
    treasuryContracts: [SMART_ACCOUNT, RECOVERY_MANAGER],
    owner: OWNER,
  }

  it('accepts a G or C address', () => {
    expect(validateNewWallet(` ${NEW_WALLET} `, context)).toEqual({
      kind: 'ok',
      address: NEW_WALLET,
      warning: null,
    })
  })

  it('refuses anything else', () => {
    expect(validateNewWallet('GABC', context)).toEqual({
      kind: 'invalid',
      message: 'Enter a Stellar address, starting with G or C.',
    })
  })

  it('refuses the treasury and its own contracts', () => {
    for (const address of [SMART_ACCOUNT, RECOVERY_MANAGER]) {
      expect(validateNewWallet(address, context)).toEqual({
        kind: 'invalid',
        message: 'This is one of the treasury’s own contracts, not a wallet.',
      })
    }
  })

  it('warns when the new wallet is the current owner', () => {
    expect(validateNewWallet(OWNER, context)).toEqual({
      kind: 'ok',
      address: OWNER,
      warning: 'This wallet is already the owner.',
    })
  })
})

describe('recoveryEarliestLedger', () => {
  it('opens the request about 30 minutes past the 24-hour minimum', () => {
    expect(recoveryEarliestLedger(1_000)).toBe(1_000 + 17_280 + 360)
  })
})

describe('finalizeCaption', () => {
  it('says what a waiting Finalize still needs', () => {
    expect(finalizeCaption({ missingApprovals: 1, ledgersLeft: 720 })).toBe(
      '1 more approval needed · 1 h 0 min left'
    )
    expect(finalizeCaption({ missingApprovals: 2, ledgersLeft: 0 })).toBe(
      '2 more approvals needed'
    )
    expect(finalizeCaption({ missingApprovals: 0, ledgersLeft: 120 })).toBe(
      '10 min left'
    )
  })

  it('says nothing once it can be finalized', () => {
    expect(finalizeCaption({ missingApprovals: 0, ledgersLeft: 0 })).toBeNull()
  })
})

describe('revokeView before the rules are read', () => {
  const schedules = { status: 'pending' as const, data: undefined }

  it('says when the wallet’s rules could not be read', () => {
    expect(
      revokeView({
        walletAddress: OWNER,
        rules: failed,
        status: { paused: false, frozen: false },
        schedules,
      })
    ).toEqual({ kind: 'rules-unreadable' })
  })

  it('is hidden without a wallet', () => {
    expect(
      revokeView({
        walletAddress: null,
        rules: pending,
        status: null,
        schedules,
      })
    ).toEqual({ kind: 'hidden' })
  })
})

describe('revokeProgress', () => {
  const ids = ['a', 'b', 'c']

  it('starts with every schedule', () => {
    expect(revokeProgress(ids, {})).toEqual({
      next: ids,
      nextKind: 'start',
      failed: 0,
      done: false,
    })
  })

  it('continues with the schedules not tried yet before retrying failures', () => {
    expect(
      revokeProgress(ids, {
        a: { kind: 'failed', reason: 'x' },
        b: { kind: 'cancelled' },
      })
    ).toEqual({ next: ['c'], nextKind: 'continue', failed: 1, done: false })
  })

  it('offers to retry the failed ones once the rest were tried, never "done"', () => {
    expect(
      revokeProgress(ids, {
        a: { kind: 'failed', reason: 'x' },
        b: { kind: 'cancelled' },
        c: { kind: 'skipped' },
      })
    ).toEqual({ next: ['a'], nextKind: 'retry', failed: 1, done: false })
  })

  it('is done only when every schedule was cancelled or skipped', () => {
    expect(
      revokeProgress(ids, {
        a: { kind: 'cancelled' },
        b: { kind: 'cancelled' },
        c: { kind: 'skipped' },
      })
    ).toEqual({ next: [], nextKind: null, failed: 0, done: true })
  })
})

describe('runRevocations', () => {
  it('marks a failed schedule and goes on to the next', async () => {
    const statuses: Record<string, string> = {}
    const attempt = async (id: string) => {
      if (id === 'a') throw new Error('Error(Contract, #6004)')
      return id === 'b' ? ('cancelled' as const) : ('skipped' as const)
    }
    await runRevocations({
      intentIds: ['a', 'b', 'c'],
      attempt,
      describe: (error) => (error instanceof Error ? error.message : 'x'),
      onStatus: (id, status) => {
        statuses[id] =
          status.kind === 'failed' ? `failed: ${status.reason}` : status.kind
      },
      shouldStop: () => false,
    })
    expect(statuses).toEqual({
      a: 'failed: Error(Contract, #6004)',
      b: 'cancelled',
      c: 'skipped',
    })
  })

  it('stops before the next schedule once asked, leaving it untried', async () => {
    const tried: string[] = []
    let stop = false
    await runRevocations({
      intentIds: ['a', 'b'],
      attempt: async (id) => {
        tried.push(id)
        stop = true
        return 'cancelled'
      },
      describe: () => 'x',
      onStatus: () => {},
      shouldStop: () => stop,
    })
    expect(tried).toEqual(['a'])
  })
})
