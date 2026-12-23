import { Address, scValToNative, xdr } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import { STELLAR_CONFIG } from '@/config'
import { supportedTokens } from '@/lib/tokens'

import {
  addContextRuleOperation,
  addGuardianOperation,
  addSignerOperation,
  applyGuardianFreezeOperation,
  applyGuardianRemovalOperation,
  applyRecoveryOperation,
  applyThresholdChangeOperation,
  approveRecoveryOperation,
  bumpVersionOperation,
  cancelGuardianRemovalOperation,
  cancelRecoveryOperation,
  cancelScheduledPaymentOperation,
  cancelThresholdChangeOperation,
  depositOperation,
  finalizeRecoveryOperation,
  freezeOperation,
  openRecoveryOperation,
  pauseOperation,
  proposeRemoveGuardianOperation,
  proposeThresholdChangeOperation,
  removeContextRuleOperation,
  removeSignerOperation,
  requestGuardianFreezeOperation,
  setAssetRuleOperation,
  setOperationAllowedOperation,
  setRecipientAllowedOperation,
  unpauseOperation,
} from './treasuryWrites'

const SIGNER = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const ASSET = 'CCOUVA654JH2V6B7LNTKHJP5DF3QA553RS2IIWXSGPDFH2N3QILIVU5L'
const [USDC, XLM] = supportedTokens().map((token) => token.contractId)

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

  it('names the signer added, never the context rule', () => {
    const op = addSignerOperation({ contextRuleId: 4, signerAddress: SIGNER })

    expect(op.summary).toBe(`Add ${SIGNER} as a signer.`)
  })

  it('names the signer removed when the page knows its address', () => {
    const op = removeSignerOperation({
      contextRuleId: 4,
      signerId: 3,
      signerAddress: SIGNER,
    })

    expect(op.summary).toBe(`Remove ${SIGNER} as a signer.`)
  })

  it('never names a signer id or a context rule when it does not', () => {
    const op = removeSignerOperation({ contextRuleId: 4, signerId: 3 })

    expect(op.summary).toBe('Remove this signer.')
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

  it('states a limit in its token, without base units or contract id', () => {
    const op = setAssetRuleOperation({
      asset: USDC,
      enabled: true,
      maxSingleTransfer: '100000000000',
      unit: { decimals: 7, symbol: 'USDC' },
    })

    expect(op.summary).toBe('Set the USDC limit to 10,000.00 USDC per payment.')
    expect(op.args[1].map()?.[1].val().i128().lo().toString()).toBe(
      '100000000000'
    )
  })

  it('names a supported token by its own symbol, whatever the unit says', () => {
    const op = setAssetRuleOperation({
      asset: XLM,
      enabled: true,
      maxSingleTransfer: '55000000',
      unit: { decimals: 7, symbol: 'native' },
    })

    expect(op.summary).toBe('Set the XLM limit to 5.50 XLM per payment.')
  })

  it('keeps every digit of a limit below the cent, as it is signed', () => {
    const op = setAssetRuleOperation({
      asset: USDC,
      enabled: true,
      maxSingleTransfer: '50000',
      unit: { decimals: 7, symbol: 'USDC' },
    })

    expect(op.summary).toBe('Set the USDC limit to 0.005 USDC per payment.')
  })

  it('names another token by the symbol its unit carries', () => {
    const op = setAssetRuleOperation({
      asset: ASSET,
      enabled: true,
      maxSingleTransfer: '55000000',
      unit: { decimals: 7, symbol: 'FOO' },
    })

    expect(op.summary).toBe('Set the FOO limit to 5.50 FOO per payment.')
  })

  it('names a token by its full address when its symbol is unknown', () => {
    // The create runner falls back to the contract id as the symbol.
    const op = setAssetRuleOperation({
      asset: ASSET,
      enabled: true,
      maxSingleTransfer: '55000000',
      unit: { decimals: 7, symbol: ASSET },
    })

    expect(op.summary).toBe(
      `Set the limit of token ${ASSET} to 5.50 per payment.`
    )
  })

  it('disables an asset without needing its unit, at a zero cap', () => {
    // Disabling is the write most needed when an asset misbehaves, including
    // one whose decimals() cannot be read, so it must not depend on them.
    const op = setAssetRuleOperation({ asset: USDC, enabled: false })

    expect(op.summary).toBe('Turn off payments in USDC.')
    expect(op.args[1].map()?.[1].val().i128().lo().toString()).toBe('0')
  })

  it('disables an unknown asset by its full address', () => {
    const op = setAssetRuleOperation({ asset: ASSET, enabled: false })

    expect(op.summary).toBe(`Turn off payments in token ${ASSET}.`)
  })

  it('names the recipient allowed by its full address', () => {
    const op = setRecipientAllowedOperation({
      recipient: SIGNER,
      allowed: true,
    })

    expect(op.summary).toBe(`Allow payments to ${SIGNER}.`)
  })

  it('names the recipient by its contact name when the page has one', () => {
    const op = setRecipientAllowedOperation({
      recipient: SIGNER,
      allowed: true,
      label: 'Payroll',
    })

    expect(op.summary).toBe(`Allow payments to Payroll (${SIGNER}).`)
  })

  it('names the recipient stopped', () => {
    const op = setRecipientAllowedOperation({
      recipient: SIGNER,
      allowed: false,
    })

    expect(op.summary).toBe(`Stop payments to ${SIGNER}.`)
  })

  it.each([
    ['transfer', true, 'Turn on single, scheduled and recurring payments.'],
    ['transfer', false, 'Turn off single, scheduled and recurring payments.'],
    ['split', true, 'Turn on payments to several beneficiaries.'],
    ['split', false, 'Turn off payments to several beneficiaries.'],
    ['mint', true, 'Turn on the mint operation.'],
    ['mint', false, 'Turn off the mint operation.'],
  ] as const)(
    'names the %s operation in plain words (allowed: %s)',
    (operation, allowed, summary) => {
      expect(setOperationAllowedOperation({ operation, allowed }).summary).toBe(
        summary
      )
    }
  )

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

describe('guardian freeze descriptors', () => {
  const contracts = {
    ...STELLAR_CONFIG.contracts,
    smartAccount: 'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS',
    recoveryManager: 'CAQQTRRYNXIQGFVNCTMTBJDXW3PN7O44KPT7GWCCE4FRKTOHDBCWGUZO',
  }

  it('asks the recovery manager for a freeze in the guardian’s name, as the transaction source', () => {
    const op = requestGuardianFreezeOperation({ guardian: SIGNER, contracts })

    expect(op.contractId).toBe(contracts.recoveryManager)
    expect(op.functionName).toBe('request_guardian_freeze')
    expect(op.strategy).toBe('source-account')
    expect(op.args).toHaveLength(1)
    expect(Address.fromScVal(op.args[0]).toString()).toBe(SIGNER)
    expect(op.summary).toContain(SIGNER)
  })

  it('says a requested freeze does nothing until it is applied', () => {
    expect(
      requestGuardianFreezeOperation({ guardian: SIGNER, contracts }).summary
    ).toMatch(/not frozen until/i)
  })

  it('applies the freeze on the smart account with no argument', () => {
    const op = applyGuardianFreezeOperation({ contracts })

    expect(op.contractId).toBe(contracts.smartAccount)
    expect(op.functionName).toBe('apply_guardian_freeze')
    expect(op.strategy).toBe('source-account')
    expect(op.args).toEqual([])
    expect(op.summary).toMatch(/only a guardian recovery can lift/i)
  })
})

describe('recovery descriptors', () => {
  const REQUEST = 'ab'.repeat(32)
  const NEW_WALLET = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
  const contracts = {
    ...STELLAR_CONFIG.contracts,
    smartAccount: 'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS',
    recoveryManager: 'CAQQTRRYNXIQGFVNCTMTBJDXW3PN7O44KPT7GWCCE4FRKTOHDBCWGUZO',
  }

  function bytesOf(value: xdr.ScVal): string {
    expect(value.switch()).toEqual(xdr.ScValType.scvBytes())
    return value.bytes().toString('hex')
  }

  it('opens a recovery with the six arguments the contract takes', () => {
    const op = openRecoveryOperation({
      caller: SIGNER,
      requestId: REQUEST,
      newWallet: NEW_WALLET,
      earliestLedger: 1_234_567,
      contracts,
    })

    expect(op.contractId).toBe(contracts.recoveryManager)
    expect(op.functionName).toBe('open_recovery')
    expect(op.strategy).toBe('source-account')
    expect(op.args).toHaveLength(6)
    const [caller, id, owner, signers, policies, earliest] = op.args
    expect(signers.switch()).toEqual(xdr.ScValType.scvVec())
    expect(Address.fromScVal(caller).toString()).toBe(SIGNER)
    expect(bytesOf(id)).toBe(REQUEST)
    expect(Address.fromScVal(owner).toString()).toBe(NEW_WALLET)
    expect(earliest.u32()).toBe(1_234_567)
    expect(policies.switch()).toEqual(xdr.ScValType.scvMap())
    expect(policies.map()).toEqual([])
  })

  it('makes the new wallet the one and only delegated signer', () => {
    const op = openRecoveryOperation({
      caller: SIGNER,
      requestId: REQUEST,
      newWallet: NEW_WALLET,
      earliestLedger: 1_234_567,
      contracts,
    })

    const signers = op.args[3].vec() ?? []
    expect(signers).toHaveLength(1)
    const [variant, address] = signers[0].vec() ?? []
    expect(variant.sym().toString()).toBe('Delegated')
    expect(Address.fromScVal(address).toString()).toBe(NEW_WALLET)
  })

  it('says, on the confirm step, what a recovery does not move', () => {
    const { summary } = openRecoveryOperation({
      caller: SIGNER,
      requestId: REQUEST,
      newWallet: NEW_WALLET,
      earliestLedger: 1_234_567,
      contracts,
    })

    expect(summary).toContain(NEW_WALLET)
    expect(summary).toMatch(/owner and the only signer/)
    expect(summary).toMatch(
      /policy and recovery admins, the registry creator, the limits, the guardians and the names stay with the treasury creator/
    )
  })

  it('refuses a request id that is not 32 bytes of hex', () => {
    expect(() =>
      cancelRecoveryOperation({ requestId: 'abc', contracts })
    ).toThrow('A recovery request id must be 32 bytes as 64 hex characters.')
  })

  it('approves with the request id and the guardian', () => {
    const op = approveRecoveryOperation({
      requestId: REQUEST,
      guardian: SIGNER,
      newOwner: NEW_WALLET,
      contracts,
    })

    expect(op.contractId).toBe(contracts.recoveryManager)
    expect(op.functionName).toBe('approve_recovery')
    expect(op.strategy).toBe('source-account')
    expect(op.args).toHaveLength(2)
    expect(bytesOf(op.args[0])).toBe(REQUEST)
    expect(Address.fromScVal(op.args[1]).toString()).toBe(SIGNER)
  })

  it.each([
    ['cancel_recovery', cancelRecoveryOperation],
    ['finalize_recovery', finalizeRecoveryOperation],
  ] as const)(
    '%s calls the recovery manager with the request id only',
    (functionName, build) => {
      const op = build({ requestId: REQUEST, newOwner: NEW_WALLET, contracts })

      expect(op.contractId).toBe(contracts.recoveryManager)
      expect(op.functionName).toBe(functionName)
      expect(op.strategy).toBe('source-account')
      expect(op.args).toHaveLength(1)
      expect(bytesOf(op.args[0])).toBe(REQUEST)
    }
  )

  it('applies a finalized recovery on the smart account', () => {
    const op = applyRecoveryOperation({
      requestId: REQUEST,
      newOwner: NEW_WALLET,
      contracts,
    })

    expect(op.contractId).toBe(contracts.smartAccount)
    expect(op.functionName).toBe('apply_recovery')
    expect(op.strategy).toBe('source-account')
    expect(op.args).toHaveLength(1)
    expect(bytesOf(op.args[0])).toBe(REQUEST)
  })

  it('says finalizing does not move the owner yet', () => {
    expect(
      finalizeRecoveryOperation({
        requestId: REQUEST,
        newOwner: NEW_WALLET,
        contracts,
      }).summary
    ).toMatch(/second transaction/i)
  })

  it.each([
    [
      'approve',
      () =>
        approveRecoveryOperation({
          requestId: REQUEST,
          guardian: SIGNER,
          newOwner: NEW_WALLET,
          contracts,
        }),
    ],
    [
      'finalize',
      () =>
        finalizeRecoveryOperation({
          requestId: REQUEST,
          newOwner: NEW_WALLET,
          contracts,
        }),
    ],
    [
      'apply',
      () =>
        applyRecoveryOperation({
          requestId: REQUEST,
          newOwner: NEW_WALLET,
          contracts,
        }),
    ],
  ])('names the full new owner in the %s summary', (_, build) => {
    expect(build().summary).toContain(NEW_WALLET)
  })

  it('gives each recovery write its own id', () => {
    const ids = [
      openRecoveryOperation({
        caller: SIGNER,
        requestId: REQUEST,
        newWallet: NEW_WALLET,
        earliestLedger: 1,
        contracts,
      }),
      approveRecoveryOperation({
        requestId: REQUEST,
        guardian: SIGNER,
        newOwner: NEW_WALLET,
      }),
      cancelRecoveryOperation({ requestId: REQUEST }),
      finalizeRecoveryOperation({ requestId: REQUEST, newOwner: NEW_WALLET }),
      applyRecoveryOperation({ requestId: REQUEST, newOwner: NEW_WALLET }),
    ].map((op) => op.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('cancel_scheduled_payment', () => {
  const INTENT = '0f'.repeat(32)

  it('is a smart account write the wallet authorizes as a signer', () => {
    const op = cancelScheduledPaymentOperation({ intentId: INTENT })

    expect(op.contractId).toBe(STELLAR_CONFIG.contracts.smartAccount)
    expect(op.functionName).toBe('cancel_scheduled_payment')
    expect(op.strategy).toBe('custom-account')
    expect(op.args).toHaveLength(1)
    expect(op.args[0].bytes().toString('hex')).toBe(INTENT)
    expect(op.summary).toMatch(/permanently/)
  })

  it('accepts an id with a 0x prefix and upper-case hex', () => {
    const op = cancelScheduledPaymentOperation({
      intentId: `0x${INTENT.toUpperCase()}`,
    })
    expect(op.args[0].bytes().toString('hex')).toBe(INTENT)
  })

  it('refuses an id that is not 32 bytes', () => {
    expect(() =>
      cancelScheduledPaymentOperation({ intentId: 'ff'.repeat(31) })
    ).toThrow('Intent ID must be 32 bytes encoded as 64 hex characters.')
  })
})

describe('summaries', () => {
  it('states what will change, for the confirmation step', () => {
    expect(bumpVersionOperation({ nextVersion: 2 }).summary).toContain('2')
    expect(
      setOperationAllowedOperation({ operation: 'transfer', allowed: false })
        .summary
    ).toMatch(/turn off/i)
  })
})

describe('depositOperation', () => {
  const TREASURY = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'

  it('transfers on the token contract from the wallet to the treasury', () => {
    const op = depositOperation({
      token: { contractId: ASSET, symbol: 'USDC', decimals: 7 },
      from: SIGNER,
      to: TREASURY,
      amount: 12_500_000n,
    })

    expect(op.contractId).toBe(ASSET)
    expect(op.functionName).toBe('transfer')
    expect(op.strategy).toBe('source-account')
    expect(Address.fromScVal(op.args[0]).toString()).toBe(SIGNER)
    expect(Address.fromScVal(op.args[1]).toString()).toBe(TREASURY)
    expect(scValToNative(op.args[2])).toBe(12_500_000n)
    expect(op.summary).toBe(
      `Send 1.25 USDC from your wallet to treasury ${TREASURY}.`
    )
  })

  it('names a token by its full address when its symbol is unknown', () => {
    const op = depositOperation({
      token: { contractId: ASSET, symbol: ASSET, decimals: 7 },
      from: SIGNER,
      to: TREASURY,
      amount: 12_500_000n,
    })

    expect(op.summary).toBe(
      `Send 1.25 of token ${ASSET} from your wallet to treasury ${TREASURY}.`
    )
  })

  it('refuses an amount that is not positive', () => {
    expect(() =>
      depositOperation({
        token: { contractId: ASSET, symbol: 'USDC', decimals: 7 },
        from: SIGNER,
        to: TREASURY,
        amount: 0n,
      })
    ).toThrow('A deposit must be more than zero.')
  })
})
