import { describe, expect, it } from 'vitest'

import {
  addGuardianPlan,
  applyThresholdBlock,
  beneficiaryRows,
  canForgetBeneficiary,
  canForgetGuardian,
  canForgetSigner,
  canNameGuardian,
  canNameSigner,
  finishRemovalBlock,
  formatWhen,
  guardianPlanApprovals,
  guardianPlanOperations,
  guardianRows,
  guardianStatusLabel,
  hasLiveScheduleTo,
  plannedSigners,
  recoveryLine,
  removeGuardianPlan,
  signerRows,
  thresholdChangeStatus,
  thresholdSuggestion,
  thresholdText,
  unlistedGuardians,
  unlistedLine,
  unnamedGuardians,
  validateMemberDraft,
} from '@/features/members/members-state'
import type { ScheduledIntentRecord } from '@/lib/scheduledIntents'
import type { TreasuryContact } from '@/lib/treasuryRegistry/types'
import {
  addGuardianOperation,
  proposeRemoveGuardianOperation,
} from '@/lib/treasuryWrites'
import type { ContextRule } from '@/types'

const G1 = 'GDU3LDGZOCJIB6MIKQWK5AICFFEWVC2FJ2BDEVXG37XXSKWIZ7OXVCAS'
const G2 = 'GDXVIRLSBDKT7EZM2RM3FH26W3TPF77IJ7GZBA5IOA6ZJBTW26NNO3AV'
const G3 = 'GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37'
const OWNER = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'

// 2026-12-18T12:00:00Z, at ledger 1,000,000.
const READ = { latestLedger: 1_000_000, readAt: Date.UTC(2026, 11, 18, 12) }

const contact = (
  address: string,
  name: string,
  role: TreasuryContact['role'] = 'guardian'
): TreasuryContact => ({ address, name, role })

describe('guardianRows', () => {
  it('reads a contact with no ledger entry as planned', () => {
    expect(
      guardianRows(
        [contact(G1, 'Alice')],
        { [G1]: { activatesAt: null, removalAt: null } },
        READ
      )
    ).toEqual([{ address: G1, name: 'Alice', status: { kind: 'planned' } }])
  })

  it('is activating until the activation ledger, with its estimated time', () => {
    const [row] = guardianRows(
      [contact(G1, 'Alice')],
      { [G1]: { activatesAt: 1_000_720, removalAt: null } },
      READ
    )
    // 720 ledgers at 5 s is one hour.
    expect(row.status).toEqual({
      kind: 'activating',
      at: new Date(Date.UTC(2026, 11, 18, 13)),
    })
  })

  it('is active from the activation ledger itself', () => {
    const at = (activatesAt: number) =>
      guardianRows(
        [contact(G1, 'Alice')],
        { [G1]: { activatesAt, removalAt: null } },
        READ
      )[0].status.kind
    expect(at(1_000_001)).toBe('activating')
    expect(at(1_000_000)).toBe('active')
    expect(at(999_999)).toBe('active')
  })

  it('shows a scheduled removal over active, due from its ledger', () => {
    const status = (removalAt: number) =>
      guardianRows(
        [contact(G1, 'Alice')],
        { [G1]: { activatesAt: 500, removalAt } },
        READ
      )[0].status
    expect(status(1_000_720)).toEqual({
      kind: 'removing',
      at: new Date(Date.UTC(2026, 11, 18, 13)),
      due: false,
    })
    expect(status(1_000_000)).toMatchObject({ kind: 'removing', due: true })
    expect(status(999_999)).toMatchObject({ kind: 'removing', due: true })
  })

  it('lists guardian contacts only, in their order', () => {
    expect(
      guardianRows(
        [
          contact(G2, 'Bob'),
          contact(G3, 'Acme', 'beneficiary'),
          contact(G1, 'Alice'),
        ],
        {
          [G1]: { activatesAt: 1, removalAt: null },
          [G2]: { activatesAt: 1, removalAt: null },
        },
        READ
      ).map((row) => row.name)
    ).toEqual(['Bob', 'Alice'])
  })

  it('is unknown, never planned, for an address the read did not cover', () => {
    expect(guardianRows([contact(G1, 'Alice')], {}, READ)[0].status).toEqual({
      kind: 'unknown',
    })
  })
})

describe('guardianRows, with guardians found in the events', () => {
  const ON_CHAIN = { activatesAt: 1, removalAt: null }

  it('gives an unnamed row, after the named ones, to an address with a Guardian entry', () => {
    expect(
      guardianRows(
        [contact(G1, 'Alice')],
        { [G1]: ON_CHAIN, [G2]: ON_CHAIN },
        READ,
        [G2]
      )
    ).toEqual([
      { address: G1, name: 'Alice', status: { kind: 'active' } },
      { address: G2, name: null, status: { kind: 'active' } },
    ])
  })

  it('gives an unnamed row its status from the ledger, a scheduled removal included', () => {
    const [row] = guardianRows(
      [],
      { [G1]: { activatesAt: 500, removalAt: 1_000_000 } },
      READ,
      [G1]
    )
    expect(row).toMatchObject({
      name: null,
      status: { kind: 'removing', due: true },
    })
  })

  it('gives no row to an address that is no longer a guardian', () => {
    expect(
      guardianRows([], { [G1]: { activatesAt: null, removalAt: null } }, READ, [
        G1,
      ])
    ).toEqual([])
  })

  it('gives no row to an address the read did not cover', () => {
    expect(guardianRows([], {}, READ, [G1])).toEqual([])
  })

  it('gives one row, named, to an address that has a contact', () => {
    expect(
      guardianRows([contact(G1, 'Alice')], { [G1]: ON_CHAIN }, READ, [G1])
    ).toEqual([{ address: G1, name: 'Alice', status: { kind: 'active' } }])
  })

  it('still names an address whose only contact is not a guardian contact as unnamed', () => {
    // A beneficiary name is not a guardian name: the store keys them apart.
    expect(
      guardianRows(
        [contact(G1, 'Acme', 'beneficiary')],
        { [G1]: ON_CHAIN },
        READ,
        [G1]
      )
    ).toEqual([{ address: G1, name: null, status: { kind: 'active' } }])
  })

  it('lists an address found twice once', () => {
    expect(guardianRows([], { [G1]: ON_CHAIN }, READ, [G1, G1])).toHaveLength(1)
  })

  it('is unchanged with no address found', () => {
    expect(
      guardianRows([contact(G1, 'Alice')], { [G1]: ON_CHAIN }, READ)
    ).toEqual(
      guardianRows([contact(G1, 'Alice')], { [G1]: ON_CHAIN }, READ, [])
    )
  })
})

describe('guardians with no row', () => {
  const row = (
    name: string | null,
    kind: 'active' | 'activating' | 'removing' | 'planned' | 'unknown'
  ) => ({
    address: G1,
    name,
    status:
      kind === 'activating'
        ? { kind, at: null }
        : kind === 'removing'
          ? { kind, at: null, due: false }
          : { kind },
  })

  it('counts none unlisted when the events found the unnamed guardian', () => {
    expect(
      unlistedGuardians({
        count: 3,
        rows: [
          row('Alice', 'active'),
          row('Bob', 'active'),
          row(null, 'active'),
        ],
      })
    ).toBe(0)
  })

  it('counts one unlisted when the events found nothing', () => {
    expect(
      unlistedGuardians({
        count: 3,
        rows: [row('Alice', 'active'), row('Bob', 'active')],
      })
    ).toBe(1)
  })

  it('counts a guardian that is activating or leaving as listed', () => {
    expect(
      unlistedGuardians({
        count: 2,
        rows: [row('Alice', 'activating'), row(null, 'removing')],
      })
    ).toBe(0)
  })

  it('does not subtract a planned name, which is not on chain', () => {
    expect(
      unlistedGuardians({
        count: 2,
        rows: [row('Alice', 'active'), row('Bob', 'planned')],
      })
    ).toBe(1)
  })

  it('does not subtract a row the read did not cover', () => {
    expect(
      unlistedGuardians({ count: 1, rows: [row('Alice', 'unknown')] })
    ).toBe(1)
  })

  it('is never below 0', () => {
    expect(
      unlistedGuardians({
        count: 1,
        rows: [row('Alice', 'active'), row('Bob', 'active')],
      })
    ).toBe(0)
  })

  it('counts the guardians on chain that have no name, found or not', () => {
    expect(
      unnamedGuardians({
        count: 3,
        rows: [
          row('Alice', 'active'),
          row('Bob', 'planned'),
          row(null, 'active'),
        ],
      })
    ).toBe(2)
  })

  it('counts no unnamed guardian when every guardian on chain is named', () => {
    expect(
      unnamedGuardians({
        count: 2,
        rows: [row('Alice', 'active'), row('Bob', 'removing')],
      })
    ).toBe(0)
    expect(
      unnamedGuardians({
        count: 1,
        rows: [row('Alice', 'active'), row('Bob', 'active')],
      })
    ).toBe(0)
  })
})

describe('guardianStatusLabel', () => {
  it('words each status', () => {
    const at = new Date(Date.UTC(2026, 11, 19, 14, 5))
    expect(guardianStatusLabel({ kind: 'active' })).toBe('Active')
    expect(guardianStatusLabel({ kind: 'planned' })).toBe('Not added yet')
    expect(guardianStatusLabel({ kind: 'unknown' })).toBe('Could not check')
    expect(guardianStatusLabel({ kind: 'activating', at }, 'UTC')).toBe(
      'Active from Dec 19, 2:05 PM'
    )
    expect(
      guardianStatusLabel({ kind: 'removing', at, due: false }, 'UTC')
    ).toBe('Removal scheduled · Dec 19, 2:05 PM')
    expect(
      guardianStatusLabel({ kind: 'removing', at, due: true }, 'UTC')
    ).toBe('Removal ready')
  })

  it('never invents a date it could not estimate', () => {
    expect(guardianStatusLabel({ kind: 'activating', at: null })).toBe(
      'Active in about 24 hours'
    )
    expect(
      guardianStatusLabel({ kind: 'removing', at: null, due: false })
    ).toBe('Removal scheduled')
  })
})

describe('formatWhen', () => {
  it('prints month, day and time in the zone given', () => {
    expect(formatWhen(new Date(Date.UTC(2026, 11, 5, 0, 0)), 'UTC')).toBe(
      'Dec 5, 12:00 AM'
    )
    expect(
      formatWhen(new Date(Date.UTC(2026, 11, 5, 0, 0)), 'America/New_York')
    ).toBe('Dec 4, 7:00 PM')
  })

  it('is null for no date', () => {
    expect(formatWhen(null)).toBeNull()
  })
})

describe('recoveryLine and thresholdText', () => {
  it('words the threshold against the count', () => {
    expect(thresholdText(1, 1)).toBe('1 of 1 guardian')
    expect(thresholdText(2, 2)).toBe('2 of 2 guardians')
    expect(thresholdText(2, 3)).toBe('2 of 3 guardians')
  })

  it('says what recovery needs', () => {
    expect(recoveryLine({ threshold: 2, count: 3 })).toBe(
      'Recovery needs 2 of 3 guardians'
    )
  })

  it('says so when there is no guardian', () => {
    expect(recoveryLine({ threshold: 1, count: 0 })).toBe(
      'No guardians. No one can recover this treasury if your wallet is lost.'
    )
  })

  it('says recovery is out of reach when the threshold passes the count', () => {
    expect(recoveryLine({ threshold: 2, count: 1 })).toBe(
      'Recovery needs 2 guardians and only 1 is added.'
    )
    expect(recoveryLine({ threshold: 3, count: 2 })).toBe(
      'Recovery needs 3 guardians and only 2 are added.'
    )
  })

  it('claims nothing without a threshold', () => {
    expect(recoveryLine({ threshold: null, count: 2 })).toBeNull()
  })
})

describe('addGuardianPlan', () => {
  const base = { pendingRemovals: 0, pendingThreshold: null, listed: 0 }

  it('adds the first guardian with one write: 1 of 1 already holds', () => {
    expect(addGuardianPlan({ ...base, count: 0, threshold: 1 })).toEqual({
      blocked: null,
      countAfter: 1,
      currentThreshold: 1,
      proposeThreshold: null,
    })
  })

  it('proposes 2 of 2 when a second guardian joins a 1 of 1', () => {
    expect(
      addGuardianPlan({ ...base, count: 1, threshold: 1, listed: 1 })
    ).toEqual({
      blocked: null,
      countAfter: 2,
      currentThreshold: 1,
      proposeThreshold: 2,
    })
  })

  it('keeps 2 when a third guardian joins a 2 of 2', () => {
    expect(
      addGuardianPlan({ ...base, count: 2, threshold: 2, listed: 2 })
    ).toMatchObject({ countAfter: 3, proposeThreshold: null })
  })

  it('counts a proposed threshold as the one in force', () => {
    expect(
      addGuardianPlan({
        ...base,
        count: 1,
        threshold: 1,
        listed: 1,
        pendingThreshold: { newThreshold: 2, effectiveLedger: 9 },
      })
    ).toMatchObject({ currentThreshold: 2, proposeThreshold: null })
  })

  it('leaves out a guardian whose removal is scheduled', () => {
    // 2 on chain, 1 leaving: the new one makes 2 again, so 2 of 2 stays.
    expect(
      addGuardianPlan({
        ...base,
        count: 2,
        threshold: 2,
        listed: 2,
        pendingRemovals: 1,
      })
    ).toMatchObject({ countAfter: 2, proposeThreshold: null })
  })

  it('refuses a fourth name: exactly at the limit, not one below', () => {
    expect(
      addGuardianPlan({ ...base, count: 2, threshold: 2, listed: 2 }).blocked
    ).toBeNull()
    expect(
      addGuardianPlan({ ...base, count: 3, threshold: 2, listed: 3 }).blocked
    ).toBe('A treasury can have up to 3 guardians.')
  })

  it('counts planned names toward the limit, not only guardians on chain', () => {
    expect(
      addGuardianPlan({ ...base, count: 1, threshold: 1, listed: 3 }).blocked
    ).toBe('A treasury can have up to 3 guardians.')
  })

  it('counts the guardians on chain too, named here or not', () => {
    // Three on chain, two of them named: a third name must not add a fourth.
    expect(
      addGuardianPlan({ ...base, count: 3, threshold: 2, listed: 2 }).blocked
    ).toBe('A treasury can have up to 3 guardians.')
    // Finishing a planned guardian passes no names: the chain alone decides.
    expect(
      addGuardianPlan({ ...base, count: 3, threshold: 2, listed: 0 }).blocked
    ).toBe('A treasury can have up to 3 guardians.')
    expect(
      addGuardianPlan({ ...base, count: 2, threshold: 2, listed: 0 }).blocked
    ).toBeNull()
  })

  it('keeps a leaving guardian in the count until its removal is finished', () => {
    expect(
      addGuardianPlan({
        ...base,
        count: 3,
        threshold: 2,
        listed: 0,
        pendingRemovals: 1,
      }).blocked
    ).toBe('A treasury can have up to 3 guardians.')
  })

  it('plans nothing while the threshold is unread', () => {
    expect(
      addGuardianPlan({ ...base, count: 1, threshold: null }).blocked
    ).toBe('Could not read the recovery settings.')
  })
})

describe('removeGuardianPlan', () => {
  const base = { pendingRemovals: 0, pendingThreshold: null }

  it('refuses to remove the last guardian', () => {
    expect(removeGuardianPlan({ ...base, count: 1, threshold: 1 })).toEqual({
      blocked:
        "The last guardian can't be removed. Add another guardian first.",
      countAfter: 0,
      currentThreshold: 1,
      proposeThreshold: null,
    })
  })

  it('refuses when the other guardian is already leaving', () => {
    expect(
      removeGuardianPlan({
        ...base,
        count: 2,
        threshold: 1,
        pendingRemovals: 1,
      }).blocked
    ).toBe("The last guardian can't be removed. Add another guardian first.")
  })

  it('proposes 1 when one of two guardians leaves a 2 of 2', () => {
    expect(removeGuardianPlan({ ...base, count: 2, threshold: 2 })).toEqual({
      blocked: null,
      countAfter: 1,
      currentThreshold: 2,
      proposeThreshold: 1,
    })
  })

  it('keeps 2 when one of three guardians leaves', () => {
    expect(
      removeGuardianPlan({ ...base, count: 3, threshold: 2 })
    ).toMatchObject({ blocked: null, countAfter: 2, proposeThreshold: null })
  })

  it('plans nothing while the threshold is unread', () => {
    expect(
      removeGuardianPlan({ ...base, count: 2, threshold: null }).blocked
    ).toBe('Could not read the recovery settings.')
  })
})

describe('guardianPlanOperations', () => {
  const base = { pendingRemovals: 0, pendingThreshold: null }

  it('is the action alone when the threshold holds', () => {
    const plan = addGuardianPlan({ ...base, count: 0, threshold: 1, listed: 0 })
    const first = addGuardianOperation({ guardian: G1 })
    expect(guardianPlanOperations(plan, first)).toEqual([first])
    expect(guardianPlanApprovals(plan)).toBe(1)
  })

  it('adds the guardian before proposing the threshold it allows', () => {
    // The contract refuses a threshold above the guardians on chain.
    const plan = addGuardianPlan({ ...base, count: 1, threshold: 1, listed: 1 })
    const operations = guardianPlanOperations(
      plan,
      addGuardianOperation({ guardian: G1 })
    )
    expect(operations.map((operation) => operation.functionName)).toEqual([
      'add_guardian',
      'propose_threshold_change',
    ])
    expect(operations[1].args[0].u32()).toBe(2)
    expect(guardianPlanApprovals(plan)).toBe(operations.length)
  })

  it('proposes the lower threshold with a removal', () => {
    const plan = removeGuardianPlan({ ...base, count: 2, threshold: 2 })
    const operations = guardianPlanOperations(
      plan,
      proposeRemoveGuardianOperation({ guardian: G1 })
    )
    expect(operations.map((operation) => operation.functionName)).toEqual([
      'propose_remove_guardian',
      'propose_threshold_change',
    ])
    expect(operations[1].args[0].u32()).toBe(1)
    expect(guardianPlanApprovals(plan)).toBe(operations.length)
  })
})

describe('thresholdSuggestion', () => {
  const base = { pendingRemovals: 0, pendingThreshold: null, planned: 0 }

  it('suggests nothing when the threshold fits the guardians', () => {
    expect(thresholdSuggestion({ ...base, count: 1, threshold: 1 })).toBeNull()
    expect(thresholdSuggestion({ ...base, count: 2, threshold: 2 })).toBeNull()
    expect(thresholdSuggestion({ ...base, count: 3, threshold: 2 })).toBeNull()
    expect(thresholdSuggestion({ ...base, count: 0, threshold: 1 })).toBeNull()
  })

  it('suggests 2 once a second guardian is added to a 1 of 1', () => {
    expect(thresholdSuggestion({ ...base, count: 2, threshold: 1 })).toBe(2)
  })

  it('suggests 1 while one of two guardians is leaving a 2 of 2', () => {
    expect(
      thresholdSuggestion({
        ...base,
        count: 2,
        threshold: 2,
        pendingRemovals: 1,
      })
    ).toBe(1)
  })

  it('suggests nothing once that change is proposed', () => {
    expect(
      thresholdSuggestion({
        ...base,
        count: 2,
        threshold: 1,
        pendingThreshold: { newThreshold: 2, effectiveLedger: 9 },
      })
    ).toBeNull()
  })

  it('suggests replacing a proposed change that no longer fits', () => {
    expect(
      thresholdSuggestion({
        ...base,
        count: 2,
        threshold: 2,
        pendingRemovals: 1,
        pendingThreshold: { newThreshold: 2, effectiveLedger: 9 },
      })
    ).toBe(1)
  })

  it('waits for planned guardians to be added first', () => {
    expect(
      thresholdSuggestion({ ...base, count: 1, threshold: 2, planned: 1 })
    ).toBeNull()
  })

  it('never suggests more than the guardians on chain', () => {
    // The contract refuses a threshold above the count.
    expect(thresholdSuggestion({ ...base, count: 0, threshold: 2 })).toBeNull()
  })

  it('stays silent past the three guardians the rule covers', () => {
    expect(thresholdSuggestion({ ...base, count: 4, threshold: 2 })).toBeNull()
  })

  it('suggests nothing without a threshold', () => {
    expect(
      thresholdSuggestion({ ...base, count: 2, threshold: null })
    ).toBeNull()
  })
})

describe('finishRemovalBlock', () => {
  it('allows it when the guardians left still reach the threshold', () => {
    expect(finishRemovalBlock({ count: 3, threshold: 2 })).toBeNull()
    expect(finishRemovalBlock({ count: 2, threshold: 1 })).toBeNull()
  })

  it('blocks it one guardian short, as the contract would', () => {
    expect(finishRemovalBlock({ count: 2, threshold: 2 })).toBe(
      'Recovery needs 2 guardians, and this would leave 1. Apply a lower number first.'
    )
  })

  it('blocks it while the threshold is unread', () => {
    expect(finishRemovalBlock({ count: 2, threshold: null })).toBe(
      'Could not read the recovery settings.'
    )
  })
})

describe('applyThresholdBlock', () => {
  it('allows a threshold the guardians on chain can reach', () => {
    expect(applyThresholdBlock({ count: 2, newThreshold: 2 })).toBeNull()
  })

  it('blocks one above the count, as the contract would', () => {
    expect(applyThresholdBlock({ count: 1, newThreshold: 2 })).toBe(
      'Only 1 guardian is added, so 2 cannot be required.'
    )
  })
})

const rule = (overrides: Partial<ContextRule> = {}): ContextRule => ({
  id: 0,
  name: 'Default',
  contextType: 'Default',
  signerCount: 1,
  signers: [{ kind: 'delegated', address: OWNER }],
  signerAddresses: [OWNER],
  policyCount: 0,
  ...overrides,
})

describe('signerRows', () => {
  it('names a signer from its contact and marks the connected wallet', () => {
    expect(
      signerRows([rule()], [contact(OWNER, 'Ana', 'signer')], OWNER)
    ).toEqual([
      {
        kind: 'delegated',
        address: OWNER,
        name: 'Ana',
        you: true,
        ruleId: 0,
        ruleName: 'Default',
        index: 0,
        removalBlock:
          'This is the only signer on the rule. Removing it would leave the treasury with no way to authorize anything, permanently.',
      },
    ])
  })

  it('has no name without a signer contact, even with a guardian one', () => {
    const [row] = signerRows(
      [rule()],
      [contact(OWNER, 'Ana', 'guardian')],
      null
    )
    expect(row).toMatchObject({ name: null, you: false })
  })

  it('lets either of two signers be removed', () => {
    const rows = signerRows(
      [
        rule({
          signerCount: 2,
          signers: [
            { kind: 'delegated', address: OWNER },
            { kind: 'delegated', address: G1 },
          ],
          signerAddresses: [OWNER, G1],
        }),
      ],
      [],
      OWNER
    )
    expect(
      rows.map((row) => row.kind === 'delegated' && row.removalBlock)
    ).toEqual([null, null])
    expect(rows.map((row) => row.kind === 'delegated' && row.index)).toEqual([
      0, 1,
    ])
  })

  it('lists an external signer without an address to remove it by', () => {
    const rows = signerRows(
      [
        rule({
          signerCount: 2,
          signers: [
            { kind: 'delegated', address: OWNER },
            { kind: 'external', verifier: G1, keyHex: 'ab' },
          ],
        }),
      ],
      [],
      null
    )
    expect(rows[1]).toEqual({
      kind: 'external',
      ruleId: 0,
      ruleName: 'Default',
      index: 1,
    })
  })

  it('keeps one row per rule for an address on two rules', () => {
    const rows = signerRows([rule(), rule({ id: 3, name: 'Ops' })], [], null)
    expect(rows.map((row) => row.ruleId)).toEqual([0, 3])
  })
})

describe('plannedSigners', () => {
  it('lists the signer names whose address is on no rule', () => {
    expect(
      plannedSigners(
        [rule()],
        [
          contact(OWNER, 'Ana', 'signer'),
          contact(G1, 'Ben', 'signer'),
          contact(G2, 'Bob', 'guardian'),
        ]
      )
    ).toEqual([{ address: G1, name: 'Ben' }])
  })

  it('is empty when every named signer is on a rule', () => {
    expect(plannedSigners([rule()], [contact(OWNER, 'Ana', 'signer')])).toEqual(
      []
    )
  })
})

describe('beneficiaryRows', () => {
  const contacts = [
    contact(G1, 'Acme', 'beneficiary'),
    contact(G2, 'Bob', 'guardian'),
    contact(G3, 'Payroll', 'beneficiary'),
  ]

  it('reads each beneficiary contact against the allowlist', () => {
    expect(beneficiaryRows(contacts, { [G1]: true, [G3]: false })).toEqual([
      { address: G1, name: 'Acme', status: 'allowed' },
      { address: G3, name: 'Payroll', status: 'not-allowed' },
    ])
  })

  it('is unknown, never allowed or refused, without a read', () => {
    expect(
      beneficiaryRows(contacts, undefined).map((row) => row.status)
    ).toEqual(['unknown', 'unknown'])
    expect(beneficiaryRows(contacts, { [G1]: true })[1].status).toBe('unknown')
  })
})

describe('validateMemberDraft', () => {
  const context = {
    taken: [G1],
    takenMessage: 'This address is already a signer.',
  }

  it('trims and accepts a name and an address', () => {
    expect(
      validateMemberDraft({ name: ' Acme ', address: ` ${G2} ` }, context)
    ).toEqual({ ok: true, value: { name: 'Acme', address: G2 } })
  })

  it('refuses a blank name and a bad address, each on its field', () => {
    expect(
      validateMemberDraft({ name: ' ', address: 'nope' }, context)
    ).toEqual({
      ok: false,
      errors: {
        name: 'Name must be 1 to 64 characters.',
        address: 'Enter a valid Stellar address (G… or C…).',
      },
    })
  })

  it('refuses an address already in the list, with the list’s own words', () => {
    expect(validateMemberDraft({ name: 'Acme', address: G1 }, context)).toEqual(
      {
        ok: false,
        errors: { address: 'This address is already a signer.' },
      }
    )
  })

  it('refuses an address with its own reason, before the list check', () => {
    expect(
      validateMemberDraft(
        { name: 'Me', address: OWNER },
        {
          ...context,
          refusals: { [OWNER]: "Your own wallet can't be its guardian." },
        }
      )
    ).toEqual({
      ok: false,
      errors: { address: "Your own wallet can't be its guardian." },
    })
  })

  it('accepts no name when the list keeps none', () => {
    expect(
      validateMemberDraft(
        { name: '', address: G2 },
        { ...context, named: false }
      )
    ).toEqual({ ok: true, value: { name: '', address: G2 } })
  })
})

describe('hasLiveScheduleTo', () => {
  const intent = (
    overrides: Partial<ScheduledIntentRecord>
  ): ScheduledIntentRecord => ({
    intentId: 'aa',
    asset: 'C',
    destination: G1,
    amount: 1n,
    startLedger: 10,
    endLedger: 2_000_000,
    maxExecutions: 3,
    executionCount: 1,
    policyVersion: 1,
    cancelled: false,
    unreadable: false,
    ...overrides,
  })

  it('finds a schedule still to run to that address', () => {
    expect(hasLiveScheduleTo(G1, [intent({})], 1_000_000)).toBe(true)
    expect(
      hasLiveScheduleTo(G1, [intent({ startLedger: 1_500_000 })], 1_000_000)
    ).toBe(true)
  })

  it('ignores another address, and a finished or cancelled schedule', () => {
    expect(hasLiveScheduleTo(G2, [intent({})], 1_000_000)).toBe(false)
    expect(
      hasLiveScheduleTo(G1, [intent({ cancelled: true })], 1_000_000)
    ).toBe(false)
    expect(
      hasLiveScheduleTo(G1, [intent({ executionCount: 3 })], 1_000_000)
    ).toBe(false)
    expect(
      hasLiveScheduleTo(G1, [intent({ endLedger: 999_999 })], 1_000_000)
    ).toBe(false)
  })

  it('claims nothing without a read', () => {
    expect(hasLiveScheduleTo(G1, undefined, 1_000_000)).toBe(false)
  })
})

describe('thresholdChangeStatus', () => {
  it('is not due before its ledger, with the estimated time', () => {
    expect(
      thresholdChangeStatus(
        { newThreshold: 2, effectiveLedger: 1_000_720 },
        READ
      )
    ).toEqual({ at: new Date(Date.UTC(2026, 11, 18, 13)), due: false })
  })

  it('is due from its ledger itself', () => {
    expect(
      thresholdChangeStatus(
        { newThreshold: 2, effectiveLedger: 1_000_001 },
        READ
      ).due
    ).toBe(false)
    expect(
      thresholdChangeStatus(
        { newThreshold: 2, effectiveLedger: 1_000_000 },
        READ
      ).due
    ).toBe(true)
  })
})

describe('unlistedLine', () => {
  it('says one guardian is too old to be found once every event was read', () => {
    expect(unlistedLine(1, 'complete')).toBe(
      '1 guardian is not listed here: it was added without a name, too long ago to be found on the network. Name it with its address to list it.'
    )
  })

  it('words several guardians in the plural', () => {
    expect(unlistedLine(2, 'complete')).toBe(
      '2 guardians are not listed here: they were added without a name, too long ago to be found on the network. Name them with their addresses to list them.'
    )
  })

  it('does not call the list complete when the scan was cut short', () => {
    expect(unlistedLine(1, 'truncated')).toBe(
      '1 guardian is not listed here: it was added without a name, and not every recent event of the network could be read. Name it with its address to list it.'
    )
  })

  it('says the events could not be read when the scan failed', () => {
    expect(unlistedLine(1, 'failed')).toBe(
      '1 guardian is not listed here: it was added without a name, and the recent events of the network could not be read. Name it with its address to list it.'
    )
  })
})

describe('naming a guardian', () => {
  it('names an address only when a fresh read shows a guardian', () => {
    expect(canNameGuardian({ activatesAt: 12, removalAt: null })).toBe(true)
    expect(canNameGuardian({ activatesAt: null, removalAt: null })).toBe(false)
    expect(canNameGuardian(undefined)).toBe(false)
  })

  it('names a guardian whose removal is scheduled: it is still a guardian', () => {
    expect(canNameGuardian({ activatesAt: 12, removalAt: 900 })).toBe(true)
  })
})

describe('naming a signer', () => {
  it('names an address only when a fresh read finds it on a rule', () => {
    expect(canNameSigner([rule()], OWNER)).toBe(true)
    expect(canNameSigner([rule()], G1)).toBe(false)
  })

  it('names a signer of any rule, not only the first', () => {
    const second = rule({ id: 1, signerAddresses: [G2] })
    expect(canNameSigner([rule(), second], G2)).toBe(true)
  })

  it('names nothing when the read found no rule', () => {
    expect(canNameSigner([], OWNER)).toBe(false)
  })
})

describe('forgetting a name', () => {
  it('forgets a guardian name only when a fresh read shows no guardian', () => {
    expect(canForgetGuardian({ activatesAt: null, removalAt: null })).toBe(true)
    expect(canForgetGuardian({ activatesAt: 12, removalAt: null })).toBe(false)
    expect(canForgetGuardian(undefined)).toBe(false)
  })

  it('forgets a beneficiary name only when a fresh read refuses the address', () => {
    expect(canForgetBeneficiary(false)).toBe(true)
    expect(canForgetBeneficiary(true)).toBe(false)
    expect(canForgetBeneficiary(undefined)).toBe(false)
  })

  it('forgets a signer name only when the address is on no rule', () => {
    expect(canForgetSigner([rule()], G1)).toBe(true)
    expect(canForgetSigner([rule()], OWNER)).toBe(false)
  })
})
