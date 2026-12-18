import type { ensureRelayerSession } from '@/features/treasury/relayer-client'
import type {
  registerTreasury,
  saveTreasuryDetails,
} from '@/features/treasury/treasuryRegistryClient'
import { DeployedCodeMismatchError } from '@/features/treasury/treasuryRegistryClient'
import type { deployAccount, readDeployResult } from '@/lib/deployAccount'
import { DeployOutcomeUnknownError } from '@/lib/deployAccount'
import { errorMessage } from '@/lib/errorMessage'
import { FACTORY_CHANGED } from '@/lib/factoryCheck'
import { guardianThreshold } from '@/lib/guardians'
import type { PolicyOperation } from '@/lib/operationRule'
import type {
  checkIsGuardian,
  loadAssetDecimals,
  loadAssetRule,
  loadOperationAllowed,
} from '@/lib/stellarClient'
import { toContractSet } from '@/lib/treasuryRegistry/types'
import {
  type WriteOperation,
  addGuardianOperation,
  setAssetRuleOperation,
  setOperationAllowedOperation,
} from '@/lib/treasuryWrites'
import type { signMessage } from '@/lib/wallet'
import type { executeWriteOperation } from '@/lib/writeAuth'
import type { WalletSigning } from '@/types'

import { type CreateDraft, clearDraft, writeDraft } from './draft'
import type { RunnerAction, RunnerEvent, RunnerTaskId } from './runner'

/**
 * Performs one runner action and returns the final event for the reducer.
 * Everything that touches the network, the wallet or storage is injected, so
 * the mapping from outcomes to events is tested without any of them.
 *
 * The one intermediate event, `submitting`, goes through `ctx.dispatch`.
 */

export type RunDeps = {
  deployAccount: typeof deployAccount
  readDeployResult: typeof readDeployResult
  registerTreasury: typeof registerTreasury
  saveTreasuryDetails: typeof saveTreasuryDetails
  ensureRelayerSession: typeof ensureRelayerSession
  signMessage: typeof signMessage
  checkIsGuardian: typeof checkIsGuardian
  loadOperationAllowed: typeof loadOperationAllowed
  loadAssetRule: typeof loadAssetRule
  loadAssetDecimals: typeof loadAssetDecimals
  executeWriteOperation: typeof executeWriteOperation
  sleep: (ms: number) => Promise<void>
}

export type RunContext = {
  wallet: WalletSigning
  /** The current draft: the form plus the deploy hash / result so far. */
  draft: CreateDraft
  storage: Pick<Storage, 'setItem' | 'removeItem'>
  key: string
  dispatch: (event: RunnerEvent) => void
  /** Executor address registered with the treasury. */
  executor: string
  defaultAsset: string
  /** Symbol of each supported token by contract id, to state a limit in. */
  tokenSymbols: Record<string, string>
  deps: RunDeps
  /** False once the component is gone: stops the wait loop. */
  isActive: () => boolean
}

/** Pause between reads of a deploy that is still unknown. */
export const RECHECK_INTERVAL_MS = 5_000

/** A write whose transaction is not final yet: Retry reads the ledger first. */
export const WRITE_PENDING_MESSAGE =
  'Still confirming on the network. Retry checks it again.'

function isFactoryChanged(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith(FACTORY_CHANGED)
}

function failed(id: RunnerTaskId, error: unknown): RunnerEvent {
  return { type: 'failed', id, error: errorMessage(error) }
}

export async function runAction(
  action: RunnerAction,
  ctx: RunContext
): Promise<RunnerEvent> {
  switch (action.kind) {
    case 'open-session':
      return openSession(ctx)
    case 'deploy':
      return deploy(ctx)
    case 'check-deploy':
      return checkDeploy(action, ctx)
    case 'register':
      return register(ctx)
    case 'save-details':
      return saveDetails(ctx)
    case 'add-guardian':
      return addGuardian(action.address, ctx)
    case 'allow-operation':
      return allowOperation(action.operation, ctx)
    case 'set-limit':
      return setLimit(action.asset, ctx)
    case 'finished':
      throw new Error('There is nothing left to run.')
  }
}

async function openSession(ctx: RunContext): Promise<RunnerEvent> {
  const { address } = ctx.wallet
  try {
    await ctx.deps.ensureRelayerSession(address, (message) =>
      ctx.deps.signMessage(message, address)
    )
    return { type: 'succeeded', id: 'session' }
  } catch (error) {
    return failed('session', error)
  }
}

async function deploy(ctx: RunContext): Promise<RunnerEvent> {
  try {
    const result = await ctx.deps.deployAccount(ctx.wallet, {
      guardianThreshold: guardianThreshold(ctx.draft.form.guardians.length),
      onSubmitting: ({ txHash, submittedAt }) => {
        // The hash is on disk before it is in state, and both come before
        // the transaction is sent. A throw here aborts the deploy.
        writeDraft(ctx.storage, ctx.key, {
          ...ctx.draft,
          deploy: { txHash, submittedAt },
        })
        ctx.dispatch({ type: 'submitting', txHash, submittedAt })
      },
    })
    return {
      type: 'succeeded',
      id: 'deploy',
      deployed: { ...result.deployed, txHash: result.receipt.hash },
    }
  } catch (error) {
    if (error instanceof DeployOutcomeUnknownError) {
      return {
        type: 'outcome-unknown',
        txHash: error.txHash,
        submittedAt: Date.now(),
      }
    }
    if (isFactoryChanged(error)) {
      return { type: 'stopped', reason: 'factory-changed' }
    }
    return failed('deploy', error)
  }
}

async function checkDeploy(
  action: Extract<RunnerAction, { kind: 'check-deploy' }>,
  ctx: RunContext
): Promise<RunnerEvent> {
  try {
    for (;;) {
      const reading = await ctx.deps.readDeployResult(
        action.txHash,
        action.submittedAt
      )
      if (reading.kind === 'success') {
        return {
          type: 'succeeded',
          id: 'deploy',
          deployed: { ...reading.deployed, txHash: action.txHash },
        }
      }
      // The RPC no longer reports on it: it may have landed. Never retry.
      if (reading.kind === 'unverifiable') {
        return { type: 'stopped', reason: 'unverifiable' }
      }
      // Failed on chain, or past the inclusion window: nothing was deployed.
      if (reading.kind !== 'unknown') return { type: 'expired' }
      await ctx.deps.sleep(RECHECK_INTERVAL_MS)
      // Unmounted while waiting: the result would be ignored anyway.
      if (!ctx.isActive()) return failed('deploy', 'Stopped checking.')
    }
  } catch (error) {
    // The hash stays; Retry checks it again.
    return failed('deploy', error)
  }
}

async function register(ctx: RunContext): Promise<RunnerEvent> {
  const deployed = ctx.draft.deployed
  if (!deployed) return failed('register', 'The deployed treasury is unknown.')
  try {
    await ctx.deps.registerTreasury({
      smartAccountId: deployed.smartAccountId,
      policyEngineId: deployed.policyEngineId,
      intentRegistryId: deployed.intentRegistryId,
      recoveryManagerId: deployed.recoveryManagerId,
      transferAdapterId: deployed.transferAdapterId,
      splitAdapterId: deployed.splitAdapterId,
      ownerAddress: ctx.wallet.address,
      executorAddress: ctx.executor,
      deployTxHash: deployed.txHash,
    })
    return { type: 'succeeded', id: 'register' }
  } catch (error) {
    if (error instanceof DeployedCodeMismatchError) {
      return { type: 'stopped', reason: 'code-mismatch' }
    }
    return failed('register', error)
  }
}

async function saveDetails(ctx: RunContext): Promise<RunnerEvent> {
  const deployed = ctx.draft.deployed
  if (!deployed) return failed('details', 'The deployed treasury is unknown.')
  try {
    await ctx.deps.saveTreasuryDetails(deployed.smartAccountId, {
      name: ctx.draft.form.name,
      guardians: ctx.draft.form.guardians,
    })
  } catch (error) {
    return failed('details', error)
  }
  // Saved: the database knows the guardians still to add, so the draft is
  // done. A failed removal is harmless and must not undo the save.
  try {
    clearDraft(ctx.storage, ctx.key)
  } catch {
    // ignore
  }
  return { type: 'succeeded', id: 'details' }
}

/** The new treasury's contracts, as the write pipeline takes them. */
function deployedContracts(
  deployed: NonNullable<CreateDraft['deployed']>,
  ctx: RunContext
) {
  return toContractSet(
    {
      ...deployed,
      ownerAddress: ctx.wallet.address,
      executorAddress: ctx.executor,
      deployTxHash: deployed.txHash,
      createdAt: '',
    },
    ctx.defaultAsset
  )
}

/**
 * One write on the new treasury, after its creation. `alreadyDone` reads the
 * ledger first: a retried write whose first transaction landed late must not
 * prompt again, and a read that fails is a failed row with Retry, never a
 * prompt on an unknown state. `build` may read too (a token's decimals);
 * nothing is signed unless both succeed.
 */
async function writeOnce(
  id: Exclude<RunnerTaskId, 'deploy'>,
  ctx: RunContext,
  alreadyDone: (
    contracts: ReturnType<typeof deployedContracts>
  ) => Promise<boolean>,
  build: (
    contracts: ReturnType<typeof deployedContracts>
  ) => WriteOperation | Promise<WriteOperation>
): Promise<RunnerEvent> {
  const deployed = ctx.draft.deployed
  if (!deployed) return failed(id, 'The deployed treasury is unknown.')
  const contracts = deployedContracts(deployed, ctx)
  try {
    if (await alreadyDone(contracts)) return { type: 'succeeded', id }
    const receipt = await ctx.deps.executeWriteOperation(
      await build(contracts),
      ctx.wallet,
      contracts
    )
    if (receipt.status === 'SUCCESS') return { type: 'succeeded', id }
    if (receipt.status === 'PENDING') return failed(id, WRITE_PENDING_MESSAGE)
    return failed(
      id,
      `The transaction did not succeed (status: ${receipt.status}).`
    )
  } catch (error) {
    return failed(id, error)
  }
}

function addGuardian(guardian: string, ctx: RunContext): Promise<RunnerEvent> {
  return writeOnce(
    `guardian:${guardian}`,
    ctx,
    (contracts) =>
      ctx.deps.checkIsGuardian(ctx.wallet.address, guardian, contracts),
    (contracts) => addGuardianOperation({ guardian, contracts })
  )
}

function allowOperation(
  operation: PolicyOperation,
  ctx: RunContext
): Promise<RunnerEvent> {
  return writeOnce(
    `operation:${operation}`,
    ctx,
    (contracts) =>
      ctx.deps.loadOperationAllowed(contracts.policyEngine, operation),
    (contracts) =>
      setOperationAllowedOperation({ allowed: true, operation, contracts })
  )
}

async function setLimit(asset: string, ctx: RunContext): Promise<RunnerEvent> {
  const id = `limit:${asset}` as const
  if (!ctx.draft.deployed) {
    return failed(id, 'The deployed treasury is unknown.')
  }
  const limit = ctx.draft.form.limits.find((row) => row.asset === asset)
  if (!limit) return failed(id, 'The form holds no limit for this token.')
  return writeOnce(
    id,
    ctx,
    async (contracts) => {
      const rule = await ctx.deps.loadAssetRule(contracts.policyEngine, asset)
      // Only the very limit of the form counts as done: another cap, or the
      // same cap on a disabled rule, still needs the write.
      return (
        rule !== null &&
        rule.enabled &&
        rule.maxSingleTransfer === BigInt(limit.maxSingleTransfer)
      )
    },
    async (contracts) =>
      setAssetRuleOperation({
        asset,
        enabled: true,
        maxSingleTransfer: limit.maxSingleTransfer,
        unit: {
          decimals: await ctx.deps.loadAssetDecimals(asset),
          symbol: ctx.tokenSymbols[asset] ?? asset,
        },
        contracts,
      })
  )
}
