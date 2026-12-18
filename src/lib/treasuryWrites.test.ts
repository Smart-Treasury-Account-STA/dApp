import { Address, xdr } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import { STELLAR_CONFIG } from '@/config'

import {
  addContextRuleOperation,
  addGuardianOperation,
  addSignerOperation,
  applyGuardianRemovalOperation,
  applyThresholdChangeOperation,
  bumpVersionOperation,
  cancelGuardianRemovalOperation,
  cancelThresholdChangeOperation,
  freezeOperation,
  pauseOperation,
  proposeRemoveGuardianOperation,
  proposeThresholdChangeOperation,
  removeContextRuleOperation,
  removeSignerOperation,
  setAssetRuleOperation,
  setOperationAllowedOperation,
  setRecipientAllowedOperation,
  unpauseOperation,
} from './treasuryWrites'

const SIGNER = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const ASSET = 'CCOUVA654JH2V6B7LNTKHJP5DF3QA553RS2IIWXSGPDFH2N3QILIVU5L'

describe('smart_account write descriptors', () => {
  it('routes add_signer through the custom-account strategy', () => {
    const op = addSignerOperation({ contextRuleId: 0, signerAddress: SIGNER })

    expect(op.contractId).toBe(STELLAR_CONFIG.contracts.smartAccount)
    expect(op.functionName).toBe('add_signer')
    expect(op.strategy).toBe('custom-account')
    expect(op.args).toHaveLength(2)
  })

  it('removes a signer by its numeric id, not its address', () => {
    const op = removeSignerOperation({ contextRuleId: 0, signerId: 3 })

    expect(op.functionName).toBe('remove_signer')
    expect(op.args.map((arg: xdr.ScVal) => arg.u32())).toEqual([0, 3])
  })

  it('builds add_context_rule with a Default context type and a single delegated signer', () => {
    const op = addContextRuleOperation({
      name: 'backup',
      signerAddress: SIGNER,
    })

    expect(op.contractId).toBe(STELLAR_CONFIG.contracts.smartAccount)
    expect(op.functionName).toBe('add_context_rule')
    expect(op.strategy).toBe('custom-account')
    // context_type, name, valid_until, signers, policies
    expect(op.args).toHaveLength(5)
  })

  it('builds remove_context_rule by numeric rule id', () => {
    const op = removeContextRuleOperation({ contextRuleId: 2 })

    expect(op.functionName).toBe('remove_context_rule')
    expect(op.args).toHaveLength(1)
    expect(op.args[0].u32()).toBe(2)
  })
})

describe('smart_account emergency controls', () => {
  // pause(caller) / unpause(caller) and freeze() are gated by
  // `ownable::enforce_owner_auth` -- a plain `owner.require_auth()` on the
  // owner's own G-address -- so the owner's wallet signs them as the
  // transaction source, like the policy_engine writes, not through the
  // smart account's custom AuthPayload (smart_account/src/lib.rs `freeze`,
  // `OzPausable::pause` / `unpause`).
  const OWNER = SIGNER
  const contracts = {
    ...STELLAR_CONFIG.contracts,
    smartAccount: 'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS',
  }

  it('pauses with the owner as caller, through the source-account strategy', () => {
    const op = pauseOperation({ owner: OWNER, contracts })

    expect(op.contractId).toBe(contracts.smartAccount)
    expect(op.functionName).toBe('pause')
    expect(op.strategy).toBe('source-account')
    expect(op.args).toHaveLength(1)
    expect(Address.fromScVal(op.args[0]).toString()).toBe(OWNER)
    expect(op.summary).toBe(
      'Pause this treasury. Payments, splits and scheduled payments are refused until the owner resumes it.'
    )
  })

  it('resumes with the owner as caller, through the source-account strategy', () => {
    const op = unpauseOperation({ owner: OWNER, contracts })

    expect(op.contractId).toBe(contracts.smartAccount)
    expect(op.functionName).toBe('unpause')
    expect(op.strategy).toBe('source-account')
    expect(op.args).toHaveLength(1)
    expect(Address.fromScVal(op.args[0]).toString()).toBe(OWNER)
    expect(op.summary).toBe(
      'Resume this treasury. Payments, splits and scheduled payments are accepted again.'
    )
  })

  it('freezes with no arguments, through the source-account strategy, and says it is irreversible', () => {
    const op = freezeOperation({ contracts })

    expect(op.contractId).toBe(contracts.smartAccount)
    expect(op.functionName).toBe('freeze')
    expect(op.strategy).toBe('source-account')
    expect(op.args).toEqual([])
    expect(op.summary).toBe(
      'Freeze this treasury. Payments, splits and scheduled payments are refused. This is irreversible: there is no unfreeze, and only a guardian recovery can lift the freeze.'
    )
  })

  it("defaults to the deployment's own treasury", () => {
    expect(pauseOperation({ owner: OWNER }).contractId).toBe(
      STELLAR_CONFIG.contracts.smartAccount
    )
    expect(unpauseOperation({ owner: OWNER }).contractId).toBe(
      STELLAR_CONFIG.contracts.smartAccount
    )
    expect(freezeOperation({}).contractId).toBe(
      STELLAR_CONFIG.contracts.smartAccount
    )
  })

  it('gives each a distinct id per treasury', () => {
    const ids = [
      pauseOperation({ owner: OWNER, contracts }).id,
      unpauseOperation({ owner: OWNER, contracts }).id,
      freezeOperation({ contracts }).id,
    ]
    expect(new Set(ids).size).toBe(3)
    for (const id of ids) expect(id).toContain(contracts.smartAccount)
  })
})

describe('policy_engine write descriptors', () => {
  it('routes policy writes through the source-account strategy', () => {
    const op = setRecipientAllowedOperation({
      recipient: SIGNER,
      allowed: true,
    })

    expect(op.contractId).toBe(STELLAR_CONFIG.contracts.policyEngine)
    expect(op.functionName).toBe('set_recipient_allowed')
    expect(op.strategy).toBe('source-account')
  })

  it('encodes the AssetRule struct with sorted map keys', () => {
    const op = setAssetRuleOperation({
      asset: ASSET,
      enabled: true,
      maxSingleTransfer: '10000000',
      unit: { decimals: 7, symbol: 'XLM' },
    })

    const rule = op.args[1] as xdr.ScVal
    const keys = (rule.map() ?? []).map((entry: xdr.ScMapEntry) =>
      entry.key().sym().toString()
    )
    expect(keys).toEqual(['enabled', 'max_single_transfer'])
  })

  it('confirms the cap in the asset unit and in the base units it sends', () => {
    const op = setAssetRuleOperation({
      asset: ASSET,
      enabled: true,
      maxSingleTransfer: '55000000',
      unit: { decimals: 7, symbol: 'XLM' },
    })

    expect(op.summary).toBe(
      `Enable ${ASSET} with a single-transfer cap of 5.5 XLM (55000000 units).`
    )
    expect(op.args[1].map()?.[1].val().i128().lo().toString()).toBe('55000000')
  })

  it('disables an asset without needing its unit, at a zero cap', () => {
    // Disabling is the write most needed when an asset misbehaves, including
    // one whose decimals() cannot be read, so it must not depend on them.
    const op = setAssetRuleOperation({ asset: ASSET, enabled: false })

    expect(op.summary).toBe(`Disable ${ASSET} for all transfers.`)
    expect(op.args[1].map()?.[1].val().i128().lo().toString()).toBe('0')
  })

  it('carries the operation symbol and the allowed flag', () => {
    const op = setOperationAllowedOperation({
      operation: 'transfer',
      allowed: false,
    })

    expect(op.args[0].sym().toString()).toBe('transfer')
    expect(op.args[1].b()).toBe(false)
  })

  it('bumps to the requested version', () => {
    const op = bumpVersionOperation({ nextVersion: 2 })

    expect(op.functionName).toBe('bump_version')
    expect(op.args[0].u32()).toBe(2)
  })
})

describe('recovery_manager write descriptors', () => {
  it('routes add_guardian through the source-account strategy, targeting recoveryManager not smartAccount', () => {
    const op = addGuardianOperation({ guardian: SIGNER })

    expect(op.contractId).toBe(STELLAR_CONFIG.contracts.recoveryManager)
    expect(op.functionName).toBe('add_guardian')
    expect(op.strategy).toBe('source-account')
    expect(op.args).toHaveLength(1)
  })

  it('respects a per-treasury contracts override, like every other write descriptor', () => {
    const customRecoveryManager =
      'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS'
    const op = addGuardianOperation({
      guardian: SIGNER,
      contracts: {
        ...STELLAR_CONFIG.contracts,
        recoveryManager: customRecoveryManager,
      },
    })

    expect(op.contractId).toBe(customRecoveryManager)
  })
})

describe('guardian removal and threshold descriptors', () => {
  const customRecoveryManager =
    'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS'
  const contracts = {
    ...STELLAR_CONFIG.contracts,
    recoveryManager: customRecoveryManager,
  }

  it.each([
    ['propose_remove_guardian', proposeRemoveGuardianOperation],
    ['cancel_guardian_removal', cancelGuardianRemovalOperation],
    ['apply_guardian_removal', applyGuardianRemovalOperation],
  ] as const)(
    '%s calls the recovery manager with the guardian address',
    (functionName, build) => {
      const op = build({ guardian: SIGNER, contracts })

      expect(op.contractId).toBe(customRecoveryManager)
      expect(op.functionName).toBe(functionName)
      expect(op.strategy).toBe('source-account')
      expect(op.args).toHaveLength(1)
      expect(Address.fromScVal(op.args[0]).toString()).toBe(SIGNER)
      expect(op.summary).toContain(SIGNER)
    }
  )

  it('propose_threshold_change sends the new threshold as a u32', () => {
    const op = proposeThresholdChangeOperation({ newThreshold: 2, contracts })

    expect(op.contractId).toBe(customRecoveryManager)
    expect(op.functionName).toBe('propose_threshold_change')
    expect(op.strategy).toBe('source-account')
    expect(op.args).toHaveLength(1)
    expect(op.args[0].switch()).toEqual(xdr.ScValType.scvU32())
    expect(op.args[0].u32()).toBe(2)
  })

  it.each([
    ['cancel_threshold_change', cancelThresholdChangeOperation],
    ['apply_threshold_change', applyThresholdChangeOperation],
  ] as const)('%s takes no argument', (functionName, build) => {
    const op = build({ contracts })

    expect(op.contractId).toBe(customRecoveryManager)
    expect(op.functionName).toBe(functionName)
    expect(op.strategy).toBe('source-account')
    expect(op.args).toEqual([])
  })

  it('gives each guardian write its own id, so two never collide', () => {
    const ids = [
      proposeRemoveGuardianOperation({ guardian: SIGNER }),
      cancelGuardianRemovalOperation({ guardian: SIGNER }),
      applyGuardianRemovalOperation({ guardian: SIGNER }),
      proposeThresholdChangeOperation({ newThreshold: 2 }),
      cancelThresholdChangeOperation({}),
      applyThresholdChangeOperation({}),
    ].map((op) => op.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('says a removal and a threshold change wait about a day', () => {
    expect(
      proposeRemoveGuardianOperation({ guardian: SIGNER }).summary
    ).toMatch(/about a day/)
    expect(
      proposeThresholdChangeOperation({ newThreshold: 2 }).summary
    ).toMatch(/about a day/)
  })
})

describe('summaries', () => {
  it('states what will change, for the confirmation step', () => {
    expect(bumpVersionOperation({ nextVersion: 2 }).summary).toContain('2')
    expect(
      setOperationAllowedOperation({ operation: 'transfer', allowed: false })
        .summary
    ).toMatch(/disable/i)
  })
})
