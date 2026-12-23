import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { POST } from '@/app/api/treasuries/[smartAccountId]/intents/[intentId]/cancel/route'
import type { Database } from '@/lib/db'
import { payments, treasuries, treasuryActivity } from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import { fetchTransaction } from '@/lib/payments/chain'
import { confirmOrder } from '@/lib/payments/store'
import {
  DEST,
  INTENT,
  OWNER,
  SA,
  SIGNER,
  STRANGER,
  USDC,
  callEnvelope,
  events,
  hashOf,
  succeeded,
  treasuryRow,
} from '@/lib/payments/syntheticTransactions.fixture'
import { blockCancelledRelayerJob } from '@/lib/relayer/executor'

const harness = vi.hoisted(() => ({ db: null as unknown as Database }))
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  getDb: () => harness.db,
}))
const readRelayerSessionSubject = vi.hoisted(() => vi.fn())
vi.mock('@/lib/relayer/auth', () => ({ readRelayerSessionSubject }))
const loadTreasurySigners = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth/treasuryAccess', () => ({ loadTreasurySigners }))
vi.mock('@/lib/treasuryRegistry/resolveContracts', () => ({
  resolveTreasuryContracts: vi.fn(async () => ({})),
}))
vi.mock('@/lib/payments/chain', () => ({
  fetchTransaction: vi.fn(),
  readIntent: vi.fn(),
  readLatestLedger: vi.fn(),
  readNonceUsed: vi.fn(),
  readOnChainOwner: vi.fn(),
}))
vi.mock('@/lib/relayer/executor', () => ({
  blockCancelledRelayerJob: vi.fn(),
  enqueueRelayerJob: vi.fn(),
}))

let close: () => Promise<void>
beforeAll(async () => {
  const { db, client } = await createTestDatabase()
  harness.db = db
  close = () => client.close()
})
afterAll(async () => {
  await close()
})

beforeEach(async () => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await harness.db.delete(treasuryActivity)
  await harness.db.delete(payments)
  await harness.db.delete(treasuries)
  await harness.db.insert(treasuries).values(treasuryRow())
  readRelayerSessionSubject.mockReturnValue(OWNER)
  loadTreasurySigners.mockResolvedValue(new Set([OWNER, SIGNER]))
})

const activity = () => harness.db.select().from(treasuryActivity)

const fetchTransactionMock = vi.mocked(fetchTransaction)
const envelope = callEnvelope('cancel_scheduled_payment', [])

function post(intentId: string, body: unknown = { txHash: hashOf(envelope) }) {
  return POST(
    new Request(
      `https://app.test/api/treasuries/${SA}/intents/${intentId}/cancel`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }
    ),
    { params: Promise.resolve({ smartAccountId: SA, intentId }) }
  )
}

function schedule() {
  return confirmOrder({
    smartAccountId: SA,
    kind: 'recurring',
    asset: USDC,
    recipients: [{ address: DEST, amount: '10' }],
    amount: 10n,
    intentId: INTENT,
    maxExecutions: 4,
    reference: 'Rent',
    createdTxHash: 'f'.repeat(64),
  })
}

describe('POST /intents/[intentId]/cancel', () => {
  it('lets a signer record a verified cancel by its intent, without the reference', async () => {
    const order = await schedule()
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.intentCancelled()])
    )
    const response = await post(INTENT)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.order).toMatchObject({
      id: order.id,
      cancelTxHash: hashOf(envelope),
      reference: null,
    })
    expect(vi.mocked(blockCancelledRelayerJob)).toHaveBeenCalledWith(SA, INTENT)
  })

  it('is 400 for an intent the transaction did not cancel, writing nothing', async () => {
    await schedule()
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.intentCancelled('cd'.repeat(32))])
    )
    const response = await post(INTENT)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'The transaction did not cancel this schedule.',
    })
    expect(await activity()).toHaveLength(0)
    expect(vi.mocked(blockCancelledRelayerJob)).not.toHaveBeenCalled()
  })

  it('is 403 for a stranger, reading and writing nothing', async () => {
    await schedule()
    readRelayerSessionSubject.mockReturnValue(STRANGER)
    expect((await post(INTENT)).status).toBe(403)
    expect(fetchTransactionMock).not.toHaveBeenCalled()
    expect(await activity()).toHaveLength(0)
  })

  it('is 400 for something that is not an intent id, reading nothing', async () => {
    const response = await post('not-an-intent')
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'Send the intent id (64 hex characters).',
    })
    expect(fetchTransactionMock).not.toHaveBeenCalled()
  })

  it('is 400 without a transaction hash', async () => {
    const response = await post(INTENT, { txHash: 'nope' })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'Send the transaction hash (64 hex characters).',
    })
  })
})
