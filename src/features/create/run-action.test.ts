import { describe, expect, it, vi } from 'vitest'

import { DeployedCodeMismatchError } from '@/features/treasury/treasuryRegistryClient'
import { DeployOutcomeUnknownError } from '@/lib/deployAccount'
import { FACTORY_CHANGED } from '@/lib/factoryCheck'

import type { CreateDraft } from './draft'
import { type RunContext, type RunDeps, runAction } from './run-action'
import type { RunnerEvent } from './runner'

const OWNER = 'GOWNER'
const G1 = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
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
    form: { name: 'Ops', guardians: [{ name: 'Ana', address: G1 }] },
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
    deps: full,
    isActive: () => true,
    ...over,
  }
  return { ctx, events, storage, deps: full }
}

const deployedDraft = () => draft({ deployed: { ...DEPLOYED, txHash: 'HASH' } })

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
