import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { POST } from '@/app/api/treasuries/[smartAccountId]/deposits/route'
import type { Database } from '@/lib/db'
import { payments, treasuries, treasuryActivity } from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import { fetchTransaction } from '@/lib/payments/chain'
import {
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
const envelope = callEnvelope('transfer', [], { contract: USDC })

function post(body: unknown = { txHash: hashOf(envelope) }) {
  return POST(
    new Request(`https://app.test/api/treasuries/${SA}/deposits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ smartAccountId: SA }) }
  )
}

describe('POST /deposits', () => {
  it('lets a signer record a verified deposit', async () => {
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.transfer(USDC, STRANGER, SA, 10n)])
    )
    const response = await post()
    expect(await response.json()).toEqual({ recorded: 1 })
    expect(await activity()).toHaveLength(1)
  })

  it('is 401 without a session and 403 for a stranger, writing nothing', async () => {
    readRelayerSessionSubject.mockReturnValue(null)
    expect((await post()).status).toBe(401)
    readRelayerSessionSubject.mockReturnValue(STRANGER)
    expect((await post()).status).toBe(403)
    expect(fetchTransactionMock).not.toHaveBeenCalled()
    expect(await activity()).toHaveLength(0)
  })

  it('answers 400 with the reason when the transaction deposited nothing', async () => {
    fetchTransactionMock.mockResolvedValue(succeeded(envelope, []))
    const response = await post()
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'The transaction made no deposit into this treasury.',
    })
  })
})
