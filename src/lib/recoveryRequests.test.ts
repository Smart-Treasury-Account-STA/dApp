import { Address, xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { describe, expect, it, vi } from 'vitest'

import {
  type RecoveryRequest,
  appliedRecoveryLedgerKey,
  collectOpenedRequests,
  collectRequestIds,
  decodeRecoveryRequest,
  isAppShapedRecovery,
  mergeRecoveryRequests,
  pausedSinceLedger,
  probeDerivedRequests,
  readInstanceAddress,
  readInstanceEpoch,
  recoveryRequestId,
  recoveryRequestLedgerKey,
  recoveryRequestStatus,
} from './recoveryRequests'

const SMART_ACCOUNT = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const RECOVERY_MANAGER =
  'CCHC4YKVYS3CAZUOUYWYTEMQ6TZDW75WB2BGENUC2CDWDX5RH7NMKZWU'
const NEW_WALLET = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const G1 = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const G2 = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const G3 = 'GAHNF7XSYXDT7XUGPCQVT3LIA2EHHHS3U3QVMWIQJXOEFXB4RRVXSAWN'
const POLICY = 'CCOUVA654JH2V6B7LNTKHJP5DF3QA553RS2IIWXSGPDFH2N3QILIVU5L'

describe('recoveryRequestId', () => {
  // sha256("sta-recovery" || 32-byte contract id || u32 big-endian n),
  // computed with node:crypto, independently of the implementation.
  it.each([
    [0, '92a54c07f79fba2385d6cff132d0a333c86b9bf543c34ded36bc570265d5d8e3'],
    [1, 'd89edf5cb41d93283687a5485ea8d493fbfba8647d8fcae5087cb0eaad9649bc'],
    [256, 'b5834813ca61e17dd59a5be1c6a339ae214dc10376ad7f658bb02100c8e3bda5'],
  ])('derives request %i from the smart account', (index, expected) => {
    expect(recoveryRequestId(SMART_ACCOUNT, index)).toBe(expected)
  })

  it('refuses an address that is not a contract', () => {
    expect(() => recoveryRequestId(G1, 0)).toThrow(
      'A recovery request id is derived from a smart account contract id.'
    )
  })

  it.each([-1, 1.5, 2 ** 32])('refuses index %s', (index) => {
    expect(() => recoveryRequestId(SMART_ACCOUNT, index)).toThrow(
      'A recovery request index must be a whole number from 0 to 4294967295.'
    )
  })
})

describe('ledger keys', () => {
  const id = recoveryRequestId(SMART_ACCOUNT, 0)

  function contractData(key: xdr.LedgerKey) {
    const data = key.contractData()
    return {
      contract: Address.fromScAddress(data.contract()).toString(),
      durability: data.durability(),
      variant: data.key().vec()?.[0].sym().toString(),
      id: data.key().vec()?.[1].bytes().toString('hex'),
    }
  }

  it('reads Request(id) from the recovery manager’s persistent storage', () => {
    expect(
      contractData(recoveryRequestLedgerKey(RECOVERY_MANAGER, id))
    ).toEqual({
      contract: RECOVERY_MANAGER,
      durability: xdr.ContractDataDurability.persistent(),
      variant: 'Request',
      id,
    })
  })

  it('reads AppliedRecovery(id) from the smart account’s persistent storage', () => {
    expect(contractData(appliedRecoveryLedgerKey(SMART_ACCOUNT, id))).toEqual({
      contract: SMART_ACCOUNT,
      durability: xdr.ContractDataDurability.persistent(),
      variant: 'AppliedRecovery',
      id,
    })
  })
})

function field(name: string, val: xdr.ScVal) {
  return new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val })
}

function delegated(address: string): xdr.ScVal {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('Delegated'),
    new Address(address).toScVal(),
  ])
}

function requestScVal({
  id = 'ab'.repeat(32),
  approvers = [] as string[],
  cancelled = false,
  finalized = false,
  earliestLedger = 500,
  signers = [delegated(NEW_WALLET)],
  policies = [] as xdr.ScMapEntry[],
} = {}): xdr.ScVal {
  // A #[contracttype] struct: a map with its field names sorted.
  return xdr.ScVal.scvMap([
    field(
      'approvers',
      xdr.ScVal.scvVec(approvers.map((a) => new Address(a).toScVal()))
    ),
    field('cancelled', xdr.ScVal.scvBool(cancelled)),
    field('earliest_ledger', xdr.ScVal.scvU32(earliestLedger)),
    field('finalized', xdr.ScVal.scvBool(finalized)),
    field('replacement_owner', new Address(NEW_WALLET).toScVal()),
    field('replacement_policies', xdr.ScVal.scvMap(policies)),
    field('replacement_signers', xdr.ScVal.scvVec(signers)),
    field('request_id', xdr.ScVal.scvBytes(Buffer.from(id, 'hex'))),
  ])
}

describe('decodeRecoveryRequest', () => {
  it('reads every field the page shows', () => {
    expect(
      decodeRecoveryRequest(
        requestScVal({ approvers: [G1, G2], earliestLedger: 1_234 })
      )
    ).toEqual({
      requestId: 'ab'.repeat(32),
      replacementOwner: NEW_WALLET,
      replacementSigners: [{ kind: 'delegated', address: NEW_WALLET }],
      replacementPolicies: [],
      unreadablePolicies: false,
      earliestLedger: 1_234,
      approvers: [G1, G2],
      cancelled: false,
      finalized: false,
    })
  })

  it('reads every replacement signer and policy apply_recovery installs', () => {
    const request = decodeRecoveryRequest(
      requestScVal({
        signers: [
          delegated(NEW_WALLET),
          delegated(G1),
          xdr.ScVal.scvVec([
            xdr.ScVal.scvSymbol('External'),
            new Address(POLICY).toScVal(),
            xdr.ScVal.scvBytes(Buffer.from('0a0b', 'hex')),
          ]),
        ],
        policies: [
          new xdr.ScMapEntry({
            key: new Address(POLICY).toScVal(),
            val: xdr.ScVal.scvVoid(),
          }),
        ],
      })
    )
    expect(request.replacementSigners).toEqual([
      { kind: 'delegated', address: NEW_WALLET },
      { kind: 'delegated', address: G1 },
      { kind: 'external', verifier: POLICY, keyHex: '0a0b' },
    ])
    expect(request.replacementPolicies).toEqual([POLICY])
  })

  it('keeps a signer of an unknown shape as unreadable, never drops it', () => {
    const request = decodeRecoveryRequest(
      requestScVal({ signers: [xdr.ScVal.scvSymbol('Mystery')] })
    )
    expect(request.replacementSigners).toEqual([{ kind: 'unreadable' }])
  })

  it('keeps policies it cannot read as unreadable, never failing the whole read', () => {
    const request = decodeRecoveryRequest(
      requestScVal({
        policies: [
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvU32(7),
            val: xdr.ScVal.scvVoid(),
          }),
        ],
      })
    )
    expect(request.replacementPolicies).toEqual([])
    expect(request.unreadablePolicies).toBe(true)
    expect(isAppShapedRecovery(request)).toBe(false)
  })

  it('throws when the replacement signers are not a list', () => {
    const value = requestScVal()
    const broken = xdr.ScVal.scvMap(
      (value.map() ?? []).map((entry) =>
        entry.key().sym().toString() === 'replacement_signers'
          ? field('replacement_signers', xdr.ScVal.scvU32(1))
          : entry
      )
    )
    expect(() => decodeRecoveryRequest(broken)).toThrow(
      'A recovery request could not be read.'
    )
  })

  it('throws on a value that is not a recovery request, never guesses', () => {
    expect(() => decodeRecoveryRequest(xdr.ScVal.scvU32(3))).toThrow(
      'A recovery request could not be read.'
    )
  })

  it('throws when a field has the wrong type', () => {
    const value = requestScVal()
    const broken = xdr.ScVal.scvMap(
      (value.map() ?? []).map((entry) =>
        entry.key().sym().toString() === 'cancelled'
          ? field('cancelled', xdr.ScVal.scvU32(1))
          : entry
      )
    )
    expect(() => decodeRecoveryRequest(broken)).toThrow(
      'A recovery request could not be read.'
    )
  })
})

describe('instance storage reads', () => {
  const unit = (name: string) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)])
  const item = (name: string, val: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: unit(name), val })

  it('reads the recovery admin', () => {
    expect(
      readInstanceAddress(
        [
          item('GuardianCount', xdr.ScVal.scvU32(2)),
          item('Admin', new Address(G1).toScVal()),
        ],
        'Admin'
      )
    ).toBe(G1)
  })

  it('has no admin when none is stored', () => {
    expect(readInstanceAddress([], 'Admin')).toBeNull()
  })

  it('reads a freeze epoch, zero when none was ever raised', () => {
    expect(
      readInstanceEpoch(
        [item('GuardianFreezeEpoch', xdr.ScVal.scvU32(3))],
        'GuardianFreezeEpoch'
      )
    ).toBe(3)
    expect(readInstanceEpoch([], 'LastAppliedGuardianFreezeEpoch')).toBe(0)
  })

  it('throws on an epoch that is not a number', () => {
    expect(() =>
      readInstanceEpoch(
        [item('GuardianFreezeEpoch', xdr.ScVal.scvBool(true))],
        'GuardianFreezeEpoch'
      )
    ).toThrow('GuardianFreezeEpoch could not be read.')
  })
})

describe('collectOpenedRequests', () => {
  const id = (byte: string) => Buffer.from(byte.repeat(32), 'hex')

  it('keeps each RecoveryOpened event, with the ledger it landed in', () => {
    expect(
      collectOpenedRequests([
        { topics: ['guard', G1], ledger: 10 },
        { topics: ['open', id('01')], ledger: 20 },
        { topics: ['appr', id('01'), G1], ledger: 21 },
        { topics: ['open', id('02')], ledger: 30 },
      ])
    ).toEqual([
      { requestId: '01'.repeat(32), ledger: 20 },
      { requestId: '02'.repeat(32), ledger: 30 },
    ])
  })

  it('drops a topic that is not a 32-byte id, and repeats', () => {
    expect(
      collectOpenedRequests([
        { topics: ['open', Buffer.from('0102', 'hex')], ledger: 5 },
        { topics: ['open', 'not bytes'], ledger: 6 },
        { topics: ['open', id('03')], ledger: 7 },
        { topics: ['open', id('03')], ledger: 8 },
      ])
    ).toEqual([{ requestId: '03'.repeat(32), ledger: 7 }])
  })
})

describe('pausedSinceLedger', () => {
  it('is the ledger of the last pause, while paused', () => {
    expect(
      pausedSinceLedger(
        [
          { topics: ['paused'], ledger: 10 },
          { topics: ['unpaused'], ledger: 12 },
          { topics: ['paused'], ledger: 15 },
        ],
        true
      )
    ).toBe(15)
  })

  it('is unknown when the pause is older than the events kept', () => {
    expect(
      pausedSinceLedger([{ topics: ['xfer'], ledger: 3 }], true)
    ).toBeNull()
  })

  it('is unknown when the last event found is a resume', () => {
    expect(
      pausedSinceLedger(
        [
          { topics: ['paused'], ledger: 10 },
          { topics: ['unpaused'], ledger: 12 },
        ],
        true
      )
    ).toBeNull()
  })

  it('gives no date when the event scan stopped early, never a guessed one', () => {
    expect(
      pausedSinceLedger([{ topics: ['paused'], ledger: 10 }], true, true)
    ).toBeNull()
  })

  it('is null on a treasury that is not paused', () => {
    expect(
      pausedSinceLedger([{ topics: ['paused'], ledger: 10 }], false)
    ).toBeNull()
  })
})

describe('probeDerivedRequests', () => {
  const ids = [0, 1, 2, 3, 4, 5].map((n) => recoveryRequestId(SMART_ACCOUNT, n))

  function readFrom(existing: Map<string, string>) {
    return vi.fn(async (batch: string[]) => {
      return new Map(
        batch.flatMap((id) => {
          const value = existing.get(id)
          return value ? [[id, value] as const] : []
        })
      )
    })
  }

  it('reads past a gap and stops after enough misses in a row', async () => {
    const read = readFrom(
      new Map([
        [ids[0], 'r0'],
        [ids[1], 'r1'],
        // ids[2] missing (archived, or never used): ids[3] is still found.
        [ids[3], 'r3'],
      ])
    )

    await expect(
      probeDerivedRequests({
        smartAccountId: SMART_ACCOUNT,
        read,
        batchSize: 2,
        maxMisses: 2,
      })
    ).resolves.toEqual({ found: ['r0', 'r1', 'r3'], nextIndex: 4, more: false })
    expect(read.mock.calls).toEqual([
      [[ids[0], ids[1]]],
      [[ids[2], ids[3]]],
      [[ids[4], ids[5]]],
    ])
  })

  it('starts at index 0 when no request exists', async () => {
    await expect(
      probeDerivedRequests({
        smartAccountId: SMART_ACCOUNT,
        read: async () => new Map(),
      })
    ).resolves.toEqual({ found: [], nextIndex: 0, more: false })
  })

  it('stops at its cap with what it found and says more may exist, without failing', async () => {
    const read = vi.fn(
      async (batch: string[]) => new Map(batch.map((id) => [id, id]))
    )
    await expect(
      probeDerivedRequests({
        smartAccountId: SMART_ACCOUNT,
        read,
        batchSize: 2,
        maxIndex: 4,
      })
    ).resolves.toEqual({ found: ids.slice(0, 4), nextIndex: 4, more: true })
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('lets a read failure through, never reads it as "no request"', async () => {
    await expect(
      probeDerivedRequests({
        smartAccountId: SMART_ACCOUNT,
        read: async () => {
          throw new Error('RPC down')
        },
      })
    ).rejects.toThrow('RPC down')
  })
})

describe('mergeRecoveryRequests', () => {
  const request = (id: string): RecoveryRequest => ({
    requestId: id,
    replacementOwner: NEW_WALLET,
    replacementSigners: [{ kind: 'delegated', address: NEW_WALLET }],
    replacementPolicies: [],
    unreadablePolicies: false,
    earliestLedger: 1,
    approvers: [],
    cancelled: false,
    finalized: false,
  })

  it('lists each request once, with the ledger it was opened at when an event says so', () => {
    expect(
      mergeRecoveryRequests(
        [request('aa'), request('bb'), request('aa')],
        [
          { requestId: 'bb', ledger: 40 },
          { requestId: 'cc', ledger: 50 },
        ]
      )
    ).toEqual([
      { request: request('aa'), openedLedger: null },
      { request: request('bb'), openedLedger: 40 },
    ])
  })
})

describe('recoveryRequestStatus', () => {
  const base: RecoveryRequest = {
    requestId: 'ab'.repeat(32),
    replacementOwner: NEW_WALLET,
    replacementSigners: [{ kind: 'delegated', address: NEW_WALLET }],
    replacementPolicies: [],
    unreadablePolicies: false,
    earliestLedger: 1_000,
    approvers: [G1, G2, G3],
    cancelled: false,
    finalized: false,
  }
  const entries = {
    [G1]: { activatesAt: 100, removalAt: null },
    // Removal scheduled but not applied: still an active guardian.
    [G2]: { activatesAt: 100, removalAt: 900 },
    // Removed: its key is gone, its approval no longer counts.
    [G3]: { activatesAt: null, removalAt: null },
  }

  it('says a cancelled request is cancelled', () => {
    expect(
      recoveryRequestStatus({
        request: { ...base, cancelled: true },
        applied: false,
        threshold: 2,
        approverEntries: entries,
        latestLedger: 2_000,
      })
    ).toEqual({ kind: 'cancelled' })
  })

  it('says a finalized request is waiting to be applied', () => {
    expect(
      recoveryRequestStatus({
        request: { ...base, finalized: true },
        applied: false,
        threshold: 2,
        approverEntries: entries,
        latestLedger: 2_000,
      })
    ).toEqual({ kind: 'finalized' })
  })

  it('says an applied request is done', () => {
    expect(
      recoveryRequestStatus({
        request: { ...base, finalized: true },
        applied: true,
        threshold: 2,
        approverEntries: entries,
        latestLedger: 2_000,
      })
    ).toEqual({ kind: 'applied' })
  })

  it('counts only approvals from guardians active now', () => {
    expect(
      recoveryRequestStatus({
        request: base,
        applied: false,
        threshold: 3,
        approverEntries: entries,
        latestLedger: 2_000,
      })
    ).toEqual({
      kind: 'open',
      liveApprovals: 2,
      threshold: 3,
      missingApprovals: 1,
      timelockPassed: true,
      finalizable: false,
    })
  })

  it('does not count a guardian before the ledger it activates at', () => {
    const status = recoveryRequestStatus({
      request: { ...base, approvers: [G1] },
      applied: false,
      threshold: 1,
      approverEntries: { [G1]: { activatesAt: 2_001, removalAt: null } },
      latestLedger: 2_000,
    })
    expect(status).toMatchObject({ liveApprovals: 0, finalizable: false })
  })

  it('counts a guardian from the ledger it activates at', () => {
    const status = recoveryRequestStatus({
      request: { ...base, approvers: [G1] },
      applied: false,
      threshold: 1,
      approverEntries: { [G1]: { activatesAt: 2_000, removalAt: null } },
      latestLedger: 2_000,
    })
    expect(status).toMatchObject({ liveApprovals: 1, finalizable: true })
  })

  it('cannot be finalized one ledger before its earliest ledger', () => {
    const status = recoveryRequestStatus({
      request: base,
      applied: false,
      threshold: 2,
      approverEntries: entries,
      latestLedger: 999,
    })
    expect(status).toMatchObject({ timelockPassed: false, finalizable: false })
  })

  it('can be finalized at its earliest ledger', () => {
    const status = recoveryRequestStatus({
      request: base,
      applied: false,
      threshold: 2,
      approverEntries: entries,
      latestLedger: 1_000,
    })
    expect(status).toMatchObject({ timelockPassed: true, finalizable: true })
  })

  it('needs 1 approval when no threshold is stored, as the contract does', () => {
    const status = recoveryRequestStatus({
      request: { ...base, approvers: [G1] },
      applied: false,
      threshold: null,
      approverEntries: entries,
      latestLedger: 2_000,
    })
    expect(status).toMatchObject({ threshold: 1, finalizable: true })
  })

  it('does not count an approver whose entry was not read', () => {
    const status = recoveryRequestStatus({
      request: { ...base, approvers: [G1] },
      applied: false,
      threshold: 1,
      approverEntries: {},
      latestLedger: 2_000,
    })
    expect(status).toMatchObject({ liveApprovals: 0, missingApprovals: 1 })
  })
})

describe('isAppShapedRecovery', () => {
  // Exactly what openRecoveryOperation sends: the new owner as the one
  // Delegated signer, and no policy.
  const shaped: RecoveryRequest = {
    requestId: 'ab'.repeat(32),
    replacementOwner: NEW_WALLET,
    replacementSigners: [{ kind: 'delegated', address: NEW_WALLET }],
    replacementPolicies: [],
    unreadablePolicies: false,
    earliestLedger: 1,
    approvers: [],
    cancelled: false,
    finalized: false,
  }

  it('accepts the new owner as its only signer, with no policy', () => {
    expect(isAppShapedRecovery(shaped)).toBe(true)
  })

  it('refuses a request that adds another signer', () => {
    expect(
      isAppShapedRecovery({
        ...shaped,
        replacementSigners: [
          { kind: 'delegated', address: NEW_WALLET },
          { kind: 'delegated', address: G1 },
        ],
      })
    ).toBe(false)
  })

  it('refuses a request whose only signer is someone else', () => {
    expect(
      isAppShapedRecovery({
        ...shaped,
        replacementSigners: [{ kind: 'delegated', address: G1 }],
      })
    ).toBe(false)
  })

  it('refuses a request whose owner is not its signer', () => {
    expect(isAppShapedRecovery({ ...shaped, replacementOwner: G1 })).toBe(false)
  })

  it('refuses a request that installs a policy', () => {
    expect(
      isAppShapedRecovery({ ...shaped, replacementPolicies: [POLICY] })
    ).toBe(false)
  })

  it('refuses a signer in another form, or one that could not be read', () => {
    expect(
      isAppShapedRecovery({
        ...shaped,
        replacementSigners: [
          { kind: 'external', verifier: POLICY, keyHex: '00' },
        ],
      })
    ).toBe(false)
    expect(
      isAppShapedRecovery({
        ...shaped,
        replacementSigners: [{ kind: 'unreadable' }],
      })
    ).toBe(false)
  })
})

describe('collectRequestIds', () => {
  const id = (byte: string) => Buffer.from(byte.repeat(32), 'hex')

  it('finds a request from its approval, finalize or cancel event too, each once', () => {
    expect(
      collectRequestIds([
        { topics: ['guard', G1], ledger: 1 },
        { topics: ['appr', id('01'), G1], ledger: 2 },
        { topics: ['final', id('02')], ledger: 3 },
        { topics: ['cancel', id('03')], ledger: 4 },
        { topics: ['open', id('04')], ledger: 5 },
        { topics: ['appr', id('01'), G2], ledger: 6 },
        { topics: ['threshc'], ledger: 7 },
      ])
    ).toEqual(['01', '02', '03', '04'].map((byte) => byte.repeat(32)))
  })
})
