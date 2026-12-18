import { describe, expect, it, vi } from 'vitest'

import { DeployedCodeMismatchError } from '@/features/treasury/treasuryRegistryClient'
import { DeployOutcomeUnknownError } from '@/lib/deployAccount'
import { FACTORY_CHANGED } from '@/lib/factoryCheck'
import { supportedTokens } from '@/lib/tokens'

import type { CreateDraft } from './draft'
import { type RunContext, type RunDeps, runAction } from './run-action'
import type { RunnerEvent } from './runner'

const OWNER = 'GOWNER'
const G1 = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
const USDC = supportedTokens()[0].contractId
const CAP = '5000000000'
const DEPLOYED = {
  smartAccountId: 'CSMART',
  policyEngineId: 'CPOLICY',
  intentRegistryId: 'CINTENT',
  recoveryManagerId: 'CRECOVERY',
  transferAdapterId: 'CTRANSFER',
  splitAdapterId: 'CSPLIT',
}

function draft(over: Partial<CreateDraft> = {}): CreateDraft {
  return {
    v: 1,
    owner: OWNER,
    network: 'testnet',
    form: {
      name: 'Ops',
      guardians: [{ name: 'Ana', address: G1 }],
      limits: [],
    },
    ...over,
  }
}

function setup(deps: Partial<RunDeps> = {}, over: Partial<RunContext> = {}) {
  const events: RunnerEvent[] = []
  const storage = { setItem: vi.fn(), removeItem: vi.fn() }
  const full: RunDeps = {
    deployAccount: vi.fn(),
    readDeployResult: vi.fn(),
    registerTreasury: vi.fn(),
    saveTreasuryDetails: vi.fn(),
    ensureRelayerSession: vi.fn(),
    signMessage: vi.fn(),
    checkIsGuardian: vi.fn(),
    loadOperationAllowed: vi.fn(),
    loadAssetRule: vi.fn(),
    loadAssetDecimals: vi.fn(),
    executeWriteOperation: vi.fn(),
    sleep: vi.fn().mockResolvedValue(undefined),
    ...deps,
  }
  const ctx: RunContext = {
    wallet: {
      address: OWNER,
      signAuthEntry: vi.fn(),
      signTransaction: vi.fn(),
    } as unknown as RunContext['wallet'],
    draft: draft(),
    storage,
    key: 'k',
    dispatch: (e) => events.push(e),
    executor: 'GEXEC',
    defaultAsset: 'CASSET',
    tokenSymbols: { [USDC]: 'USDC' },
    deps: full,
    isActive: () => true,
    ...over,
  }
  return { ctx, events, storage, deps: full }
}

const deployedDraft = () => draft({ deployed: { ...DEPLOYED, txHash: 'HASH' } })

const limitDraft = () =>
  draft({
    form: {
      name: 'Ops',
      guardians: [],
      limits: [{ asset: USDC, maxSingleTransfer: CAP }],
    },
    deployed: { ...DEPLOYED, txHash: 'HASH' },
  })

describe('open-session', () => {
  it('signs in as the wallet and succeeds', async () => {
    const { ctx, deps } = setup({
      ensureRelayerSession: vi.fn().mockResolvedValue({}),
    })
    const event = await runAction({ kind: 'open-session' }, ctx)
    expect(event).toEqual({ type: 'succeeded', id: 'session' })
    expect(deps.ensureRelayerSession).toHaveBeenCalledWith(
      OWNER,
      expect.any(Function)
    )
  })

  it('fails with the error text', async () => {
    const { ctx } = setup({
      ensureRelayerSession: vi.fn().mockRejectedValue(new Error('refused')),
    })
    expect(await runAction({ kind: 'open-session' }, ctx)).toEqual({
      type: 'failed',
      id: 'session',
      error: 'refused',
    })
  })
})

describe('deploy', () => {
  it('stores the hash before dispatching submitting, then succeeds', async () => {
    const order: string[] = []
    const deployAccount = vi.fn(
      async (
        _w: unknown,
        opts: {
          onSubmitting?: (s: { txHash: string; submittedAt: number }) => void
        }
      ) => {
        opts.onSubmitting?.({ txHash: 'HASH', submittedAt: 7 })
        return {
          receipt: { hash: 'HASH', status: 'SUCCESS' },
          deployed: DEPLOYED,
        }
      }
    )
    const { ctx, storage } = setup({
      deployAccount: deployAccount as unknown as RunDeps['deployAccount'],
    })
    storage.setItem.mockImplementation(() => order.push('write'))
    ctx.dispatch = (e) => order.push(e.type)
    const event = await runAction({ kind: 'deploy' }, ctx)
    expect(order).toEqual(['write', 'submitting'])
    const stored = JSON.parse(storage.setItem.mock.calls[0][1] as string)
    expect(stored.deploy).toEqual({ txHash: 'HASH', submittedAt: 7 })
    expect(stored.form.name).toBe('Ops')
    expect(deployAccount).toHaveBeenCalledWith(
      ctx.wallet,
      expect.objectContaining({ guardianThreshold: 1 })
    )
    expect(event).toEqual({
      type: 'succeeded',
      id: 'deploy',
      deployed: { ...DEPLOYED, txHash: 'HASH' },
    })
  })

  it('maps an unknown outcome to outcome-unknown with the error hash', async () => {
    const { ctx } = setup({
      deployAccount: vi
        .fn()
        .mockRejectedValue(new DeployOutcomeUnknownError('H9')),
    })
    const event = await runAction({ kind: 'deploy' }, ctx)
    expect(event).toMatchObject({ type: 'outcome-unknown', txHash: 'H9' })
  })

  it('fails and submits nothing when the draft cannot be stored', async () => {
    const submit = vi.fn()
    const deployAccount = vi.fn(
      async (
        _w: unknown,
        opts: {
          onSubmitting?: (s: { txHash: string; submittedAt: number }) => void
        }
      ) => {
        opts.onSubmitting?.({ txHash: 'HASH', submittedAt: 1 })
        submit()
        return { receipt: { hash: 'HASH' }, deployed: DEPLOYED }
      }
    )
    const { ctx, events, storage } = setup({
      deployAccount: deployAccount as unknown as RunDeps['deployAccount'],
    })
    storage.setItem.mockImplementation(() => {
      throw new Error('quota')
    })
    const event = await runAction({ kind: 'deploy' }, ctx)
    expect(submit).not.toHaveBeenCalled()
    expect(events).toEqual([])
    expect(event).toEqual({ type: 'failed', id: 'deploy', error: 'quota' })
  })

  it('stops when the factory changed', async () => {
    const { ctx } = setup({
      deployAccount: vi
        .fn()
        .mockRejectedValue(new Error(`${FACTORY_CHANGED} the hashes differ.`)),
    })
    expect(await runAction({ kind: 'deploy' }, ctx)).toEqual({
      type: 'stopped',
      reason: 'factory-changed',
    })
  })

  it('fails on any other error', async () => {
    const { ctx } = setup({
      deployAccount: vi.fn().mockRejectedValue(new Error('User declined')),
    })
    expect(await runAction({ kind: 'deploy' }, ctx)).toEqual({
      type: 'failed',
      id: 'deploy',
      error: 'User declined',
    })
  })
})

describe('check-deploy', () => {
  const action = { kind: 'check-deploy', txHash: 'H', submittedAt: 5 } as const

  it('waits and reads again while unknown, then succeeds', async () => {
    const readDeployResult = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'unknown' })
      .mockResolvedValueOnce({ kind: 'unknown' })
      .mockResolvedValueOnce({ kind: 'success', deployed: DEPLOYED })
    const { ctx, deps } = setup({ readDeployResult })
    const event = await runAction(action, ctx)
    expect(readDeployResult).toHaveBeenCalledTimes(3)
    expect(readDeployResult).toHaveBeenCalledWith('H', 5)
    expect(deps.sleep).toHaveBeenCalledTimes(2)
    expect(deps.sleep).toHaveBeenCalledWith(5000)
    expect(event).toEqual({
      type: 'succeeded',
      id: 'deploy',
      deployed: { ...DEPLOYED, txHash: 'H' },
    })
  })

  it.each(['failed', 'expired'])(
    '%s means nothing was deployed',
    async (kind) => {
      const { ctx } = setup({
        readDeployResult: vi.fn().mockResolvedValue({ kind }),
      })
      expect(await runAction(action, ctx)).toEqual({ type: 'expired' })
    }
  )

  it('stops when the network cannot say whether it landed', async () => {
    const { ctx } = setup({
      readDeployResult: vi.fn().mockResolvedValue({ kind: 'unverifiable' }),
    })
    expect(await runAction(action, ctx)).toEqual({
      type: 'stopped',
      reason: 'unverifiable',
    })
  })

  it('fails (keeping the hash) when the read throws', async () => {
    const { ctx } = setup({
      readDeployResult: vi.fn().mockRejectedValue(new Error('rpc down')),
    })
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id: 'deploy',
      error: 'rpc down',
    })
  })

  it('stops looping once the component is gone', async () => {
    let active = true
    const readDeployResult = vi.fn().mockResolvedValue({ kind: 'unknown' })
    const { ctx } = setup(
      {
        readDeployResult,
        sleep: vi.fn(async () => {
          active = false
        }),
      },
      { isActive: () => active }
    )
    await runAction(action, ctx)
    expect(readDeployResult).toHaveBeenCalledTimes(1)
  })
})

describe('register', () => {
  it('registers the deployed contracts', async () => {
    const registerTreasury = vi.fn().mockResolvedValue({})
    const { ctx } = setup({ registerTreasury }, { draft: deployedDraft() })
    expect(await runAction({ kind: 'register' }, ctx)).toEqual({
      type: 'succeeded',
      id: 'register',
    })
    expect(registerTreasury).toHaveBeenCalledWith({
      ...DEPLOYED,
      ownerAddress: OWNER,
      executorAddress: 'GEXEC',
      deployTxHash: 'HASH',
    })
  })

  it('stops on a code mismatch', async () => {
    const { ctx } = setup(
      {
        registerTreasury: vi
          .fn()
          .mockRejectedValue(new DeployedCodeMismatchError('x')),
      },
      { draft: deployedDraft() }
    )
    expect(await runAction({ kind: 'register' }, ctx)).toEqual({
      type: 'stopped',
      reason: 'code-mismatch',
    })
  })

  it('fails on other errors', async () => {
    const { ctx } = setup(
      { registerTreasury: vi.fn().mockRejectedValue(new Error('503')) },
      { draft: deployedDraft() }
    )
    expect(await runAction({ kind: 'register' }, ctx)).toEqual({
      type: 'failed',
      id: 'register',
      error: '503',
    })
  })
})

describe('save-details', () => {
  it('saves name and guardians, then clears the draft', async () => {
    const saveTreasuryDetails = vi.fn().mockResolvedValue(undefined)
    const { ctx, storage } = setup(
      { saveTreasuryDetails },
      { draft: deployedDraft() }
    )
    expect(await runAction({ kind: 'save-details' }, ctx)).toEqual({
      type: 'succeeded',
      id: 'details',
    })
    expect(saveTreasuryDetails).toHaveBeenCalledWith('CSMART', {
      name: 'Ops',
      guardians: [{ name: 'Ana', address: G1 }],
    })
    expect(storage.removeItem).toHaveBeenCalledWith('k')
  })

  it('sends no payment limit to the details API', async () => {
    const saveTreasuryDetails = vi.fn().mockResolvedValue(undefined)
    const { ctx } = setup({ saveTreasuryDetails }, { draft: limitDraft() })
    await runAction({ kind: 'save-details' }, ctx)
    expect(saveTreasuryDetails).toHaveBeenCalledWith('CSMART', {
      name: 'Ops',
      guardians: [],
    })
  })

  it('keeps the draft when saving fails', async () => {
    const { ctx, storage } = setup(
      { saveTreasuryDetails: vi.fn().mockRejectedValue(new Error('nope')) },
      { draft: deployedDraft() }
    )
    expect(await runAction({ kind: 'save-details' }, ctx)).toEqual({
      type: 'failed',
      id: 'details',
      error: 'nope',
    })
    expect(storage.removeItem).not.toHaveBeenCalled()
  })
})

describe('add-guardian', () => {
  const action = { kind: 'add-guardian', address: G1 } as const

  it('skips the wallet when the guardian is already on chain', async () => {
    const executeWriteOperation = vi.fn()
    const { ctx, deps } = setup(
      {
        checkIsGuardian: vi.fn().mockResolvedValue(true),
        executeWriteOperation,
      },
      { draft: deployedDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({
      type: 'succeeded',
      id: `guardian:${G1}`,
    })
    expect(executeWriteOperation).not.toHaveBeenCalled()
    expect(deps.checkIsGuardian).toHaveBeenCalledWith(
      OWNER,
      G1,
      expect.objectContaining({ recoveryManager: 'CRECOVERY' })
    )
  })

  it('adds the guardian and succeeds on SUCCESS', async () => {
    const executeWriteOperation = vi
      .fn()
      .mockResolvedValue({ hash: 'T', status: 'SUCCESS' })
    const { ctx } = setup(
      {
        checkIsGuardian: vi.fn().mockResolvedValue(false),
        executeWriteOperation,
      },
      { draft: deployedDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({
      type: 'succeeded',
      id: `guardian:${G1}`,
    })
    const [op] = executeWriteOperation.mock.calls[0]
    expect(op.functionName).toBe('add_guardian')
    expect(op.contractId).toBe('CRECOVERY')
  })

  it('reports PENDING as still confirming', async () => {
    const { ctx } = setup(
      {
        checkIsGuardian: vi.fn().mockResolvedValue(false),
        executeWriteOperation: vi
          .fn()
          .mockResolvedValue({ hash: 'T', status: 'PENDING' }),
      },
      { draft: deployedDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id: `guardian:${G1}`,
      error: 'Still confirming on the network. Retry checks it again.',
    })
  })

  it('fails on FAILED and on a throw', async () => {
    const failed = setup(
      {
        checkIsGuardian: vi.fn().mockResolvedValue(false),
        executeWriteOperation: vi
          .fn()
          .mockResolvedValue({ hash: 'T', status: 'FAILED' }),
      },
      { draft: deployedDraft() }
    )
    expect(await runAction(action, failed.ctx)).toMatchObject({
      type: 'failed',
      id: `guardian:${G1}`,
    })
    const thrown = setup(
      {
        checkIsGuardian: vi.fn().mockResolvedValue(false),
        executeWriteOperation: vi.fn().mockRejectedValue(new Error('declined')),
      },
      { draft: deployedDraft() }
    )
    expect(await runAction(action, thrown.ctx)).toEqual({
      type: 'failed',
      id: `guardian:${G1}`,
      error: 'declined',
    })
  })
})

describe('allow-operation', () => {
  const action = { kind: 'allow-operation', operation: 'split' } as const
  const id = 'operation:split'

  it('skips the wallet when the operation is already allowed on the ledger', async () => {
    const executeWriteOperation = vi.fn()
    const { ctx, deps } = setup(
      {
        loadOperationAllowed: vi.fn().mockResolvedValue(true),
        executeWriteOperation,
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({ type: 'succeeded', id })
    expect(executeWriteOperation).not.toHaveBeenCalled()
    expect(deps.loadOperationAllowed).toHaveBeenCalledWith('CPOLICY', 'split')
  })

  it('allows the operation on the new policy engine and succeeds on SUCCESS', async () => {
    const executeWriteOperation = vi
      .fn()
      .mockResolvedValue({ hash: 'T', status: 'SUCCESS' })
    const { ctx } = setup(
      {
        loadOperationAllowed: vi.fn().mockResolvedValue(false),
        executeWriteOperation,
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({ type: 'succeeded', id })
    expect(executeWriteOperation).toHaveBeenCalledTimes(1)
    const [op, wallet, contracts] = executeWriteOperation.mock.calls[0]
    expect(op.id).toBe('set-operation:split')
    expect(op.functionName).toBe('set_operation_allowed')
    expect(op.contractId).toBe('CPOLICY')
    expect(op.summary).toBe('Enable the split operation.')
    expect(wallet).toBe(ctx.wallet)
    expect(contracts.policyEngine).toBe('CPOLICY')
  })

  it('fails without a prompt when the ledger cannot be read', async () => {
    const executeWriteOperation = vi.fn()
    const { ctx } = setup(
      {
        loadOperationAllowed: vi.fn().mockRejectedValue(new Error('rpc down')),
        executeWriteOperation,
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id,
      error: 'rpc down',
    })
    expect(executeWriteOperation).not.toHaveBeenCalled()
  })

  it('reports PENDING as still confirming', async () => {
    const { ctx } = setup(
      {
        loadOperationAllowed: vi.fn().mockResolvedValue(false),
        executeWriteOperation: vi
          .fn()
          .mockResolvedValue({ hash: 'T', status: 'PENDING' }),
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id,
      error: 'Still confirming on the network. Retry checks it again.',
    })
  })

  it('fails with the status of a transaction that did not succeed', async () => {
    const { ctx } = setup(
      {
        loadOperationAllowed: vi.fn().mockResolvedValue(false),
        executeWriteOperation: vi
          .fn()
          .mockResolvedValue({ hash: 'T', status: 'FAILED' }),
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id,
      error: 'The transaction did not succeed (status: FAILED).',
    })
  })

  it('fails with the wallet error when the approval is declined', async () => {
    const { ctx } = setup(
      {
        loadOperationAllowed: vi.fn().mockResolvedValue(false),
        executeWriteOperation: vi.fn().mockRejectedValue(new Error('declined')),
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id,
      error: 'declined',
    })
  })

  it('reads and signs nothing before the treasury is deployed', async () => {
    const { ctx, deps } = setup()
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id,
      error: 'The deployed treasury is unknown.',
    })
    expect(deps.loadOperationAllowed).not.toHaveBeenCalled()
    expect(deps.executeWriteOperation).not.toHaveBeenCalled()
  })
})

describe('set-limit', () => {
  const action = { kind: 'set-limit', asset: USDC } as const
  const id = `limit:${USDC}`
  const sent = () => vi.fn().mockResolvedValue({ hash: 'T', status: 'SUCCESS' })

  it('skips the wallet when the same limit is already on the ledger', async () => {
    const executeWriteOperation = vi.fn()
    const { ctx, deps } = setup(
      {
        loadAssetRule: vi.fn().mockResolvedValue({
          enabled: true,
          maxSingleTransfer: BigInt(CAP),
        }),
        executeWriteOperation,
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({ type: 'succeeded', id })
    expect(executeWriteOperation).not.toHaveBeenCalled()
    expect(deps.loadAssetRule).toHaveBeenCalledWith('CPOLICY', USDC)
  })

  it('sets the limit of the form, stated in the token unit, when there is no rule', async () => {
    const executeWriteOperation = sent()
    const { ctx, deps } = setup(
      {
        loadAssetRule: vi.fn().mockResolvedValue(null),
        loadAssetDecimals: vi.fn().mockResolvedValue(7),
        executeWriteOperation,
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({ type: 'succeeded', id })
    expect(deps.loadAssetDecimals).toHaveBeenCalledWith(USDC)
    expect(executeWriteOperation).toHaveBeenCalledTimes(1)
    const [op, wallet, contracts] = executeWriteOperation.mock.calls[0]
    expect(op.id).toBe(`set-asset-rule:${USDC}`)
    expect(op.functionName).toBe('set_asset_rule')
    expect(op.contractId).toBe('CPOLICY')
    expect(op.summary).toBe(
      `Enable ${USDC} with a single-transfer cap of 500 USDC (5000000000 units).`
    )
    expect(wallet).toBe(ctx.wallet)
    expect(contracts.policyEngine).toBe('CPOLICY')
  })

  it('prompts when the ledger holds another limit', async () => {
    const executeWriteOperation = sent()
    const { ctx } = setup(
      {
        loadAssetRule: vi.fn().mockResolvedValue({
          enabled: true,
          maxSingleTransfer: BigInt(CAP) + 1n,
        }),
        loadAssetDecimals: vi.fn().mockResolvedValue(7),
        executeWriteOperation,
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({ type: 'succeeded', id })
    expect(executeWriteOperation).toHaveBeenCalledTimes(1)
  })

  it('prompts when the ledger holds the same limit on a disabled rule', async () => {
    const executeWriteOperation = sent()
    const { ctx } = setup(
      {
        loadAssetRule: vi.fn().mockResolvedValue({
          enabled: false,
          maxSingleTransfer: BigInt(CAP),
        }),
        loadAssetDecimals: vi.fn().mockResolvedValue(7),
        executeWriteOperation,
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({ type: 'succeeded', id })
    expect(executeWriteOperation).toHaveBeenCalledTimes(1)
  })

  it('fails without a prompt when the rule cannot be read', async () => {
    const executeWriteOperation = vi.fn()
    const { ctx } = setup(
      {
        loadAssetRule: vi.fn().mockRejectedValue(new Error('rpc down')),
        executeWriteOperation,
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id,
      error: 'rpc down',
    })
    expect(executeWriteOperation).not.toHaveBeenCalled()
  })

  it('fails without a prompt when the token decimals cannot be read', async () => {
    const executeWriteOperation = vi.fn()
    const { ctx } = setup(
      {
        loadAssetRule: vi.fn().mockResolvedValue(null),
        loadAssetDecimals: vi.fn().mockRejectedValue(new Error('no decimals')),
        executeWriteOperation,
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id,
      error: 'no decimals',
    })
    expect(executeWriteOperation).not.toHaveBeenCalled()
  })

  it('reads and signs nothing for a token the form holds no limit for', async () => {
    const { ctx, deps } = setup({}, { draft: deployedDraft() })
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id,
      error: 'The form holds no limit for this token.',
    })
    expect(deps.loadAssetRule).not.toHaveBeenCalled()
    expect(deps.executeWriteOperation).not.toHaveBeenCalled()
  })

  it('reports PENDING as still confirming', async () => {
    const { ctx } = setup(
      {
        loadAssetRule: vi.fn().mockResolvedValue(null),
        loadAssetDecimals: vi.fn().mockResolvedValue(7),
        executeWriteOperation: vi
          .fn()
          .mockResolvedValue({ hash: 'T', status: 'PENDING' }),
      },
      { draft: limitDraft() }
    )
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id,
      error: 'Still confirming on the network. Retry checks it again.',
    })
  })

  it('reads and signs nothing before the treasury is deployed', async () => {
    const { ctx, deps } = setup(
      {},
      { draft: { ...limitDraft(), deployed: undefined } }
    )
    expect(await runAction(action, ctx)).toEqual({
      type: 'failed',
      id,
      error: 'The deployed treasury is unknown.',
    })
    expect(deps.loadAssetRule).not.toHaveBeenCalled()
    expect(deps.executeWriteOperation).not.toHaveBeenCalled()
  })
})
