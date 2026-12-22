import { describe, expect, it } from 'vitest'

import type { ContextRule } from '@/types'

import {
  addContextRuleOperation,
  addSignerOperation,
  bumpVersionOperation,
  removeContextRuleOperation,
  removeSignerOperation,
  setAssetRuleOperation,
  setOperationAllowedOperation,
  setRecipientAllowedOperation,
} from './treasuryWrites'
import { collectWriteWarnings } from './writeWarnings'
import type { WriteWarning } from './writeWarnings'

const ASSET = 'CCOUVA654JH2V6B7LNTKHJP5DF3QA553RS2IIWXSGPDFH2N3QILIVU5L'
const OWNER = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const OTHER = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'

const context = {
  currentVersion: 1,
  pinnedVersions: [] as number[],
  connectedAddress: OWNER,
  ownerAddress: OWNER,
}

describe('collectWriteWarnings — bump_version against the relayer queue', () => {
  it('counts queued intents that the bump would strand', () => {
    const warnings = collectWriteWarnings(
      bumpVersionOperation({ nextVersion: 2 }),
      {
        ...context,
        pinnedVersions: [1, 1, 2],
      }
    )

    expect(warnings).toContainEqual({
      severity: 'warn',
      message:
        '2 queued relayer intents are pinned to a version below 2 and will start failing with #2006.',
    })
  })

  it('stays quiet when nothing is stranded', () => {
    const warnings = collectWriteWarnings(
      bumpVersionOperation({ nextVersion: 2 }),
      {
        ...context,
        pinnedVersions: [2, 3],
      }
    )

    expect(
      warnings.filter((w: WriteWarning) => w.message.includes('#2006'))
    ).toEqual([])
  })
})

describe('collectWriteWarnings — destructive policy changes', () => {
  it('warns that disabling transfer stops every payment', () => {
    const warnings = collectWriteWarnings(
      setOperationAllowedOperation({ operation: 'transfer', allowed: false }),
      context
    )

    expect(
      warnings.some((w: WriteWarning) => /stop every payment/i.test(w.message))
    ).toBe(true)
  })

  it('does not warn when enabling an operation', () => {
    const warnings = collectWriteWarnings(
      setOperationAllowedOperation({ operation: 'transfer', allowed: true }),
      context
    )

    expect(warnings).toEqual([])
  })

  it('warns when an asset is being disabled', () => {
    const warnings = collectWriteWarnings(
      setAssetRuleOperation({ asset: ASSET, enabled: false }),
      context
    )

    expect(warnings.some((w: WriteWarning) => /disable/i.test(w.message))).toBe(
      true
    )
  })
  it('does not warn when an asset limit is set', () => {
    const warnings = collectWriteWarnings(
      setAssetRuleOperation({
        asset: ASSET,
        enabled: true,
        maxSingleTransfer: '10000000',
        unit: { decimals: 7, symbol: 'XLM' },
      }),
      context
    )

    expect(warnings).toEqual([])
  })
})

describe('collectWriteWarnings — authority mismatch', () => {
  it('warns when the connected key is not the treasury owner (source-account op)', () => {
    // setRecipientAllowedOperation is a policy_engine, source-account write --
    // covers the "still fires for source-account operations" case too.
    const warnings = collectWriteWarnings(
      setRecipientAllowedOperation({ recipient: OTHER, allowed: true }),
      { ...context, connectedAddress: OTHER }
    )

    expect(warnings).toContainEqual({
      severity: 'warn',
      message: `The connected wallet is not the treasury owner (${OWNER}). On a treasury set up this way, only the owner's wallet can approve this change: being a signer does not count. This cannot be checked before you sign, so the network will reject it afterwards and the fee is still charged.`,
    })
  })

  it('says nothing about authority when the owner is connected', () => {
    const warnings = collectWriteWarnings(
      setRecipientAllowedOperation({ recipient: OTHER, allowed: true }),
      context
    )

    expect(
      warnings.some((w: WriteWarning) =>
        /not the treasury owner/i.test(w.message)
      )
    ).toBe(false)
  })

  it('stays silent for custom-account operations even when the connected key is not the owner', () => {
    // add_signer is a smart_account, custom-account write -- satisfiable by
    // any valid context-rule signer, not just the owner, so a mismatch here
    // is not itself a problem.
    const warnings = collectWriteWarnings(
      addSignerOperation({ contextRuleId: 0, signerAddress: OTHER }),
      { ...context, connectedAddress: OTHER }
    )

    expect(
      warnings.some((w: WriteWarning) =>
        /not the treasury owner/i.test(w.message)
      )
    ).toBe(false)
  })
})

function rule(overrides: Partial<ContextRule> & { id: number }): ContextRule {
  const signerAddresses = overrides.signerAddresses ?? ['GEXISTING']
  return {
    name: `rule-${overrides.id}`,
    contextType: 'Default',
    signerCount: 1,
    signerAddresses,
    signers: signerAddresses.map((address) => ({
      kind: 'delegated' as const,
      address,
    })),
    policyCount: 0,
    ...overrides,
  }
}

const UNANIMOUS = /^Adding this signer means/

describe('collectWriteWarnings — unanimous-signer trap', () => {
  it('warns adding a signer to a no-policy rule that already has one', () => {
    const targetRule = rule({
      id: 0,
      signerCount: 1,
      signerAddresses: ['GEXISTING'],
    })
    const warnings = collectWriteWarnings(
      addSignerOperation({ contextRuleId: 0, signerAddress: OTHER }),
      {
        ...context,
        targetRule,
      }
    )

    // "block", not "warn": this dApp signs one authorization entry per
    // submission (smartAccountAuthPayload builds a one-entry signers map),
    // so a no-policy rule with two signers is unusable from this dApp by
    // construction -- that is the testnet lockout, not a hypothetical. The
    // block is liftable in the confirm dialog by acknowledging it, which is
    // what keeps it from being permanent while no threshold-policy contract
    // is deployed.
    expect(warnings).toContainEqual({
      severity: 'block',
      message:
        "Adding this signer means every payment and every other action, even removing a signer, will need both wallets' approval, and this app can only collect one. If fewer approvals should be enough, set that up before adding the signer.",
    })
  })

  it('counts every wallet that will have to approve', () => {
    const targetRule = rule({
      id: 0,
      signerCount: 2,
      signerAddresses: ['GEXISTING', 'GSECOND'],
    })
    const warnings = collectWriteWarnings(
      addSignerOperation({ contextRuleId: 0, signerAddress: OTHER }),
      { ...context, targetRule }
    )

    expect(
      warnings.some((w) => w.message.includes("all 3 wallets' approval"))
    ).toBe(true)
  })

  it('does not speak of every payment for a rule limited to some calls', () => {
    const targetRule = rule({
      id: 0,
      signerCount: 1,
      contextType: `CallContract(${ASSET})`,
    })
    const warnings = collectWriteWarnings(
      addSignerOperation({ contextRuleId: 0, signerAddress: OTHER }),
      { ...context, targetRule }
    )

    expect(warnings).toContainEqual({
      severity: 'block',
      message:
        "Adding this signer means every action this rule allows will need both wallets' approval, and this app can only collect one. If fewer approvals should be enough, set that up before adding the signer.",
    })
  })

  it('stays quiet adding the first signer to a genuinely empty rule', () => {
    const targetRule = rule({ id: 0, signerCount: 0, signerAddresses: [] })
    const warnings = collectWriteWarnings(
      addSignerOperation({ contextRuleId: 0, signerAddress: OTHER }),
      {
        ...context,
        targetRule,
      }
    )

    expect(warnings.some((w) => UNANIMOUS.test(w.message))).toBe(false)
  })

  it('stays quiet adding a signer to a policy-gated rule -- the policy decides the real threshold', () => {
    const targetRule = rule({
      id: 0,
      signerCount: 1,
      signerAddresses: ['GEXISTING'],
      policyCount: 1,
    })
    const warnings = collectWriteWarnings(
      addSignerOperation({ contextRuleId: 0, signerAddress: OTHER }),
      {
        ...context,
        targetRule,
      }
    )

    expect(warnings.some((w) => UNANIMOUS.test(w.message))).toBe(false)
  })

  it('does not fail open when signerAddresses is empty but signerCount says the rule already has a signer', () => {
    // signerAddresses holds only decoded Delegated signers (none for a rule
    // of External signers); signerCount is the contract-enforced source of
    // truth. The trap must fire on signerCount even when the address list
    // came back empty.
    const targetRule = rule({ id: 0, signerCount: 1, signerAddresses: [] })
    const warnings = collectWriteWarnings(
      addSignerOperation({ contextRuleId: 0, signerAddress: OTHER }),
      {
        ...context,
        targetRule,
      }
    )

    expect(warnings).toContainEqual(
      expect.objectContaining({
        severity: 'block',
        message: expect.stringMatching(UNANIMOUS),
      })
    )
  })
})

const CANNOT_ALONE =
  "This wallet cannot approve this alone: every way it can approve also needs its co-signers' approval, and this app can only collect one. The network will reject this after you sign it. Collect the other approvals outside this app, or change how many approvals are needed first."
const MAYBE_NOT_ALONE =
  "This app cannot tell whether this wallet's approval is enough on its own: the treasury uses an approval setting this app cannot read. If it needs more than one approval, the network will reject this after you sign it."
const ALONE_WARNINGS = [CANNOT_ALONE, MAYBE_NOT_ALONE]

describe('collectWriteWarnings — the rule this wallet will authorize through', () => {
  it('blocks when every rule this wallet is on needs co-signatures this dApp cannot collect', () => {
    // The testnet lockout, caught before the signature instead of after:
    // rule 1 gained a second signer, so both must co-sign, and this dApp
    // submits one entry.
    const allRules = [
      rule({ id: 0, signerCount: 1, signerAddresses: [OTHER] }),
      rule({ id: 1, signerCount: 2, signerAddresses: [OWNER, OTHER] }),
    ]

    const warnings = collectWriteWarnings(
      removeSignerOperation({ contextRuleId: 1, signerId: 1 }),
      { ...context, allRules }
    )

    expect(warnings).toContainEqual({
      severity: 'block',
      message: CANNOT_ALONE,
    })
  })

  it('does not count an expired rule as a way this wallet can sign alone', () => {
    // Rule 1 would let OWNER sign alone, but its valid_until ledger is
    // behind, so the contract refuses it: only the two-signer rule is left.
    const allRules = [
      rule({ id: 0, signerCount: 2, signerAddresses: [OWNER, OTHER] }),
      rule({
        id: 1,
        signerCount: 1,
        signerAddresses: [OWNER],
        validUntil: 499,
      }),
    ]

    const warnings = collectWriteWarnings(
      removeSignerOperation({ contextRuleId: 0, signerId: 1 }),
      { ...context, allRules, currentLedger: 500 }
    )

    expect(warnings).toContainEqual({
      severity: 'block',
      message: CANNOT_ALONE,
    })
  })

  it('stays quiet when this wallet has a rule it can satisfy alone', () => {
    const allRules = [
      rule({ id: 0, signerCount: 2, signerAddresses: [OWNER, OTHER] }),
      rule({ id: 1, signerCount: 1, signerAddresses: [OWNER] }),
    ]

    const warnings = collectWriteWarnings(
      removeSignerOperation({ contextRuleId: 0, signerId: 1 }),
      { ...context, allRules }
    )

    expect(
      warnings.some((w: WriteWarning) => ALONE_WARNINGS.includes(w.message))
    ).toBe(false)
  })

  it('warns rather than blocks when a policy might still accept one signature', () => {
    const allRules = [
      rule({ id: 0, signerCount: 3, signerAddresses: [OWNER], policyCount: 1 }),
    ]

    const warnings = collectWriteWarnings(
      removeSignerOperation({ contextRuleId: 0, signerId: 1 }),
      { ...context, allRules }
    )

    expect(warnings).toContainEqual({
      severity: 'warn',
      message: MAYBE_NOT_ALONE,
    })
  })

  it('leaves source-account writes alone -- they are not authorized through a context rule', () => {
    const allRules = [
      rule({ id: 0, signerCount: 2, signerAddresses: [OWNER, OTHER] }),
    ]

    const warnings = collectWriteWarnings(
      setRecipientAllowedOperation({ recipient: OTHER, allowed: true }),
      { ...context, allRules }
    )

    expect(
      warnings.some((w: WriteWarning) => ALONE_WARNINGS.includes(w.message))
    ).toBe(false)
  })
})

describe('collectWriteWarnings — creating a new context rule', () => {
  it('warns that the treasury becomes only as secure as the new rule', () => {
    const allRules = [
      rule({ id: 0, signerCount: 3, signerAddresses: ['A', 'B', 'C'] }),
    ]
    const warnings = collectWriteWarnings(
      addContextRuleOperation({ name: 'new-rule', signerAddress: OTHER }),
      { ...context, allRules }
    )

    expect(warnings).toContainEqual(
      expect.objectContaining({
        severity: 'warn',
        message: expect.stringMatching(/only as secure as this new rule/i),
      })
    )
  })
})

describe('collectWriteWarnings — removing a context rule', () => {
  it('warns naming the rule and how many signers lose access', () => {
    const targetRule = rule({
      id: 0,
      name: 'payroll',
      signerCount: 2,
      signerAddresses: ['GEXISTING', 'GOTHER'],
    })
    const warnings = collectWriteWarnings(
      removeContextRuleOperation({ contextRuleId: 0 }),
      {
        ...context,
        targetRule,
      }
    )

    expect(warnings).toContainEqual(
      expect.objectContaining({
        severity: 'warn',
        message: expect.stringMatching(/payroll/),
      })
    )
    expect(
      warnings.some((w: WriteWarning) => /2 of its signers/i.test(w.message))
    ).toBe(true)
  })

  it("adds a self-removal warning when the connected wallet is one of the rule's own signers", () => {
    const targetRule = rule({
      id: 0,
      name: 'payroll',
      signerCount: 1,
      signerAddresses: [OWNER],
    })
    const warnings = collectWriteWarnings(
      removeContextRuleOperation({ contextRuleId: 0 }),
      {
        ...context,
        connectedAddress: OWNER,
        targetRule,
      }
    )

    expect(
      warnings.some((w: WriteWarning) =>
        /connected wallet.*(own signers|lose access)/i.test(w.message)
      )
    ).toBe(true)
  })

  it("does not add a self-removal warning when the connected wallet is not one of the rule's signers", () => {
    const targetRule = rule({
      id: 0,
      name: 'payroll',
      signerCount: 1,
      signerAddresses: ['GEXISTING'],
    })
    const warnings = collectWriteWarnings(
      removeContextRuleOperation({ contextRuleId: 0 }),
      {
        ...context,
        connectedAddress: OWNER,
        targetRule,
      }
    )

    expect(
      warnings.some((w: WriteWarning) =>
        /lose access|own signers/i.test(w.message)
      )
    ).toBe(false)
  })
})
