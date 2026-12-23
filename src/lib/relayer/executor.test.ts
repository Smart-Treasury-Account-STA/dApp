import { Keypair } from '@stellar/stellar-sdk'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  childPastGrace,
  plannedReleaseAt,
  recordRelayerOutcome,
} from '@/lib/payments/relayerRecords'
import { sendRelayerAlert } from '@/lib/relayer/alerts'
import {
  blockCancelledRelayerJob,
  enqueueRelayerJob,
  executeRelayerJob,
  executeRelayerJobById,
  readQueueableScheduledIntent,
  runDueRelayerJobs,
} from '@/lib/relayer/executor'
import { readExecutorBalanceXlm } from '@/lib/relayer/executorBalance'
import { EXECUTING_LEASE_MS } from '@/lib/relayer/jobStatus'
import { RelayerConfigError } from '@/lib/relayer/limits'
import { isQueueRefusal } from '@/lib/relayer/queueRefusal'
import { readIntentRegistryExecutor } from '@/lib/relayer/registryExecutor'
import { dueLedgerFor } from '@/lib/relayer/schedule'
import {
  countActiveRelayerJobsForTreasury,
  createRelayerJob,
  getRelayerJob,
  listActiveRelayerJobs,
  tryUpdateRelayerJob,
  updateRelayerJob,
} from '@/lib/relayer/store'
import type { RelayerJobRecord } from '@/lib/relayer/types'
import { getTreasury } from '@/lib/treasuryRegistry/store'

const serverMethods = vi.hoisted(() => ({
  getLatestLedger: vi.fn(),
  getAccount: vi.fn(),
  sendTransaction: vi.fn(),
  getTransaction: vi.fn(),
  getFeeStats: vi.fn(),
}))

const EXECUTOR_PUBLIC_KEY =
  'GEXECUTOR00000000000000000000000000000000000000000000'

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  // `Networks` comes from the real module rather than a stub: `@/config`
  // resolves the deployment's network from its passphrase, and a fabricated
  // enum here would let this test pass against values the SDK does not use.
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>()
  return {
    Networks: actual.Networks,
    BASE_FEE: '100',
    Contract: vi.fn().mockImplementation(function () {
      return {
        call: vi.fn((method: string, ...args: unknown[]) => ({ method, args })),
      }
    }),
    Keypair: {
      fromSecret: vi.fn(() => ({ publicKey: () => EXECUTOR_PUBLIC_KEY })),
    },
    Operation: {
      invokeContractFunction: vi.fn((opts: unknown) => ({
        __op: 'invokeContractFunction',
        ...(opts as object),
      })),
    },
    TransactionBuilder: vi.fn().mockImplementation(function () {
      const builder: Record<string, unknown> = {}
      builder.addOperation = vi.fn(() => builder)
      builder.setTimeout = vi.fn(() => builder)
      builder.build = vi.fn(() => ({ __tx: true }))
      return builder
    }),
    nativeToScVal: vi.fn((value: unknown) => ({ __native: value })),
    scValToNative: vi.fn((value: unknown) =>
      value && typeof value === 'object' && '__native' in value
        ? (value as { __native: unknown }).__native
        : value
    ),
    xdr: {
      ScVal: {
        scvBytes: vi.fn((bytes: Uint8Array) => ({ __bytes: bytes })),
        scvVoid: vi.fn(() => ({ __void: true })),
      },
    },
    StrKey: {
      isValidContract: vi.fn(() => true),
      isValidEd25519PublicKey: vi.fn(() => true),
    },
    rpc: {
      Server: vi.fn().mockImplementation(function () {
        return serverMethods
      }),
    },
  }
})

vi.mock('@/lib/relayer/store', () => ({
  countActiveRelayerJobsForTreasury: vi.fn(),
  createRelayerJob: vi.fn(),
  getRelayerJob: vi.fn(),
  listActiveRelayerJobs: vi.fn(),
  tryUpdateRelayerJob: vi.fn(),
  updateRelayerJob: vi.fn(),
}))

vi.mock('@/lib/relayer/registryExecutor', () => ({
  readIntentRegistryExecutor: vi.fn(),
}))
const readIntentRegistryExecutorMock = vi.mocked(readIntentRegistryExecutor)
vi.mock('@/lib/relayer/executorBalance', () => ({
  readExecutorBalanceXlm: vi.fn(),
}))
vi.mock('@/lib/relayer/alerts', () => ({ sendRelayerAlert: vi.fn() }))
// The payment records observe the relayer; their own suite covers what they
// write. Here: what the executor tells them, and that a hold is honoured.
vi.mock('@/lib/payments/relayerRecords', () => ({
  childPastGrace: vi.fn(),
  plannedReleaseAt: vi.fn(),
  recordRelayerOutcome: vi.fn(),
}))
const childPastGraceMock = vi.mocked(childPastGrace)
const plannedReleaseAtMock = vi.mocked(plannedReleaseAt)
const recordRelayerOutcomeMock = vi.mocked(recordRelayerOutcome)
const readExecutorBalanceMock = vi.mocked(readExecutorBalanceXlm)
const sendRelayerAlertMock = vi.mocked(sendRelayerAlert)
const countActiveJobsMock = vi.mocked(countActiveRelayerJobsForTreasury)
const createRelayerJobMock = vi.mocked(createRelayerJob)

// The chain reads and the executor transaction are the SDK's; the executor
// only decides what to do with their results. Mocked at that boundary.
const sdkMocks = vi.hoisted(() => ({
  findEvent: vi.fn(),
  readScheduledIntent: vi.fn(),
  isChildExecuted: vi.fn(),
  prepareRelayerExecution: vi.fn(),
}))
vi.mock('sta-sdk', () => ({
  parseContractEvents: vi.fn((events: unknown) => events),
  ...sdkMocks,
}))
const findEventMock = sdkMocks.findEvent
const readScheduledIntentMock = sdkMocks.readScheduledIntent
const isChildExecutedMock = sdkMocks.isChildExecuted
const prepareRelayerExecutionMock = sdkMocks.prepareRelayerExecution

vi.mock('@/lib/treasuryRegistry/store', () => ({
  getTreasury: vi.fn(),
  toContractSet: vi.fn(
    (record: { smartAccountId: string; intentRegistryId: string }) => ({
      smartAccount: record.smartAccountId,
      policyEngine: 'mock-policy-engine',
      intentRegistry: record.intentRegistryId,
      recoveryManager: 'mock-recovery-manager',
      transferAdapter: 'mock-transfer-adapter',
      splitAdapter: 'mock-split-adapter',
      defaultAsset: 'mock-default-asset',
    })
  ),
}))

const updateRelayerJobMock = vi.mocked(updateRelayerJob)
const tryUpdateRelayerJobMock = vi.mocked(tryUpdateRelayerJob)
const getRelayerJobMock = vi.mocked(getRelayerJob)
const getTreasuryMock = vi.mocked(getTreasury)
const listActiveRelayerJobsMock = vi.mocked(listActiveRelayerJobs)

const INTENT_ID = 'a'.repeat(64)
const TX_HASH =
  'f712d5609ca52226746ad9b6776240b763d597246808df1c2a844bf1905d813'
// Matches vitest.config.ts's NEXT_PUBLIC_SMART_ACCOUNT_ID so
// resolveTreasuryContracts takes the "default treasury" branch (synthesized
// straight from STELLAR_CONFIG) without needing to mock the treasury
// registry too.
const SMART_ACCOUNT_ID =
  'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'

function job(overrides: Partial<RelayerJobRecord> = {}): RelayerJobRecord {
  return {
    smartAccountId: SMART_ACCOUNT_ID,
    intentId: INTENT_ID,
    childSequence: 1,
    startLedger: 100,
    endLedger: 200,
    maxExecutions: 5,
    executionCount: 0,
    status: 'scheduled',
    note: 'Queued for executor-gated scheduled payment execution.',
    intervalLedgers: 0,
    nextDueLedger: 100,
    consecutiveFailures: 0,
    createdAt: '2026-08-17T00:00:00.000Z',
    updatedAt: '2026-08-17T00:00:00.000Z',
    ...overrides,
  }
}

/**
 * Makes the store double hold `record` rather than the default `job()`. The
 * executor only writes for the child it acted on, so a test that passes a job
 * on another child sequence needs the store to agree with it.
 */
function storeHolds(record: RelayerJobRecord) {
  updateRelayerJobMock.mockImplementation(
    async (_smartAccountId, _intentId, update) => update(record)
  )
}

/** get_intent then is_child_executed, decoded via the mocked scValToNative. */
/** What the SDK's get_intent and is_child_executed reads answer. */
function queueIntentReads(
  intent: Record<string, unknown> | null,
  childExecuted: boolean
) {
  readScheduledIntentMock.mockResolvedValueOnce(intent)
  isChildExecutedMock.mockResolvedValueOnce(childExecuted)
}

beforeEach(() => {
  process.env.RELAYER_EXECUTOR_SECRET = 'SEXECUTORSECRET'
  vi.clearAllMocks()
  // clearAllMocks keeps queued `...Once` answers, so one a test left unread
  // would answer the next test's first call. These doubles have no default
  // implementation to lose.
  for (const mock of [
    ...Object.values(sdkMocks),
    ...Object.values(serverMethods),
  ]) {
    mock.mockReset()
  }
  // Every treasury in these tests is wired to this relayer's executor.
  readIntentRegistryExecutorMock.mockResolvedValue(EXECUTOR_PUBLIC_KEY)
  plannedReleaseAtMock.mockResolvedValue(null)
  childPastGraceMock.mockResolvedValue(false)
  recordRelayerOutcomeMock.mockResolvedValue(undefined)
  readExecutorBalanceMock.mockResolvedValue(1000)
  sendRelayerAlertMock.mockResolvedValue('logged')
  serverMethods.getFeeStats.mockResolvedValue({
    sorobanInclusionFee: { p99: '200' },
  })
  updateRelayerJobMock.mockImplementation(
    async (_smartAccountId, _intentId, update) => update(job())
  )
  // Routed through the updateRelayerJob double, so a conditional write sees
  // whatever current state a test gave that double.
  tryUpdateRelayerJobMock.mockImplementation(
    async (smartAccountId, intentId, update) => {
      let declined = false
      const written = await updateRelayerJobMock(
        smartAccountId,
        intentId,
        (current) => {
          const next = update(current)
          if (next === null) {
            declined = true
            return current
          }
          return next
        }
      )
      return { job: written, applied: !declined }
    }
  )
})

afterEach(() => {
  delete process.env.RELAYER_EXECUTOR_SECRET
  vi.useRealTimers()
})

describe('executeRelayerJob — window and limit gating (no chain read needed)', () => {
  it('refuses to execute once the execution limit is reached', async () => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    const result = await executeRelayerJob(
      job({ executionCount: 5, maxExecutions: 5 })
    )

    expect(result.status).toBe('blocked')
    expect(result.note).toMatch(/execution limit/i)
    expect(readScheduledIntentMock).not.toHaveBeenCalled()
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('refuses to execute before the ledger window opens', async () => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 50 })
    const result = await executeRelayerJob(
      job({ startLedger: 100, endLedger: 200 })
    )

    expect(result.status).toBe('scheduled')
    expect(result.note).toMatch(/opens at ledger 100/)
    expect(readScheduledIntentMock).not.toHaveBeenCalled()
  })

  it('refuses to execute after the ledger window has expired', async () => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 999 })
    const result = await executeRelayerJob(
      job({ startLedger: 100, endLedger: 200 })
    )

    expect(result.status).toBe('blocked')
    expect(result.note).toMatch(/window expired/i)
    expect(readScheduledIntentMock).not.toHaveBeenCalled()
  })
})

describe('executeRelayerJob — canonical on-chain state overrides local job state', () => {
  beforeEach(() => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
  })

  it('blocks when intent_registry reports the intent as cancelled', async () => {
    queueIntentReads(
      { cancelled: true, execution_count: 2, max_executions: 5 },
      false
    )

    const result = await executeRelayerJob(job())

    expect(result.status).toBe('blocked')
    expect(result.note).toMatch(/cancelled on-chain/i)
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('refuses to re-execute a child sequence intent_registry already reports as executed, and advances past it', async () => {
    queueIntentReads(
      { cancelled: false, execution_count: 3, max_executions: 5 },
      true
    )

    const result = await executeRelayerJob(
      job({ childSequence: 1, executionCount: 0 })
    )

    expect(result.status).toBe('ready')
    expect(result.childSequence).toBe(2)
    expect(result.note).toMatch(
      /already been consumed on-chain|already consumed on-chain/i
    )
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('marks the job executed when the already-consumed child was the last allowed execution', async () => {
    queueIntentReads(
      { cancelled: false, execution_count: 5, max_executions: 5 },
      true
    )

    const last = job({ childSequence: 5, maxExecutions: 5 })
    storeHolds(last)

    const result = await executeRelayerJob(last)

    expect(result.status).toBe('executed')
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })
})

describe('executeRelayerJob — submission outcomes', () => {
  beforeEach(() => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    queueIntentReads(
      { cancelled: false, execution_count: 0, max_executions: 5 },
      false
    )
    prepareRelayerExecutionMock.mockResolvedValue({ sign: vi.fn() })
  })

  it('leaves the inclusion bid to the SDK, whose default is the market rate', async () => {
    // The relayer submits to the same congested mainnet as the dApp, so it
    // needs the same bid. The SDK's prepareRelayerExecution bids it unless
    // told otherwise (sta-sdk's own tests pin that); pinning one here would
    // be the one way to get BASE_FEE back.
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'TRY_AGAIN_LATER',
      hash: TX_HASH,
    })

    await executeRelayerJob(job())

    expect(prepareRelayerExecutionMock).toHaveBeenCalledTimes(1)
    expect(prepareRelayerExecutionMock.mock.calls[0][0].fee).toBeUndefined()
  })

  it('marks the job failed, without advancing the child sequence, when the RPC rejects the transaction', async () => {
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'ERROR',
      hash: TX_HASH,
    })

    const result = await executeRelayerJob(job())

    expect(result.status).toBe('failed')
    expect(result.txHash).toBe(TX_HASH)
    expect(serverMethods.getTransaction).not.toHaveBeenCalled()
  })

  it('leaves the job ready to retry, without advancing the child sequence, on TRY_AGAIN_LATER', async () => {
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'TRY_AGAIN_LATER',
      hash: TX_HASH,
    })

    const result = await executeRelayerJob(job())

    expect(result.status).toBe('ready')
    expect(result.txHash).toBeUndefined()
  })

  it('leaves the job ready to be rechecked, without advancing the child sequence, on DUPLICATE', async () => {
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'DUPLICATE',
      hash: TX_HASH,
    })

    const result = await executeRelayerJob(job())

    expect(result.status).toBe('ready')
    expect(result.txHash).toBe(TX_HASH)
  })

  it('advances the child sequence exactly once on a terminal SUCCESS', async () => {
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
    vi.useFakeTimers()

    const promise = executeRelayerJob(
      job({ childSequence: 1, executionCount: 0, maxExecutions: 5 })
    )
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    expect(result.status).toBe('ready')
    expect(result.childSequence).toBe(2)
    expect(result.executionCount).toBe(1)
    expect(result.txHash).toBe(TX_HASH)
  })

  it("decodes a ScheduledPaymentExecuted event into the job's note when present", async () => {
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({
      status: 'SUCCESS',
      events: { contractEventsXdr: [['raw-event']] },
    })
    findEventMock.mockReturnValue({
      intent_id: Buffer.alloc(0),
      child_sequence: 3,
      asset: 'CASSET0000000000000000000000000000000000000000000000000',
      destination: 'GDEST000000000000000000000000000000000000000000000000',
      amount: 5000000n,
    })
    vi.useFakeTimers()

    const third = job({ childSequence: 3 })
    storeHolds(third)

    const promise = executeRelayerJob(third)
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    expect(result.note).toContain('child 3')
    expect(result.note).toContain('5000000')
    // The persisted note carries truncated addresses: it is rendered as-is in
    // the relayer job card, where a full strkey blew out the grid column.
    expect(result.note).toContain('GDEST00...000000')
    expect(result.note).not.toContain(
      'GDEST000000000000000000000000000000000000000000000000'
    )
  })

  it('falls back to the generic note when getTransaction returns no events for the operation', async () => {
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
    vi.useFakeTimers()

    const promise = executeRelayerJob(job())
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    expect(result.note).toMatch(/executed exactly once/i)
  })

  it('builds and signs an explicit authorization entry for intent_registry.mark_child_executed, not just a source-account signature', async () => {
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
    vi.useFakeTimers()

    const third = job({ childSequence: 3 })
    storeHolds(third)

    const promise = executeRelayerJob(third)
    await vi.advanceTimersByTimeAsync(1500)
    await promise

    // The SDK roots the entry at intent_registry.mark_child_executed -- not
    // at the outer execute_scheduled_payment call, since that's where the
    // real require_auth() fires (two levels deep) -- and signs it with the
    // executor's own Keypair: a plain classic-account credential, no
    // wallet or AuthPayload involved. What the executor owes it is the
    // right registry, intent, child sequence, executor address and signer.
    expect(prepareRelayerExecutionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        net: expect.objectContaining({
          contracts: expect.objectContaining({
            intentRegistry:
              'CAFIATSIZQSBILZJWVT4PVDXPVITJHLP6LPAVKDRHCA7I7XPZSLTRPUS',
          }),
        }),
        intentId: expect.objectContaining({ length: 32 }),
        childSequence: 3,
        executorAddress: EXECUTOR_PUBLIC_KEY,
        sign: expect.objectContaining({ publicKey: expect.any(Function) }),
      })
    )
  })

  it('persists the transaction hash as soon as the RPC accepts the submission, before the first poll', async () => {
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
    vi.useFakeTimers()

    const promise = executeRelayerJob(job())
    await vi.advanceTimersByTimeAsync(1500)
    await promise

    const writes = updateRelayerJobMock.mock.calls.map(([, , update]) =>
      update(job())
    )
    const submitted = writes.findIndex(
      (write) => write.status === 'executing' && write.txHash === TX_HASH
    )
    expect(submitted).toBeGreaterThan(-1)
    expect(writes[submitted].note).toMatch(/awaiting inclusion/i)
    // A run killed during the poll must leave the hash behind, so the write
    // has to land before the first getTransaction, not with its outcome.
    expect(
      updateRelayerJobMock.mock.invocationCallOrder[submitted]
    ).toBeLessThan(serverMethods.getTransaction.mock.invocationCallOrder[0])
  })

  it('does not advance the child sequence when the submitted transaction fails on-chain', async () => {
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({ status: 'FAILED' })
    vi.useFakeTimers()

    const promise = executeRelayerJob(job())
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    expect(result.status).toBe('failed')
    expect(result.childSequence).toBe(1)
    expect(result.txHash).toBe(TX_HASH)
  })

  it('does not advance the child sequence while the transaction is still pending after every poll attempt', async () => {
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({ status: 'NOT_FOUND' })
    vi.useFakeTimers()

    const promise = executeRelayerJob(job())
    await vi.advanceTimersByTimeAsync(20 * 1500)
    const result = await promise

    expect(result.status).toBe('ready')
    expect(result.note).toMatch(/still pending/i)
    expect(result.childSequence).toBe(1)
    expect(serverMethods.getTransaction).toHaveBeenCalledTimes(20)
  })
})

describe('executeRelayerJob — recovering a run interrupted after submission', () => {
  beforeEach(() => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    prepareRelayerExecutionMock.mockResolvedValue({ sign: vi.fn() })
  })

  it('settles an interrupted submission that succeeded on-chain without submitting again', async () => {
    const interrupted = job({ status: 'executing', txHash: TX_HASH })
    updateRelayerJobMock.mockImplementation(
      async (_smartAccountId, _intentId, update) => update(interrupted)
    )
    serverMethods.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
    isChildExecutedMock.mockResolvedValueOnce(true)

    const result = await executeRelayerJob(interrupted)

    expect(result.status).toBe('ready')
    expect(result.childSequence).toBe(2)
    expect(result.executionCount).toBe(1)
    expect(result.txHash).toBe(TX_HASH)
    expect(result.note).toMatch(/interrupted/i)
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
    expect(readScheduledIntentMock).not.toHaveBeenCalled()
  })

  it('marks the job executed when the interrupted submission was its last allowed execution', async () => {
    const interrupted = job({
      status: 'executing',
      txHash: TX_HASH,
      executionCount: 4,
      maxExecutions: 5,
    })
    updateRelayerJobMock.mockImplementation(
      async (_smartAccountId, _intentId, update) => update(interrupted)
    )
    serverMethods.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
    isChildExecutedMock.mockResolvedValueOnce(true)

    const result = await executeRelayerJob(interrupted)

    expect(result.status).toBe('executed')
    expect(result.executionCount).toBe(5)
  })

  it('marks the job failed, without advancing the child sequence, when the interrupted submission failed on-chain', async () => {
    const interrupted = job({ status: 'executing', txHash: TX_HASH })
    updateRelayerJobMock.mockImplementation(
      async (_smartAccountId, _intentId, update) => update(interrupted)
    )
    serverMethods.getTransaction.mockResolvedValue({ status: 'FAILED' })

    const result = await executeRelayerJob(interrupted)

    expect(result.status).toBe('failed')
    expect(result.childSequence).toBe(1)
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('falls through to the normal path when the interrupted submission is not found on-chain', async () => {
    // A transaction the RPC no longer knows has expired (setTimeout(120)),
    // so the on-chain child check decides and a fresh submission is safe.
    const interrupted = job({ status: 'executing', txHash: TX_HASH })
    serverMethods.getTransaction
      .mockResolvedValueOnce({ status: 'NOT_FOUND' })
      .mockResolvedValue({ status: 'SUCCESS' })
    queueIntentReads(
      { cancelled: false, execution_count: 0, max_executions: 5 },
      false
    )
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: 'e'.repeat(64),
    })
    vi.useFakeTimers()

    const promise = executeRelayerJob(interrupted)
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    expect(serverMethods.sendTransaction).toHaveBeenCalledTimes(1)
    expect(result.status).toBe('ready')
    expect(result.childSequence).toBe(2)
    expect(result.txHash).toBe('e'.repeat(64))
  })

  it('goes straight to the normal path when the interrupted run never submitted', async () => {
    const interrupted = job({ status: 'executing' })
    queueIntentReads(
      { cancelled: false, execution_count: 1, max_executions: 5 },
      true
    )

    const result = await executeRelayerJob(interrupted)

    expect(serverMethods.getTransaction).not.toHaveBeenCalled()
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
    expect(result.childSequence).toBe(2)
    expect(result.note).toMatch(/already consumed/i)
  })
})

describe('executeRelayerJob — one run per job at a time', () => {
  // The scheduled (QStash) run and the console's Execute reach the same
  // executor, on different instances. Found on mainnet (2026-09-11): Execute
  // clicked while a scheduled run was polling its transaction submitted a
  // second one; the contract refused it, and its failure then overwrote the
  // job's `executed` with `failed`.
  beforeEach(() => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    prepareRelayerExecutionMock.mockResolvedValue({ sign: vi.fn() })
  })

  function inFlight(overrides: Partial<RelayerJobRecord> = {}) {
    return job({
      status: 'executing',
      note: 'Submitted, awaiting inclusion.',
      txHash: TX_HASH,
      updatedAt: new Date(Date.now() - 30_000).toISOString(),
      ...overrides,
    })
  }

  it('leaves a job alone while another run holds its executing lease', async () => {
    const running = inFlight()

    const result = await executeRelayerJob(running)

    expect(result).toEqual(running)
    expect(serverMethods.getTransaction).not.toHaveBeenCalled()
    expect(serverMethods.getLatestLedger).not.toHaveBeenCalled()
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
    expect(updateRelayerJobMock).not.toHaveBeenCalled()
  })

  it('leaves it alone before the other run has a transaction hash, too', async () => {
    const claimed = inFlight({
      txHash: undefined,
      note: 'Submitting executor-signed scheduled payment.',
    })

    const result = await executeRelayerJob(claimed)

    expect(result).toEqual(claimed)
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
    expect(updateRelayerJobMock).not.toHaveBeenCalled()
  })

  it('does not submit from the console while a scheduled run is submitting the same job', async () => {
    getRelayerJobMock.mockResolvedValue(inFlight())

    const result = await executeRelayerJobById(SMART_ACCOUNT_ID, INTENT_ID)

    expect(result.status).toBe('executing')
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('backs off without submitting when another run claims the job first', async () => {
    // Both runs read `scheduled` and pass every on-chain check; the claim is
    // re-evaluated against the store's current state, where the other run's
    // `executing` already is.
    queueIntentReads(
      { cancelled: false, execution_count: 0, max_executions: 5 },
      false
    )
    const claimedElsewhere = inFlight({
      txHash: undefined,
      note: 'Submitting executor-signed scheduled payment.',
    })
    updateRelayerJobMock.mockImplementation(
      async (_smartAccountId, _intentId, update) => update(claimedElsewhere)
    )

    const result = await executeRelayerJob(job())

    expect(result).toEqual(claimedElsewhere)
    expect(prepareRelayerExecutionMock).not.toHaveBeenCalled()
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('backs off without submitting when another run has already moved past this child', async () => {
    queueIntentReads(
      { cancelled: false, execution_count: 0, max_executions: 5 },
      false
    )
    updateRelayerJobMock.mockImplementation(
      async (_smartAccountId, _intentId, update) =>
        update(job({ childSequence: 2, executionCount: 1, status: 'ready' }))
    )

    const result = await executeRelayerJob(job())

    expect(result.childSequence).toBe(2)
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('does not let a refused duplicate overwrite a child another run executed', async () => {
    queueIntentReads(
      { cancelled: false, execution_count: 0, max_executions: 1 },
      false
    )
    let current = job({ maxExecutions: 1 })
    updateRelayerJobMock.mockImplementation(
      async (_smartAccountId, _intentId, update) => {
        current = update(current)
        return current
      }
    )
    const OTHER_HASH = 'b'.repeat(64)
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    // By the time this run's transaction comes back refused, the other run
    // has recorded the child as executed.
    serverMethods.getTransaction.mockImplementation(async () => {
      current = job({
        maxExecutions: 1,
        childSequence: 2,
        executionCount: 1,
        status: 'executed',
        note: 'Executed child 1.',
        txHash: OTHER_HASH,
      })
      return { status: 'FAILED' }
    })
    vi.useFakeTimers()

    const promise = executeRelayerJob(job({ maxExecutions: 1 }))
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    expect(result.status).toBe('executed')
    expect(result.childSequence).toBe(2)
    expect(result.txHash).toBe(OTHER_HASH)
  })

  it('does not advance the child sequence twice when two runs settle the same submission', async () => {
    // Lease long expired (default updatedAt), so both runs may settle; the
    // second finds the child already recorded.
    const stale = job({ status: 'executing', txHash: TX_HASH })
    updateRelayerJobMock.mockImplementation(
      async (_smartAccountId, _intentId, update) =>
        update(
          job({
            childSequence: 2,
            executionCount: 1,
            status: 'ready',
            txHash: TX_HASH,
          })
        )
    )
    serverMethods.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
    isChildExecutedMock.mockResolvedValueOnce(true)

    const result = await executeRelayerJob(stale)

    expect(result.childSequence).toBe(2)
    expect(result.executionCount).toBe(1)
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('does not advance past a consumed child twice', async () => {
    queueIntentReads(
      { cancelled: false, execution_count: 1, max_executions: 5 },
      true
    )
    updateRelayerJobMock.mockImplementation(
      async (_smartAccountId, _intentId, update) =>
        update(job({ childSequence: 2, executionCount: 1, status: 'ready' }))
    )

    const result = await executeRelayerJob(job())

    expect(result.childSequence).toBe(2)
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })
})

/**
 * A store double that keeps what was written, stamps `updatedAt` the way the
 * real UPDATE's `now()` does, and logs every write. The plain doubles above
 * answer each call from a fixed record, which cannot show what a sequence of
 * runs does to one job.
 */
function statefulStore(initial: RelayerJobRecord) {
  let current = initial
  const writes: RelayerJobRecord[] = []
  const write = (next: RelayerJobRecord) => {
    current = { ...next, updatedAt: new Date().toISOString() }
    writes.push(current)
    return current
  }
  updateRelayerJobMock.mockImplementation(async (_s, _i, update) =>
    write(update(current))
  )
  tryUpdateRelayerJobMock.mockImplementation(async (_s, _i, update) => {
    const next = update(current)
    return next === null
      ? { job: current, applied: false }
      : { job: write(next), applied: true }
  })
  getRelayerJobMock.mockImplementation(async () => current)
  listActiveRelayerJobsMock.mockImplementation(async () => [current])
  return { current: () => current, writes }
}

describe('executeRelayerJob — a recurring schedule pays each child once (F1)', () => {
  // A two-child schedule, one interval apart.
  const START = 1000
  const INTERVAL = 1000
  const HASH_1 = '1'.repeat(64)

  /**
   * The chain's side of a schedule: get_intent and is_child_executed answer
   * from the children actually paid, and the contract refuses a child before
   * its due ledger, as mark_child_executed does (ExecutionTooEarly, #3007);
   * the SDK throws on that simulation error.
   */
  function chain(maxExecutions = 2) {
    const executed = new Set<number>()
    let ledger = START
    let preparedChild = 0
    readScheduledIntentMock.mockImplementation(async () => ({
      cancelled: false,
      start_ledger: START,
      end_ledger: START + 5000,
      interval_ledgers: INTERVAL,
      max_executions: maxExecutions,
      execution_count: executed.size,
    }))
    isChildExecutedMock.mockImplementation(
      async (_net: unknown, _source: unknown, _id: unknown, child: number) =>
        executed.has(child)
    )
    serverMethods.getLatestLedger.mockImplementation(async () => ({
      sequence: ledger,
    }))
    prepareRelayerExecutionMock.mockImplementation(
      async ({ childSequence }: { childSequence: number }) => {
        if (ledger < dueLedgerFor(START, INTERVAL, childSequence)) {
          throw new Error('HostError: Error(Contract, #3007)')
        }
        preparedChild = childSequence
        return { sign: vi.fn() }
      }
    )
    serverMethods.sendTransaction.mockImplementation(async () => {
      executed.add(preparedChild)
      return { status: 'PENDING', hash: HASH_1 }
    })
    serverMethods.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
    return {
      setLedger: (sequence: number) => {
        ledger = sequence
      },
      executed,
    }
  }

  function schedule(overrides: Partial<RelayerJobRecord> = {}) {
    return job({
      startLedger: START,
      endLedger: START + 5000,
      maxExecutions: 2,
      intervalLedgers: INTERVAL,
      nextDueLedger: START,
      ...overrides,
    })
  }

  beforeEach(() => {
    for (const mock of [
      readScheduledIntentMock,
      isChildExecutedMock,
      prepareRelayerExecutionMock,
      serverMethods.getLatestLedger,
      serverMethods.sendTransaction,
      serverMethods.getTransaction,
    ]) {
      mock.mockReset()
    }
    vi.useFakeTimers()
  })

  it('does not count child 1 twice when runs come before child 2 is due', async () => {
    // The chain of events in the review: child 1 is paid; a minute later the
    // run claims the job again, still holding child 1's hash; simulation is
    // refused as too early and the job is stranded `executing`; once the
    // lease expires, the next run settles child 1's hash as child 2's.
    const { setLedger, executed } = chain()
    const store = statefulStore(schedule())

    const first = executeRelayerJob(store.current())
    await vi.advanceTimersByTimeAsync(1500)
    await first

    setLedger(START + 10)
    // Before the fix both of these threw ExecutionTooEarly; whatever they do
    // now, the job is what this test judges.
    await runDueRelayerJobs().catch(() => undefined)
    await executeRelayerJob(store.current()).catch(() => undefined)

    vi.setSystemTime(Date.now() + EXECUTING_LEASE_MS + 1000)
    await runDueRelayerJobs().catch(() => undefined)

    const final = store.current()
    expect(final.executionCount).toBe(1)
    expect(final.status).toBe('ready')
    expect(final.childSequence).toBe(2)
    expect(final.nextDueLedger).toBe(START + INTERVAL)
    expect(final.txHash).toBeUndefined()
    expect(serverMethods.sendTransaction).toHaveBeenCalledTimes(1)
    expect([...executed]).toEqual([1])
  })

  it('records when the next child falls due once a child is paid', async () => {
    chain()
    const store = statefulStore(schedule())

    const run = executeRelayerJob(store.current())
    await vi.advanceTimersByTimeAsync(1500)
    const result = await run

    expect(result).toMatchObject({
      status: 'ready',
      childSequence: 2,
      executionCount: 1,
      nextDueLedger: START + INTERVAL,
      txHash: HASH_1,
    })
  })

  it('pays child 2 once its due ledger is reached', async () => {
    const { setLedger, executed } = chain()
    const store = statefulStore(schedule())

    const first = executeRelayerJob(store.current())
    await vi.advanceTimersByTimeAsync(1500)
    await first
    setLedger(START + INTERVAL)
    const second = executeRelayerJob(store.current())
    await vi.advanceTimersByTimeAsync(1500)
    const result = await second

    expect([...executed]).toEqual([1, 2])
    expect(result.status).toBe('executed')
    expect(result.executionCount).toBe(2)
  })

  it('leaves a job unread in the scheduled run while its next child is not due', async () => {
    const { setLedger } = chain()
    const store = statefulStore(
      schedule({
        status: 'ready',
        childSequence: 2,
        executionCount: 1,
        nextDueLedger: START + INTERVAL,
      })
    )
    setLedger(START + 10)

    await runDueRelayerJobs()

    expect(readScheduledIntentMock).not.toHaveBeenCalled()
    expect(store.writes).toEqual([])
  })

  it("clears the previous child's hash in the claim, and releases the claim as failed when preparation throws", async () => {
    // Not only "too early": any simulation refusal (a policy limit, an empty
    // treasury) used to leave the job `executing` with the previous child's
    // hash, for the next run to settle as this child's payment.
    const { setLedger } = chain()
    const store = statefulStore(
      schedule({
        status: 'ready',
        childSequence: 2,
        executionCount: 1,
        nextDueLedger: START + INTERVAL,
        txHash: HASH_1,
      })
    )
    setLedger(START + INTERVAL)
    prepareRelayerExecutionMock.mockRejectedValue(
      new Error('Simulation failed: Error(Contract, #2004)')
    )

    const result = await executeRelayerJob(store.current())

    const claim = store.writes.find((write) => write.status === 'executing')
    expect(claim).toBeDefined()
    expect(claim!.txHash).toBeUndefined()
    expect(result).toMatchObject({
      status: 'failed',
      childSequence: 2,
      executionCount: 1,
    })
    expect(result.note).toContain('Error(Contract, #2004)')
    expect(result.txHash).toBeUndefined()
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('does not settle a hash whose child is not the one on chain — the row F1 left in production', async () => {
    // `executing`, lease long expired, holding child 1's hash while working
    // child 2, and written before the interval was stored.
    const store = statefulStore(
      schedule({
        status: 'executing',
        childSequence: 2,
        executionCount: 1,
        txHash: HASH_1,
        intervalLedgers: 0,
        nextDueLedger: null,
      })
    )
    const { setLedger, executed } = chain()
    executed.add(1)
    setLedger(START + 10)

    const result = await executeRelayerJob(store.current())

    expect(result.executionCount).toBe(1)
    expect(result.status).toBe('ready')
    expect(result.txHash).toBeUndefined()
    expect(
      store.writes.some((write) => /earlier child/i.test(write.note))
    ).toBe(true)
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('derives the interval from chain for a job queued before it was stored, and waits for the due ledger', async () => {
    const { setLedger, executed } = chain()
    executed.add(1)
    const store = statefulStore(
      schedule({
        status: 'ready',
        childSequence: 2,
        executionCount: 1,
        intervalLedgers: 0,
        nextDueLedger: null,
      })
    )
    setLedger(START + 10)

    const result = await executeRelayerJob(store.current())

    expect(result).toMatchObject({
      status: 'ready',
      intervalLedgers: INTERVAL,
      nextDueLedger: START + INTERVAL,
    })
    expect(prepareRelayerExecutionMock).not.toHaveBeenCalled()
  })

  it('selects a job with no known due ledger in the scheduled run, so it gets derived', async () => {
    const { setLedger, executed } = chain()
    executed.add(1)
    const store = statefulStore(
      schedule({
        status: 'ready',
        childSequence: 2,
        executionCount: 1,
        intervalLedgers: 0,
        nextDueLedger: null,
      })
    )
    setLedger(START + 10)

    await runDueRelayerJobs()

    expect(store.current().nextDueLedger).toBe(START + INTERVAL)
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('advances the due ledger with the child it finds already consumed on chain', async () => {
    const { setLedger, executed } = chain()
    executed.add(1)
    const store = statefulStore(schedule())
    setLedger(START + 10)

    const result = await executeRelayerJob(store.current())

    expect(result).toMatchObject({
      childSequence: 2,
      nextDueLedger: START + INTERVAL,
      intervalLedgers: INTERVAL,
    })
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })
})

describe('executeRelayerJob — resolveTreasuryContracts (multi-treasury tracking)', () => {
  const OTHER_SMART_ACCOUNT_ID =
    'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS'

  beforeEach(() => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
  })

  it('resolves a registered non-default treasury from the registry, not the env-configured default', async () => {
    getTreasuryMock.mockResolvedValue({
      smartAccountId: OTHER_SMART_ACCOUNT_ID,
      policyEngineId: 'mock',
      intentRegistryId:
        'COTHERINTENTREGISTRY0000000000000000000000000000000000',
      recoveryManagerId: 'mock',
      transferAdapterId: 'mock',
      splitAdapterId: 'mock',
      ownerAddress: 'mock',
      executorAddress: 'mock',
      deployTxHash: 'a'.repeat(64),
      createdAt: '2026-08-17T00:00:00.000Z',
    })
    queueIntentReads(
      { cancelled: true, execution_count: 0, max_executions: 5 },
      false
    )

    const result = await executeRelayerJob(
      job({ smartAccountId: OTHER_SMART_ACCOUNT_ID })
    )

    expect(getTreasuryMock).toHaveBeenCalledWith(OTHER_SMART_ACCOUNT_ID)
    expect(result.status).toBe('blocked')
    expect(result.note).toMatch(/cancelled on-chain/i)
  })

  it('throws a clear error for a smartAccountId that is neither the default nor registered', async () => {
    getTreasuryMock.mockResolvedValue(null)

    await expect(
      executeRelayerJob(job({ smartAccountId: OTHER_SMART_ACCOUNT_ID }))
    ).rejects.toThrow(/no registered treasury/i)
    expect(readScheduledIntentMock).not.toHaveBeenCalled()
  })
})

describe('executeRelayerJobById', () => {
  it('throws when the job does not exist in the store', async () => {
    getRelayerJobMock.mockResolvedValue(null)
    await expect(
      executeRelayerJobById(SMART_ACCOUNT_ID, INTENT_ID)
    ).rejects.toThrow('Relayer job not found.')
  })

  it('delegates to executeRelayerJob for a known job', async () => {
    getRelayerJobMock.mockResolvedValue(
      job({ executionCount: 5, maxExecutions: 5 })
    )
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })

    const result = await executeRelayerJobById(SMART_ACCOUNT_ID, INTENT_ID)
    expect(result.status).toBe('blocked')
  })
})

describe('runDueRelayerJobs', () => {
  it('only executes jobs that are due — inside their window, not terminal, and under the batch limit', async () => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    const due = job({
      intentId: 'b'.repeat(64),
      executionCount: 0,
      maxExecutions: 5,
    })
    queueIntentReads(
      { cancelled: true, execution_count: 0, max_executions: 5 },
      false
    )
    listActiveRelayerJobsMock.mockResolvedValue([
      job({ status: 'executed' }),
      due,
      job({ intentId: 'c'.repeat(64), startLedger: 500, endLedger: 600 }),
      job({
        intentId: 'd'.repeat(64),
        status: 'executing',
        updatedAt: new Date().toISOString(),
      }),
    ])
    updateRelayerJobMock.mockImplementation(
      async (_smartAccountId, _intentId, update) => update(due)
    )

    const result = await runDueRelayerJobs({ limit: 5 })

    // Only `due` is inside its window, not terminal, not mid-flight, and under
    // maxExecutions — the executed, out-of-window, and executing jobs are all
    // skipped without any chain read.
    expect(result.checked).toBe(4)
    expect(serverMethods.getLatestLedger).toHaveBeenCalledTimes(2)
    expect(readScheduledIntentMock).toHaveBeenCalledTimes(1)
    expect(isChildExecutedMock).toHaveBeenCalledTimes(1)
  })

  it('leaves a job alone while its executing lease is live', async () => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    listActiveRelayerJobsMock.mockResolvedValue([
      job({
        status: 'executing',
        txHash: TX_HASH,
        updatedAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    ])

    const result = await runDueRelayerJobs({ limit: 5 })

    expect(result.updated).toEqual([])
    expect(serverMethods.getTransaction).not.toHaveBeenCalled()
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('reclaims a job whose executing lease has expired', async () => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    const stale = job({
      status: 'executing',
      txHash: TX_HASH,
      updatedAt: new Date(
        Date.now() - EXECUTING_LEASE_MS - 1_000
      ).toISOString(),
    })
    listActiveRelayerJobsMock.mockResolvedValue([stale])
    updateRelayerJobMock.mockImplementation(
      async (_smartAccountId, _intentId, update) => update(stale)
    )
    serverMethods.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
    isChildExecutedMock.mockResolvedValueOnce(true)

    const result = await runDueRelayerJobs({ limit: 5 })

    expect(result.updated).toHaveLength(1)
    expect(result.updated[0].status).toBe('ready')
    expect(result.updated[0].childSequence).toBe(2)
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })
})

/**
 * Several jobs, each kept as last written, keyed like the real table. The
 * scheduled run lists them all; selection is the executor's own.
 */
function jobStore(initial: RelayerJobRecord[]) {
  const key = (smartAccountId: string, intentId: string) =>
    `${smartAccountId}:${intentId}`
  const rows = new Map(
    initial.map((record) => [
      key(record.smartAccountId, record.intentId),
      record,
    ])
  )
  const write = (k: string, next: RelayerJobRecord) => {
    const stamped = { ...next, updatedAt: new Date().toISOString() }
    rows.set(k, stamped)
    return stamped
  }
  updateRelayerJobMock.mockImplementation(async (s, i, update) =>
    write(key(s, i), update(rows.get(key(s, i))!))
  )
  tryUpdateRelayerJobMock.mockImplementation(async (s, i, update) => {
    const current = rows.get(key(s, i))!
    const next = update(current)
    return next === null
      ? { job: current, applied: false }
      : { job: write(key(s, i), next), applied: true }
  })
  getRelayerJobMock.mockImplementation(
    async (s, i) => rows.get(key(s, i)) ?? null
  )
  listActiveRelayerJobsMock.mockImplementation(async () => [...rows.values()])
  return (record: RelayerJobRecord) =>
    rows.get(key(record.smartAccountId, record.intentId))!
}

describe('runDueRelayerJobs — one job cannot stop or hog the run (F2)', () => {
  const NOW = Date.parse('2026-12-01T12:00:00.000Z')
  const MINUTE = 60_000
  const UNREGISTERED =
    'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS'

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    readScheduledIntentMock.mockResolvedValue({
      cancelled: false,
      execution_count: 0,
      max_executions: 5,
    })
    isChildExecutedMock.mockResolvedValue(false)
    prepareRelayerExecutionMock.mockResolvedValue({ sign: vi.fn() })
    // Answered without polling, so a job's run takes no simulated time.
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'TRY_AGAIN_LATER',
      hash: TX_HASH,
    })
  })

  afterEach(() => {
    delete process.env.RELAYER_MAX_AUTO_ATTEMPTS
  })

  it('closes a job whose window has passed, so it stops counting toward its treasury cap', async () => {
    const expired = job({ intentId: 'd'.repeat(64), endLedger: 120 })
    const stored = jobStore([expired])

    const result = await runDueRelayerJobs()

    expect(stored(expired)).toMatchObject({
      status: 'blocked',
      note: 'Execution window expired.',
    })
    expect(result.expired).toBe(1)
    expect(prepareRelayerExecutionMock).not.toHaveBeenCalled()
  })

  it('settles an expired job left executing with a hash before closing it', async () => {
    const interrupted = job({
      intentId: 'd'.repeat(64),
      endLedger: 120,
      status: 'executing',
      txHash: TX_HASH,
      updatedAt: new Date(NOW - 10 * MINUTE).toISOString(),
    })
    const stored = jobStore([interrupted])
    serverMethods.getTransaction.mockResolvedValueOnce({ status: 'NOT_FOUND' })

    await runDueRelayerJobs()

    expect(serverMethods.getTransaction).toHaveBeenCalledWith(TX_HASH)
    expect(stored(interrupted).status).toBe('blocked')
  })

  it('alerts on jobs held at the attempt cap, which the scheduled run no longer retries', async () => {
    process.env.RELAYER_MAX_AUTO_ATTEMPTS = '3'
    const stuck = job({
      intentId: 'e'.repeat(64),
      status: 'failed',
      consecutiveFailures: 3,
      note: 'Simulation failed.',
    })
    jobStore([stuck])

    const result = await runDueRelayerJobs()

    expect(result.stalled).toBe(1)
    expect(sendRelayerAlertMock).toHaveBeenCalledWith(
      {
        kind: 'relayer_jobs_stalled',
        jobs: [
          {
            smartAccountId: stuck.smartAccountId,
            intentId: stuck.intentId,
            consecutiveFailures: 3,
            note: 'Simulation failed.',
          },
        ],
      },
      null
    )
  })

  it('runs the next job when one throws, and reports the failure instead of failing the run', async () => {
    getTreasuryMock.mockResolvedValue(null)
    const broken = job({
      smartAccountId: UNREGISTERED,
      intentId: 'b'.repeat(64),
      updatedAt: '2026-11-01T00:00:00.000Z',
    })
    const healthy = job({ intentId: 'c'.repeat(64) })
    const stored = jobStore([broken, healthy])

    const result = await runDueRelayerJobs()

    expect(prepareRelayerExecutionMock).toHaveBeenCalledTimes(1)
    expect(result.failed).toBe(1)
    expect(result.errors).toEqual([
      {
        smartAccountId: UNREGISTERED,
        intentId: 'b'.repeat(64),
        message: expect.stringMatching(/no registered treasury/i),
      },
    ])
    expect(stored(healthy).status).toBe('ready')
    // The throw still leaves a write, so the job backs off instead of
    // heading the queue again next minute.
    expect(stored(broken)).toMatchObject({
      status: 'failed',
      consecutiveFailures: 1,
      nextAttemptAt: new Date(NOW + 2 * MINUTE).toISOString(),
    })
  })

  it('records no failed child for a failure that escaped the job: nothing tried to pay', async () => {
    getTreasuryMock.mockResolvedValue(null)
    const broken = job({ smartAccountId: UNREGISTERED })
    const stored = jobStore([broken])

    await runDueRelayerJobs()

    expect(stored(broken).status).toBe('failed')
    expect(recordRelayerOutcomeMock).not.toHaveBeenCalled()
  })

  it('records nothing when a thrown failure leaves an executing job alone', async () => {
    const executing = job({
      status: 'executing',
      updatedAt: new Date(NOW - 10 * MINUTE).toISOString(),
    })
    jobStore([executing])
    serverMethods.getLatestLedger.mockRejectedValue(new Error('rpc down'))
    // The run's own getLatestLedger succeeds first, then the job's fails.
    serverMethods.getLatestLedger.mockResolvedValueOnce({ sequence: 150 })

    await runDueRelayerJobs()

    expect(recordRelayerOutcomeMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'child_failed' })
    )
  })

  it('leaves a submitted job for the settle path when the run throws while polling', async () => {
    const submitted = job()
    const stored = jobStore([submitted])
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockRejectedValue(new Error('RPC unavailable'))

    const run = runDueRelayerJobs()
    await vi.advanceTimersByTimeAsync(1500)
    const result = await run

    expect(result.errors).toEqual([
      expect.objectContaining({ message: 'RPC unavailable' }),
    ])
    expect(stored(submitted)).toMatchObject({
      status: 'executing',
      txHash: TX_HASH,
      consecutiveFailures: 0,
    })
  })

  it('counts a job that ends failed in `failed` and `errors`', async () => {
    jobStore([job()])
    prepareRelayerExecutionMock.mockRejectedValue(
      new Error('Simulation failed: Error(Contract, #2004)')
    )

    const result = await runDueRelayerJobs()

    expect(result.failed).toBe(1)
    expect(result.errors[0].message).toContain('#2004')
  })

  it('backs off after each failure in a row, longer every time', async () => {
    const failing = job({ consecutiveFailures: 2 })
    const stored = jobStore([failing])
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'ERROR',
      hash: TX_HASH,
    })

    await executeRelayerJob(failing)

    expect(stored(failing)).toMatchObject({
      status: 'failed',
      consecutiveFailures: 3,
      nextAttemptAt: new Date(NOW + 8 * MINUTE).toISOString(),
    })
  })

  it('counts a failed preparation and an on-chain failure too', async () => {
    const unprepared = job({ intentId: 'd'.repeat(64) })
    const refused = job({ intentId: 'e'.repeat(64) })
    const stored = jobStore([unprepared, refused])
    prepareRelayerExecutionMock.mockRejectedValueOnce(new Error('simulation'))
    await executeRelayerJob(unprepared)
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({ status: 'FAILED' })
    const run = executeRelayerJob(refused)
    await vi.advanceTimersByTimeAsync(1500)
    await run

    expect(stored(unprepared).consecutiveFailures).toBe(1)
    expect(stored(refused).consecutiveFailures).toBe(1)
    expect(stored(refused).nextAttemptAt).toBe(
      new Date(NOW + 2 * MINUTE + 1500).toISOString()
    )
  })

  it('clears the failure count and the backoff on success', async () => {
    const recovering = job({
      status: 'failed',
      consecutiveFailures: 3,
      nextAttemptAt: new Date(NOW - MINUTE).toISOString(),
    })
    const stored = jobStore([recovering])
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({ status: 'SUCCESS' })

    const run = executeRelayerJob(recovering)
    await vi.advanceTimersByTimeAsync(1500)
    await run

    expect(stored(recovering).consecutiveFailures).toBe(0)
    expect(stored(recovering).nextAttemptAt).toBeUndefined()
  })

  it('holds a job back from the scheduled run while it backs off or once it reaches the cap, never from the console', async () => {
    process.env.RELAYER_MAX_AUTO_ATTEMPTS = '3'
    const capped = job({ intentId: 'd'.repeat(64), consecutiveFailures: 3 })
    const waiting = job({
      intentId: 'e'.repeat(64),
      consecutiveFailures: 1,
      nextAttemptAt: new Date(NOW + MINUTE).toISOString(),
    })
    jobStore([capped, waiting])

    await runDueRelayerJobs()
    expect(prepareRelayerExecutionMock).not.toHaveBeenCalled()

    await executeRelayerJobById(SMART_ACCOUNT_ID, capped.intentId)
    await executeRelayerJobById(SMART_ACCOUNT_ID, waiting.intentId)
    expect(prepareRelayerExecutionMock).toHaveBeenCalledTimes(2)
  })

  it('starts no more than `limit` jobs, and counts the rest as skipped', async () => {
    jobStore([
      job({ intentId: 'd'.repeat(64) }),
      job({ intentId: 'e'.repeat(64) }),
      job({ intentId: 'f'.repeat(64) }),
    ])

    const result = await runDueRelayerJobs({ limit: 2 })

    expect(prepareRelayerExecutionMock).toHaveBeenCalledTimes(2)
    expect(result.skipped).toBe(1)
  })

  it('runs at most two jobs of one treasury per run, however many it queued, and still reaches the others', async () => {
    // The queue-time cap is a count then an insert, so simultaneous queues
    // can overshoot it. This bound is applied by the run itself.
    const OTHER = 'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS'
    getTreasuryMock.mockResolvedValue({
      smartAccountId: OTHER,
      policyEngineId: 'mock',
      intentRegistryId:
        'COTHERINTENTREGISTRY0000000000000000000000000000000000',
      recoveryManagerId: 'mock',
      transferAdapterId: 'mock',
      splitAdapterId: 'mock',
      ownerAddress: 'mock',
      executorAddress: 'mock',
      deployTxHash: 'a'.repeat(64),
      createdAt: '2026-08-17T00:00:00.000Z',
    })
    const flood = Array.from({ length: 10 }, (_, n) =>
      job({ intentId: n.toString(16).padStart(64, '0') })
    )
    jobStore([
      ...flood,
      job({ smartAccountId: OTHER, intentId: 'f'.repeat(64) }),
    ])

    const result = await runDueRelayerJobs()

    const treasuries = prepareRelayerExecutionMock.mock.calls.map(
      ([options]) => options.net.contracts.smartAccount
    )
    expect(treasuries.filter((id) => id === SMART_ACCOUNT_ID)).toHaveLength(2)
    expect(treasuries.filter((id) => id === OTHER)).toHaveLength(1)
    expect(result.skipped).toBe(8)
  })

  it('starts no new job once the time budget is spent', async () => {
    // The first job polls a pending transaction for its full 30 s.
    jobStore([
      job({ intentId: 'd'.repeat(64) }),
      job({ intentId: 'e'.repeat(64) }),
    ])
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({ status: 'NOT_FOUND' })

    const run = runDueRelayerJobs({ budgetMs: 10_000 })
    await vi.advanceTimersByTimeAsync(31_000)
    const result = await run

    expect(prepareRelayerExecutionMock).toHaveBeenCalledTimes(1)
    expect(result.skipped).toBe(1)
  })
})

describe('readQueueableScheduledIntent', () => {
  it('throws when the intent does not exist on-chain', async () => {
    serverMethods.getAccount.mockResolvedValue({
      accountId: () => EXECUTOR_PUBLIC_KEY,
    })
    readScheduledIntentMock.mockResolvedValueOnce(null)

    await expect(
      readQueueableScheduledIntent(SMART_ACCOUNT_ID, INTENT_ID)
    ).rejects.toThrow('Scheduled intent was not found on-chain.')
  })

  it('throws when the intent is already cancelled on-chain', async () => {
    serverMethods.getAccount.mockResolvedValue({
      accountId: () => EXECUTOR_PUBLIC_KEY,
    })
    readScheduledIntentMock.mockResolvedValueOnce({ cancelled: true })

    await expect(
      readQueueableScheduledIntent(SMART_ACCOUNT_ID, INTENT_ID)
    ).rejects.toThrow('Scheduled intent is cancelled on-chain.')
  })

  it('maps the canonical on-chain fields for a live intent', async () => {
    serverMethods.getAccount.mockResolvedValue({
      accountId: () => EXECUTOR_PUBLIC_KEY,
    })
    readScheduledIntentMock.mockResolvedValueOnce({
      cancelled: false,
      start_ledger: 100,
      end_ledger: 2000,
      interval_ledgers: 720,
      max_executions: 3,
    })

    const result = await readQueueableScheduledIntent(
      SMART_ACCOUNT_ID,
      INTENT_ID
    )

    // Child 1 is due at the start ledger; the interval places every later one.
    expect(result).toEqual({
      smartAccountId: SMART_ACCOUNT_ID,
      intentId: INTENT_ID,
      startLedger: 100,
      endLedger: 2000,
      maxExecutions: 3,
      intervalLedgers: 720,
      nextDueLedger: 100,
      consecutiveFailures: 0,
    })
  })
})

describe('queue-time limits on the shared relayer (F10)', () => {
  const intent = {
    cancelled: false,
    start_ledger: 100,
    end_ledger: 100_000,
    interval_ledgers: 720,
    max_executions: 3,
  }

  afterEach(() => {
    delete process.env.RELAYER_MIN_INTERVAL_LEDGERS
    delete process.env.RELAYER_MAX_ACTIVE_JOBS_PER_TREASURY
  })

  it('refuses a recurring schedule whose children are closer than the minimum interval', async () => {
    readScheduledIntentMock.mockResolvedValue({
      ...intent,
      interval_ledgers: 0,
    })

    await expect(
      readQueueableScheduledIntent(SMART_ACCOUNT_ID, INTENT_ID)
    ).rejects.toThrow(/at least 720 ledgers apart.*0/)
  })

  it('honours a configured minimum', async () => {
    process.env.RELAYER_MIN_INTERVAL_LEDGERS = '1000'
    readScheduledIntentMock.mockResolvedValue(intent)

    await expect(
      readQueueableScheduledIntent(SMART_ACCOUNT_ID, INTENT_ID)
    ).rejects.toThrow(/at least 1000 ledgers apart/)
  })

  it('accepts a one-off payment with no interval', async () => {
    readScheduledIntentMock.mockResolvedValue({
      ...intent,
      interval_ledgers: 0,
      max_executions: 1,
    })

    await expect(
      readQueueableScheduledIntent(SMART_ACCOUNT_ID, INTENT_ID)
    ).resolves.toMatchObject({ maxExecutions: 1, intervalLedgers: 0 })
  })

  it('refuses a treasury whose intent_registry names another executor: this relayer could never execute it', async () => {
    readScheduledIntentMock.mockResolvedValue(intent)
    readIntentRegistryExecutorMock.mockResolvedValue(
      'GOTHEREXECUTOR000000000000000000000000000000000000000'
    )

    await expect(
      readQueueableScheduledIntent(SMART_ACCOUNT_ID, INTENT_ID)
    ).rejects.toThrow(/executor is GOTHEREXECUTOR.*not this relayer's/)
  })

  it('refuses a new job once the treasury has the most active jobs allowed', async () => {
    readScheduledIntentMock.mockResolvedValue(intent)
    getRelayerJobMock.mockResolvedValue(null)
    countActiveJobsMock.mockResolvedValue(10)

    await expect(
      enqueueRelayerJob(SMART_ACCOUNT_ID, INTENT_ID)
    ).rejects.toThrow(/already has 10 active relayer jobs/)
    expect(createRelayerJobMock).not.toHaveBeenCalled()
  })

  it("tags each refusal as the user's to read, and nothing else", async () => {
    getRelayerJobMock.mockResolvedValue(null)
    const refusalOf = async (setup: () => void) => {
      setup()
      return enqueueRelayerJob(SMART_ACCOUNT_ID, INTENT_ID).then(
        () => null,
        (error: unknown) => error
      )
    }
    const refusals = [
      await refusalOf(() => readScheduledIntentMock.mockResolvedValue(null)),
      await refusalOf(() =>
        readScheduledIntentMock.mockResolvedValue({ cancelled: true })
      ),
      await refusalOf(() =>
        readScheduledIntentMock.mockResolvedValue({
          ...intent,
          interval_ledgers: 0,
        })
      ),
      await refusalOf(() => {
        readScheduledIntentMock.mockResolvedValue(intent)
        readIntentRegistryExecutorMock.mockResolvedValue(
          'GOTHEREXECUTOR000000000000000000000000000000000000000'
        )
      }),
      await refusalOf(() => {
        readIntentRegistryExecutorMock.mockResolvedValue(EXECUTOR_PUBLIC_KEY)
        countActiveJobsMock.mockResolvedValue(10)
      }),
    ]
    expect(refusals.map(isQueueRefusal)).toEqual([true, true, true, true, true])

    readScheduledIntentMock.mockRejectedValue(
      new Error('connect ECONNREFUSED https://rpc.example/?key=secret')
    )
    const failure = await refusalOf(() => undefined)
    expect(failure).toBeInstanceOf(Error)
    expect(isQueueRefusal(failure)).toBe(false)
  })

  it('queues below the cap, from what the chain says', async () => {
    readScheduledIntentMock.mockResolvedValue(intent)
    getRelayerJobMock.mockResolvedValue(null)
    countActiveJobsMock.mockResolvedValue(9)
    createRelayerJobMock.mockImplementation(async (input) => job(input))

    await enqueueRelayerJob(SMART_ACCOUNT_ID, INTENT_ID)

    expect(createRelayerJobMock).toHaveBeenCalledWith(
      expect.objectContaining({ intervalLedgers: 720, maxExecutions: 3 })
    )
  })

  it('answers a repeated queue of the same intent with its job, even at the cap', async () => {
    const queued = job()
    getRelayerJobMock.mockResolvedValue(queued)
    countActiveJobsMock.mockResolvedValue(10)

    await expect(enqueueRelayerJob(SMART_ACCOUNT_ID, INTENT_ID)).resolves.toBe(
      queued
    )
    expect(createRelayerJobMock).not.toHaveBeenCalled()
  })
})

describe('runDueRelayerJobs — alerts (F10)', () => {
  const WEBHOOK = 'https://hooks.example.com/relayer'

  beforeEach(() => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    listActiveRelayerJobsMock.mockResolvedValue([])
    process.env.RELAYER_ALERT_WEBHOOK_URL = WEBHOOK
  })

  afterEach(() => {
    delete process.env.RELAYER_ALERT_WEBHOOK_URL
  })

  it('warns and alerts when the executor holds less XLM than the minimum', async () => {
    readExecutorBalanceMock.mockResolvedValue(12.5)

    const result = await runDueRelayerJobs()

    expect(readExecutorBalanceMock).toHaveBeenCalledWith(EXECUTOR_PUBLIC_KEY)
    expect(result.warnings).toEqual([
      expect.stringMatching(/12\.5 XLM.*below.*50 XLM/),
    ])
    expect(sendRelayerAlertMock).toHaveBeenCalledWith(
      {
        kind: 'executor_low_balance',
        balanceXlm: 12.5,
        executor: EXECUTOR_PUBLIC_KEY,
      },
      WEBHOOK
    )
  })

  it('reports a balance it cannot read as a warning, not a failed run', async () => {
    readExecutorBalanceMock.mockRejectedValue(new Error('account not found'))

    const result = await runDueRelayerJobs()

    expect(result.warnings).toEqual([
      expect.stringMatching(/balance.*account not found/),
    ])
    expect(result.failed).toBe(0)
  })

  it('alerts with the errors of a run in which jobs failed', async () => {
    jobStore([job()])
    readScheduledIntentMock.mockResolvedValue({
      cancelled: false,
      execution_count: 0,
      max_executions: 5,
    })
    isChildExecutedMock.mockResolvedValue(false)
    prepareRelayerExecutionMock.mockRejectedValue(new Error('simulation'))

    const result = await runDueRelayerJobs()

    expect(sendRelayerAlertMock).toHaveBeenCalledWith(
      { kind: 'relayer_run_failures', errors: result.errors },
      WEBHOOK
    )
  })

  it('sends nothing when the balance is fine and nothing failed', async () => {
    const result = await runDueRelayerJobs()

    expect(result.warnings).toEqual([])
    expect(sendRelayerAlertMock).not.toHaveBeenCalled()
  })
})

describe("runDueRelayerJobs — a configuration error is the run's, not the jobs'", () => {
  // A missing or mistyped executor secret breaks every job alike. Charged to
  // each job, it would give each a failure and a backoff -- a few hours of
  // it would park every job at the attempt cap -- and put the error in a
  // 200 body instead of the route's generic 503.
  beforeEach(() => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    readScheduledIntentMock.mockResolvedValue({
      cancelled: false,
      execution_count: 0,
      max_executions: 5,
    })
    isChildExecutedMock.mockResolvedValue(false)
  })

  it('fails the run, writing no job, when the executor secret is missing', async () => {
    delete process.env.RELAYER_EXECUTOR_SECRET
    const queued = job()
    const stored = jobStore([queued])

    await expect(runDueRelayerJobs()).rejects.toBeInstanceOf(RelayerConfigError)
    expect(stored(queued)).toEqual(queued)
  })

  it('fails the run, writing no job, when a job hits a configuration error', async () => {
    vi.mocked(Keypair.fromSecret)
      .mockImplementationOnce(
        () => ({ publicKey: () => EXECUTOR_PUBLIC_KEY }) as never
      )
      .mockImplementationOnce(() => {
        throw new Error('invalid encoded string')
      })
    const queued = job()
    const stored = jobStore([queued])

    await expect(runDueRelayerJobs()).rejects.toBeInstanceOf(RelayerConfigError)
    expect(stored(queued)).toEqual(queued)
  })
})

describe('executeRelayerJob — payment records (plan 0016)', () => {
  beforeEach(() => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    prepareRelayerExecutionMock.mockResolvedValue({ sign: vi.fn() })
  })

  function readyToPay() {
    queueIntentReads(
      { cancelled: false, execution_count: 0, max_executions: 5 },
      false
    )
  }

  it('holds a due child until its planned instant, without claiming or counting a failure', async () => {
    readyToPay()
    const instant = new Date('2027-01-11T05:00:00.000Z')
    plannedReleaseAtMock.mockResolvedValue(instant)

    const result = await executeRelayerJob(job())

    expect(plannedReleaseAtMock).toHaveBeenCalledWith(
      expect.objectContaining({ childSequence: 1 }),
      150
    )
    expect(result).toMatchObject({
      status: 'ready',
      nextAttemptAt: instant.toISOString(),
      consecutiveFailures: 0,
    })
    expect(prepareRelayerExecutionMock).not.toHaveBeenCalled()
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it.each([
    ['its plan', () => plannedReleaseAtMock],
    ['its grace window', () => childPastGraceMock],
  ])(
    'requeues a child shortly when %s cannot be read, without paying or counting a failure',
    async (_what, timingMock) => {
      readyToPay()
      timingMock().mockRejectedValue(new Error('connection reset'))
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse('2027-01-11T05:00:00.000Z'))

      const result = await executeRelayerJob(job())

      expect(result).toMatchObject({
        status: 'ready',
        childSequence: 1,
        consecutiveFailures: 0,
        nextAttemptAt: '2027-01-11T05:01:00.000Z',
      })
      expect(prepareRelayerExecutionMock).not.toHaveBeenCalled()
      expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
      expect(recordRelayerOutcomeMock).not.toHaveBeenCalled()
    }
  )

  it('does not pay a child past its grace window: it moves to the next child and records it missed', async () => {
    readyToPay()
    childPastGraceMock.mockResolvedValue(true)
    storeHolds(job({ childSequence: 2 }))

    const result = await executeRelayerJob(job({ childSequence: 2 }))

    expect(childPastGraceMock).toHaveBeenCalledWith(
      expect.objectContaining({ childSequence: 2 })
    )
    expect(result).toMatchObject({
      status: 'ready',
      childSequence: 3,
      executionCount: 0,
      consecutiveFailures: 0,
    })
    expect(prepareRelayerExecutionMock).not.toHaveBeenCalled()
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
    expect(recordRelayerOutcomeMock).toHaveBeenCalledWith({
      type: 'child_missed',
      job: expect.objectContaining({ childSequence: 2, executionCount: 0 }),
    })
  })

  it('closes the job when the child past its grace window is the last one', async () => {
    readyToPay()
    childPastGraceMock.mockResolvedValue(true)
    storeHolds(job({ childSequence: 5 }))

    const result = await executeRelayerJob(job({ childSequence: 5 }))

    expect(result).toMatchObject({ status: 'blocked', childSequence: 6 })
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('leaves a run that claimed the same child in flight untouched, recording nothing', async () => {
    readyToPay()
    childPastGraceMock.mockResolvedValue(true)
    const inFlight = job({
      childSequence: 2,
      status: 'executing',
      txHash: TX_HASH,
      updatedAt: new Date().toISOString(),
    })
    storeHolds(inFlight)

    const result = await executeRelayerJob(
      job({ childSequence: 2, status: 'ready' })
    )

    expect(result).toEqual(inFlight)
    expect(recordRelayerOutcomeMock).not.toHaveBeenCalled()
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
  })

  it('does not revive a job cancelled meanwhile, by a skip or a hold, and records nothing', async () => {
    const cancelled = job({
      childSequence: 2,
      status: 'blocked',
      note: 'Scheduled intent is cancelled on-chain.',
    })
    storeHolds(cancelled)

    readyToPay()
    childPastGraceMock.mockResolvedValue(true)
    expect(
      await executeRelayerJob(job({ childSequence: 2, status: 'ready' }))
    ).toEqual(cancelled)

    readyToPay()
    childPastGraceMock.mockResolvedValue(false)
    plannedReleaseAtMock.mockResolvedValue(new Date('2027-01-11T05:00:00.000Z'))
    expect(
      await executeRelayerJob(job({ childSequence: 2, status: 'ready' }))
    ).toEqual(cancelled)

    expect(recordRelayerOutcomeMock).not.toHaveBeenCalled()
  })

  it('pays a child still inside its grace window', async () => {
    readyToPay()
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'ERROR',
      hash: TX_HASH,
    })

    await executeRelayerJob(job())

    expect(serverMethods.sendTransaction).toHaveBeenCalledTimes(1)
  })

  it('ends the job when it pays the last child after skipping an earlier one', async () => {
    // Child 2 of 5 was skipped: four paid would be all there is.
    queueIntentReads(
      { cancelled: false, execution_count: 3, max_executions: 5 },
      false
    )
    const last = job({ childSequence: 5, executionCount: 3, status: 'ready' })
    storeHolds(last)
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({
      status: 'SUCCESS',
      ledger: 151,
      createdAt: 1_797_868_522,
    })
    vi.useFakeTimers()

    const promise = executeRelayerJob(last)
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    expect(result).toMatchObject({
      status: 'executed',
      childSequence: 6,
      executionCount: 4,
    })
  })

  it('ends the job, sending and recording nothing, once its child is past the last one', async () => {
    const pastLast = job({
      childSequence: 6,
      executionCount: 4,
      status: 'ready',
    })
    storeHolds(pastLast)

    const result = await executeRelayerJob(pastLast)

    expect(result.status).toBe('executed')
    expect(readScheduledIntentMock).not.toHaveBeenCalled()
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
    expect(recordRelayerOutcomeMock).not.toHaveBeenCalled()
  })

  it('ends the job when the child the chain already consumed was the last one after a skip', async () => {
    queueIntentReads(
      { cancelled: false, execution_count: 4, max_executions: 5 },
      true
    )
    const last = job({ childSequence: 5, executionCount: 3, status: 'ready' })
    storeHolds(last)

    const result = await executeRelayerJob(last)

    expect(result).toMatchObject({ status: 'executed', childSequence: 6 })
  })

  it('drops the hash of an earlier attempt when it skips a child', async () => {
    readyToPay()
    childPastGraceMock.mockResolvedValue(true)
    storeHolds(job({ childSequence: 2, txHash: TX_HASH }))

    const result = await executeRelayerJob(job({ childSequence: 2 }))

    expect(result.txHash).toBeUndefined()
  })

  it('records a paid child under the child it paid, with its ledger and close time', async () => {
    readyToPay()
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({
      status: 'SUCCESS',
      ledger: 151,
      createdAt: 1_797_868_522,
    })
    vi.useFakeTimers()

    const promise = executeRelayerJob(job({ childSequence: 1 }))
    await vi.advanceTimersByTimeAsync(1500)
    const result = await promise

    expect(result.childSequence).toBe(2)
    expect(recordRelayerOutcomeMock).toHaveBeenCalledWith({
      type: 'child_paid',
      job: expect.objectContaining({ childSequence: 1 }),
      txHash: TX_HASH,
      ledger: 151,
      closedAt: new Date(1_797_868_522 * 1000),
    })
  })

  it('records a child refused on chain', async () => {
    readyToPay()
    serverMethods.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: TX_HASH,
    })
    serverMethods.getTransaction.mockResolvedValue({ status: 'FAILED' })
    vi.useFakeTimers()

    const promise = executeRelayerJob(job())
    await vi.advanceTimersByTimeAsync(1500)
    await promise

    expect(recordRelayerOutcomeMock).toHaveBeenCalledWith({
      type: 'child_failed',
      job: expect.objectContaining({ childSequence: 1 }),
      txHash: TX_HASH,
      detail: 'Refused on chain.',
    })
  })

  describe("when the executor account's sequence moved before the send", () => {
    // Another transaction from the executor account (a TTL extension, a
    // parallel run) landed between the preparation and the send. The
    // result is the SDK's own XDR, decoded as the RPC client decodes it.
    let badSequence: Record<string, unknown>
    beforeAll(async () => {
      const { xdr } = await vi.importActual<
        typeof import('@stellar/stellar-sdk')
      >('@stellar/stellar-sdk')
      const result = new xdr.TransactionResult({
        feeCharged: xdr.Int64.fromString('100'),
        result: xdr.TransactionResultResult.txBadSeq(),
        ext: new xdr.TransactionResultExt(0),
      })
      badSequence = {
        status: 'ERROR',
        hash: TX_HASH,
        errorResult: xdr.TransactionResult.fromXDR(
          result.toXDR('base64'),
          'base64'
        ),
      }
    })

    it('prepares again with a fresh sequence and pays once', async () => {
      readyToPay()
      serverMethods.sendTransaction
        .mockResolvedValueOnce(badSequence)
        .mockResolvedValueOnce({ status: 'PENDING', hash: TX_HASH })
      serverMethods.getTransaction.mockResolvedValue({
        status: 'SUCCESS',
        ledger: 151,
        createdAt: 1_797_868_522,
      })
      vi.useFakeTimers()

      const promise = executeRelayerJob(job())
      await vi.advanceTimersByTimeAsync(1500)
      const result = await promise

      expect(prepareRelayerExecutionMock).toHaveBeenCalledTimes(2)
      expect(serverMethods.sendTransaction).toHaveBeenCalledTimes(2)
      expect(result.childSequence).toBe(2)
      expect(recordRelayerOutcomeMock).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'child_paid', txHash: TX_HASH })
      )
      expect(recordRelayerOutcomeMock).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'child_failed' })
      )
    })

    it('hands the job back for the next run after a second one, counting and recording nothing', async () => {
      readyToPay()
      serverMethods.sendTransaction.mockResolvedValue(badSequence)

      const result = await executeRelayerJob(job())

      expect(serverMethods.sendTransaction).toHaveBeenCalledTimes(2)
      expect(result).toMatchObject({
        status: 'ready',
        childSequence: 1,
        consecutiveFailures: 0,
      })
      expect(result.txHash).toBeUndefined()
      expect(recordRelayerOutcomeMock).not.toHaveBeenCalled()
    })
  })

  it('records a child the contracts refused in simulation, in plain words and with no hash', async () => {
    readyToPay()
    prepareRelayerExecutionMock.mockRejectedValue(
      new Error(
        'HostError: Error(Contract, #10)\n\nEvent log (newest first): ...'
      )
    )

    await executeRelayerJob(job())

    expect(recordRelayerOutcomeMock).toHaveBeenCalledWith({
      type: 'child_failed',
      job: expect.objectContaining({ childSequence: 1 }),
      txHash: null,
      detail: "The treasury's balance of this asset is too low.",
    })
  })

  it('records no failed child when preparing the payment failed short of a contract refusal', async () => {
    readyToPay()
    prepareRelayerExecutionMock.mockRejectedValue(new Error('socket hang up'))

    const result = await executeRelayerJob(job())

    expect(result.status).toBe('failed')
    expect(serverMethods.sendTransaction).not.toHaveBeenCalled()
    expect(recordRelayerOutcomeMock).not.toHaveBeenCalled()
  })

  it('records a child already paid on chain, with no hash', async () => {
    queueIntentReads(
      { cancelled: false, execution_count: 1, max_executions: 5 },
      true
    )

    await executeRelayerJob(job())

    expect(recordRelayerOutcomeMock).toHaveBeenCalledWith({
      type: 'child_paid',
      job: expect.objectContaining({ childSequence: 1 }),
      txHash: null,
    })
  })

  it('records a cancellation found on chain', async () => {
    queueIntentReads(
      { cancelled: true, execution_count: 0, max_executions: 5 },
      false
    )

    await executeRelayerJob(job())

    expect(recordRelayerOutcomeMock).toHaveBeenCalledWith({
      type: 'cancelled',
      job: expect.objectContaining({ intentId: INTENT_ID }),
    })
  })

  it('records the window closing', async () => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 999 })

    await executeRelayerJob(job({ endLedger: 200, executionCount: 2 }))

    expect(recordRelayerOutcomeMock).toHaveBeenCalledWith({
      type: 'window_closed',
      job: expect.objectContaining({ executionCount: 2 }),
    })
  })

  it('records nothing before the window opens or while a child is not due', async () => {
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 50 })
    await executeRelayerJob(job({ startLedger: 100 }))
    serverMethods.getLatestLedger.mockResolvedValue({ sequence: 150 })
    await executeRelayerJob(job({ nextDueLedger: 160 }))

    expect(recordRelayerOutcomeMock).not.toHaveBeenCalled()
  })
})

describe('blockCancelledRelayerJob', () => {
  it('blocks a waiting job at once', async () => {
    getRelayerJobMock.mockResolvedValue(job({ status: 'ready' }))
    storeHolds(job({ status: 'ready' }))

    const result = await blockCancelledRelayerJob(SMART_ACCOUNT_ID, INTENT_ID)

    expect(result).toMatchObject({
      status: 'blocked',
      note: 'Scheduled intent is cancelled on-chain.',
    })
  })

  it.each(['executing', 'executed', 'blocked'] as const)(
    'leaves a job that is %s as it is',
    async (status) => {
      getRelayerJobMock.mockResolvedValue(job({ status }))
      storeHolds(job({ status, note: 'as before' }))

      const result = await blockCancelledRelayerJob(SMART_ACCOUNT_ID, INTENT_ID)

      expect(result).toMatchObject({ status, note: 'as before' })
    }
  )

  it('is fine with a schedule that was never queued', async () => {
    getRelayerJobMock.mockResolvedValue(null)

    await expect(
      blockCancelledRelayerJob(SMART_ACCOUNT_ID, INTENT_ID)
    ).resolves.toBeNull()
    expect(tryUpdateRelayerJobMock).not.toHaveBeenCalled()
  })
})
