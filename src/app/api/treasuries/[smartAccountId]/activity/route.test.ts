import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { GET } from '@/app/api/treasuries/[smartAccountId]/activity/route'
import type { Database } from '@/lib/db'
import { payments, treasuries, treasuryActivity } from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import { readOnChainOwner } from '@/lib/payments/chain'
import { upsertActivity } from '@/lib/payments/store'
import {
  OWNER,
  SA,
  SIGNER,
  STRANGER,
  USDC,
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

function get(query = '') {
  return GET(
    new Request(`https://app.test/api/treasuries/${SA}/activity${query}`),
    { params: Promise.resolve({ smartAccountId: SA }) }
  )
}

async function seed() {
  for (const [index, kind] of (
    ['deposit', 'deposit', 'change'] as const
  ).entries()) {
    await upsertActivity({
      smartAccountId: SA,
      kind,
      status: 'validated',
      asset: kind === 'deposit' ? USDC : null,
      amount: kind === 'deposit' ? 1n : null,
      action: kind === 'change' ? 'guardian_added' : null,
      eventId: kind === 'change' ? `${'e'.repeat(64)}:0:0` : null,
      txHash: String(index).repeat(64),
      occurredAt: new Date(Date.UTC(2026, 11, 1 + index)),
    })
  }
}

describe('GET /activity', () => {
  it("is the creator's only: 403 for a signer and a stranger", async () => {
    for (const subject of [SIGNER, STRANGER]) {
      readRelayerSessionSubject.mockReturnValue(subject)
      expect((await get()).status).toBe(403)
    }
    expect(loadTreasurySigners).not.toHaveBeenCalled()
  })

  it('refuses the registry creator once a recovery replaced them as signer and owner', async () => {
    await seed()
    loadTreasurySigners.mockResolvedValue(new Set([SIGNER]))
    vi.mocked(readOnChainOwner).mockResolvedValue(SIGNER)
    const response = await get()
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({
      error: 'You are not allowed to use this treasury.',
    })
  })

  it('serves the creator who is the on-chain owner but no longer a signer', async () => {
    await seed()
    loadTreasurySigners.mockResolvedValue(new Set([SIGNER]))
    vi.mocked(readOnChainOwner).mockResolvedValue(OWNER)
    expect((await get()).status).toBe(200)
  })

  it('refuses the creator when the chain cannot be read', async () => {
    await seed()
    loadTreasurySigners.mockRejectedValue(new Error('rpc down'))
    const response = await get()
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({
      error: 'Could not check access to this treasury. Try again.',
    })
  })

  it('lists newest first and pages with nextBefore', async () => {
    await seed()
    const first = await (await get('?limit=2')).json()
    expect(first.items.map((row: { kind: string }) => row.kind)).toEqual([
      'change',
      'deposit',
    ])
    const { occurredAt, id } = first.nextBefore
    const second = await (
      await get(
        `?limit=2&beforeAt=${encodeURIComponent(occurredAt)}&beforeId=${id}`
      )
    ).json()
    expect(second.items).toHaveLength(1)
    expect(second.nextBefore).toBeNull()
  })

  it('filters by kind', async () => {
    await seed()
    const body = await (await get('?filter=changes')).json()
    expect(body.items).toHaveLength(1)
    expect(body.items[0].action).toBe('guardian_added')
  })

  it.each([
    [
      '?filter=everything',
      'Filter must be all, payments, deposits or changes.',
    ],
    ['?limit=0', 'Limit must be 1 to 100.'],
    ['?limit=101', 'Limit must be 1 to 100.'],
    ['?beforeAt=2026-12-01', 'Send both beforeAt and beforeId, or neither.'],
  ])('refuses %s with 400', async (query, error) => {
    const response = await get(query)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error })
  })
})
