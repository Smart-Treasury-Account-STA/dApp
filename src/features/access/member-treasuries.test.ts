import { describe, expect, it } from 'vitest'

import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'
import type { ContextRule } from '@/types'

import {
  checkedMemberRoles,
  confirmedMemberRoles,
  listedTreasuries,
  memberCandidates,
} from './member-treasuries'

const WALLET = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const OTHER = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'

function rule(signerAddresses: string[]): ContextRule {
  return {
    id: 0,
    name: 'default',
    contextType: 'Default',
    signerCount: signerAddresses.length,
    signers: [],
    signerAddresses,
    policyCount: 0,
  }
}

const fulfilled = <T>(value: T) => ({ status: 'fulfilled' as const, value })
const rejected = { status: 'rejected' as const, reason: new Error('RPC') }

describe('confirmedMemberRoles', () => {
  it('confirms a signer from the treasury’s rules', () => {
    expect(
      confirmedMemberRoles({
        walletAddress: WALLET,
        guardianEntry: fulfilled(undefined),
        rules: fulfilled([rule([OTHER, WALLET])]),
      })
    ).toEqual(['Signer'])
  })

  it('confirms a guardian from its ledger entry, activating included', () => {
    expect(
      confirmedMemberRoles({
        walletAddress: WALLET,
        guardianEntry: fulfilled({ activatesAt: 900, removalAt: null }),
        rules: fulfilled([rule([OTHER])]),
      })
    ).toEqual(['Guardian'])
  })

  it('lists both roles in the shell’s order', () => {
    expect(
      confirmedMemberRoles({
        walletAddress: WALLET,
        guardianEntry: fulfilled({ activatesAt: 10, removalAt: null }),
        rules: fulfilled([rule([WALLET])]),
      })
    ).toEqual(['Signer', 'Guardian'])
  })

  it('confirms nothing for a contact the chain does not know', () => {
    expect(
      confirmedMemberRoles({
        walletAddress: WALLET,
        guardianEntry: fulfilled({ activatesAt: null, removalAt: null }),
        rules: fulfilled([rule([OTHER])]),
      })
    ).toEqual([])
  })

  it('keeps what one read confirmed when the other failed', () => {
    expect(
      confirmedMemberRoles({
        walletAddress: WALLET,
        guardianEntry: fulfilled({ activatesAt: 10, removalAt: null }),
        rules: rejected,
      })
    ).toEqual(['Guardian'])
    expect(
      confirmedMemberRoles({
        walletAddress: WALLET,
        guardianEntry: rejected,
        rules: rejected,
      })
    ).toEqual([])
  })
})

function record(smartAccountId: string): TreasuryRecord {
  return {
    smartAccountId,
    policyEngineId: 'P',
    intentRegistryId: 'I',
    recoveryManagerId: 'R',
    transferAdapterId: 'T',
    splitAdapterId: 'S',
    ownerAddress: OTHER,
    executorAddress: OTHER,
    deployTxHash: 'a'.repeat(64),
    createdAt: '2026-12-01T00:00:00.000Z',
  }
}

describe('memberCandidates', () => {
  it('drops the treasuries already listed as owned', () => {
    expect(
      memberCandidates([record('CA'), record('CB')], [record('CB')]).map(
        (candidate) => candidate.smartAccountId
      )
    ).toEqual(['CA'])
  })
})

describe('checkedMemberRoles', () => {
  it('fails when a read failed and nothing was confirmed, so the treasury is not taken for a stranger’s', () => {
    expect(() =>
      checkedMemberRoles({
        walletAddress: WALLET,
        guardianEntry: fulfilled(undefined),
        rules: rejected,
      })
    ).toThrow('Could not check this treasury on chain.')
  })

  it('answers no role when both reads succeeded and confirm none', () => {
    expect(
      checkedMemberRoles({
        walletAddress: WALLET,
        guardianEntry: fulfilled(undefined),
        rules: fulfilled([rule([OTHER])]),
      })
    ).toEqual([])
  })

  it('answers the confirmed role even when the other read failed', () => {
    expect(
      checkedMemberRoles({
        walletAddress: WALLET,
        guardianEntry: rejected,
        rules: fulfilled([rule([WALLET])]),
      })
    ).toEqual(['Signer'])
  })
})

describe('listedTreasuries', () => {
  const treasury = (smartAccountId: string) =>
    ({ smartAccountId, ownerAddress: OTHER }) as TreasuryRecord

  it('lists the owned treasuries first, as Owner, then the member ones', () => {
    const owned = [treasury('C1'), treasury('C2')]
    const members = [{ record: treasury('C3'), roles: ['Guardian' as const] }]
    expect(
      listedTreasuries(owned, members).map(({ owned: mine, record, roles }) => [
        record.smartAccountId,
        roles,
        mine,
      ])
    ).toEqual([
      ['C1', ['Owner'], true],
      ['C2', ['Owner'], true],
      ['C3', ['Guardian'], false],
    ])
  })

  it('lists nothing without a treasury', () => {
    expect(listedTreasuries([], [])).toEqual([])
  })
})
