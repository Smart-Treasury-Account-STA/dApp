import { eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { GET } from '@/app/api/treasuries/[smartAccountId]/upcoming/route'
import type { Database } from '@/lib/db'
import { payments, relayerJobs, treasuries } from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import {
  readIntent,
  readLatestLedger,
  readOnChainOwner,
} from '@/lib/payments/chain'
import { confirmOrder } from '@/lib/payments/store'
import {
  DEST,
  INTENT,
  LEDGER,
  OWNER,
  SA,
  SIGNER,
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
vi.mock('@/lib/payments/chain', () => ({
  fetchTransaction: vi.fn(),
  readIntent: vi.fn(),
  readLatestLedger: vi.fn(),
  readNonceUsed: vi.fn(),
  readOnChainOwner: vi.fn(),
}))
const readIntentMock = vi.mocked(readIntent)
const readLatestLedgerMock = vi.mocked(readLatestLedger)

function get(id = SA) {
  return GET(new Request(`https://app.test/api/treasuries/${id}/upcoming`), {
    params: Promise.resolve({ smartAccountId: id }),
  })
}

let close: () => Promise<void>
beforeAll(async () => {
  const { db, client } = await createTestDatabase()
  harness.db = db
  close = () => client.close()
})
afterAll(async () => {
  await close()
})
afterEach(() => {
  vi.useRealTimers()
})

beforeEach(async () => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await harness.db.delete(relayerJobs)
  await harness.db.delete(payments)
  await harness.db.delete(treasuries)
  await harness.db.insert(treasuries).values(treasuryRow())
  readRelayerSessionSubject.mockReturnValue(null)
  loadTreasurySigners.mockResolvedValue(new Set([OWNER, SIGNER]))
  readLatestLedgerMock.mockResolvedValue({
    ledger: LEDGER,
    closeTime: new Date(),
  })
  readIntentMock.mockResolvedValue({
    found: true,
    intent: {
      asset: USDC,
      destination: DEST,
      amount: 10n,
      start_ledger: LEDGER + 17_280,
      end_ledger: LEDGER + 40_000,
      interval_ledgers: 0,
      max_executions: 1,
      execution_count: 0,
      cancelled: false,
    },
  })
  await confirmOrder({
    smartAccountId: SA,
    kind: 'deferred',
    asset: USDC,
    recipients: [{ address: DEST, amount: '10' }],
    amount: 10n,
    intentId: INTENT,
    maxExecutions: 1,
    reference: 'Rent',
    createdTxHash: 'f'.repeat(64),
  })
})

describe('GET /upcoming', () => {
  it('is open without a session, with no reference', async () => {
    const response = await get()
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.schedules).toHaveLength(1)
    expect(body.schedules[0]).toMatchObject({
      destination: DEST,
      reference: null,
      queued: false,
    })
    expect(readIntentMock).toHaveBeenCalledWith(
      expect.objectContaining({ smartAccount: SA }),
      OWNER,
      INTENT
    )
  })

  it("gives a signer's session no reference", async () => {
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    const body = await (await get()).json()
    expect(body.schedules[0].reference).toBeNull()
  })

  it("gives the creator's session the reference", async () => {
    readRelayerSessionSubject.mockReturnValue(OWNER)
    const body = await (await get()).json()
    expect(body.schedules[0].reference).toBe('Rent')
  })

  it('gives the registry creator no reference once a recovery replaced them', async () => {
    readRelayerSessionSubject.mockReturnValue(OWNER)
    loadTreasurySigners.mockResolvedValue(new Set([SIGNER]))
    vi.mocked(readOnChainOwner).mockResolvedValue(SIGNER)
    const response = await get()
    expect(response.status).toBe(200)
    expect((await response.json()).schedules[0].reference).toBeNull()
  })

  it('gives the creator no reference when the chain cannot say they still hold it', async () => {
    readRelayerSessionSubject.mockReturnValue(OWNER)
    loadTreasurySigners.mockRejectedValue(new Error('rpc down'))
    const response = await get()
    expect(response.status).toBe(200)
    expect((await response.json()).schedules[0].reference).toBeNull()
    expect(console.error).toHaveBeenCalledWith(
      'Could not check that the creator still holds the treasury.',
      expect.any(Error)
    )
  })

  it('reads no signers for a session that is not the creator', async () => {
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    await get()
    expect(loadTreasurySigners).not.toHaveBeenCalled()
  })

  it('counts a queued schedule in committed', async () => {
    await harness.db.insert(relayerJobs).values({
      smartAccountId: SA,
      intentId: INTENT,
      childSequence: 1,
      startLedger: LEDGER + 17_280,
      endLedger: LEDGER + 40_000,
      maxExecutions: 1,
      executionCount: 0,
      status: 'scheduled',
      note: '',
      intervalLedgers: 0,
      nextDueLedger: LEDGER + 17_280,
      consecutiveFailures: 0,
    })
    const body = await (await get()).json()
    expect(body.committed).toEqual([{ asset: USDC, amount: '10' }])
  })

  it('is 404 for a treasury the registry does not have', async () => {
    expect(
      (await get('CAUJFJSDFQF4ZX4UWFAEGGPWT4DHPK47HWV3YSDNXVXRFSXB37JUVRY4'))
        .status
    ).toBe(404)
  })

  describe('chain reads, at most one round per treasury per minute', () => {
    // Before the database's own clock, which stamps the orders' rows.
    const T0 = Date.parse('2026-01-04T12:00:00.000Z')
    const at = (ms: number) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(ms)
    }
    const rounds = () => readLatestLedgerMock.mock.calls.length

    it('serves a second request within the minute from the first round', async () => {
      at(T0)
      const first = await (await get()).json()
      at(T0 + 59_999)
      const second = await get()

      expect(second.status).toBe(200)
      expect(await second.json()).toEqual(first)
      expect(first.schedules).toHaveLength(1)
      expect(rounds()).toBe(1)
      expect(readIntentMock).toHaveBeenCalledTimes(1)
    })

    it('reads the chain again once the minute has passed', async () => {
      at(T0)
      await get()
      at(T0 + 60_000)
      await get()

      expect(rounds()).toBe(2)
      expect(readIntentMock).toHaveBeenCalledTimes(2)
    })

    it('makes one round for two concurrent requests on a cold cache', async () => {
      at(T0)
      const responses = await Promise.all([get(), get()])

      expect(rounds()).toBe(1)
      expect(readIntentMock).toHaveBeenCalledTimes(1)
      const statuses = responses.map((response) => response.status)
      expect(statuses).toContain(200)
      for (const status of statuses) expect([200, 503]).toContain(status)
    })

    it('shares one round between the creator and anyone, the reference for the creator only', async () => {
      at(T0)
      readRelayerSessionSubject.mockReturnValue(OWNER)
      const creator = await (await get()).json()
      readRelayerSessionSubject.mockReturnValue(null)
      const anyone = await (await get()).json()

      expect(rounds()).toBe(1)
      expect(creator.schedules[0].reference).toBe('Rent')
      expect(anyone.schedules[0].reference).toBeNull()
    })

    it('makes no second round within the minute after a failed one', async () => {
      at(T0)
      readLatestLedgerMock.mockRejectedValueOnce(new Error('rpc down'))
      expect((await get()).status).toBe(502)
      at(T0 + 30_000)
      const next = await get()

      expect(next.status).toBe(503)
      expect(next.headers.get('retry-after')).toBe('30')
      expect(await next.json()).toEqual({
        error: 'The upcoming payments are loading. Try again shortly.',
      })
      expect(rounds()).toBe(1)
    })

    it('serves the last good round when a later one fails', async () => {
      at(T0)
      const first = await (await get()).json()
      at(T0 + 60_000)
      readLatestLedgerMock.mockRejectedValueOnce(new Error('rpc down'))
      const stale = await get()

      expect(stale.status).toBe(200)
      expect(await stale.json()).toEqual(first)
      expect(rounds()).toBe(2)
    })

    it('lists a schedule recorded since the round from its stored terms, without reading it', async () => {
      at(T0)
      await get()
      const second = 'b'.repeat(64)
      at(T0 + 5_000)
      await confirmOrder({
        smartAccountId: SA,
        kind: 'recurring',
        asset: USDC,
        recipients: [{ address: DEST, amount: '25' }],
        amount: 25n,
        intentId: second,
        startLedger: LEDGER + 17_280,
        endLedger: LEDGER + 400_000,
        intervalLedgers: 120_960,
        maxExecutions: 3,
        createdTxHash: 'e'.repeat(64),
      })
      at(T0 + 10_000)
      const body = await (await get()).json()

      expect(rounds()).toBe(1)
      expect(readIntentMock).not.toHaveBeenCalledWith(
        expect.anything(),
        OWNER,
        second
      )
      expect(body.schedules).toHaveLength(2)
      expect(
        body.schedules.find(
          (schedule: { amount: string }) => schedule.amount === '25'
        )
      ).toMatchObject({ executionCount: 0, maxExecutions: 3 })
    })
  })

  describe('which schedules it lists', () => {
    async function schedule(index: number, overrides = {}) {
      const intentId = index.toString(16).padStart(2, '0').repeat(32)
      await confirmOrder({
        smartAccountId: SA,
        kind: 'recurring',
        asset: USDC,
        recipients: [{ address: DEST, amount: '10' }],
        amount: 10n,
        intentId,
        startLedger: LEDGER + 100 + index,
        endLedger: LEDGER + 40_000,
        intervalLedgers: 120_960,
        maxExecutions: 1,
        createdTxHash: intentId,
        ...overrides,
      })
      return intentId
    }
    function relayerJob(intentId: string, status: 'executed' | 'blocked') {
      return harness.db.insert(relayerJobs).values({
        smartAccountId: SA,
        intentId,
        childSequence: 2,
        startLedger: LEDGER,
        endLedger: LEDGER + 40_000,
        maxExecutions: 1,
        executionCount: 1,
        status,
        note: '',
        intervalLedgers: 0,
        nextDueLedger: null,
        consecutiveFailures: 0,
      })
    }
    const readIds = () => readIntentMock.mock.calls.map(([, , id]) => id)

    it('lists a new schedule after 20 the relayer finished, without reading those', async () => {
      for (let index = 1; index <= 20; index += 1) {
        await relayerJob(
          await schedule(index),
          index % 2 ? 'executed' : 'blocked'
        )
      }
      const fresh = await schedule(40)

      const body = await (await get()).json()

      expect(readIds().sort()).toEqual([INTENT, fresh].sort())
      expect(body.schedules).toHaveLength(2)
    })

    it('stops listing a schedule its round reads as fully paid', async () => {
      const paid = await schedule(1)
      readIntentMock.mockImplementation(async (_contracts, _source, id) => ({
        found: true,
        intent: {
          asset: USDC,
          destination: DEST,
          amount: 10n,
          start_ledger: LEDGER + 17_280,
          end_ledger: LEDGER + 40_000,
          interval_ledgers: 0,
          max_executions: 1,
          execution_count: id === paid ? 1 : 0,
          cancelled: false,
        },
      }))
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse('2027-01-04T12:00:00.000Z'))
      await get()
      vi.setSystemTime(Date.parse('2027-01-04T12:01:00.000Z'))
      readIntentMock.mockClear()

      await get()

      expect(readIds()).toEqual([INTENT])
      const [row] = await harness.db
        .select()
        .from(payments)
        .where(eq(payments.intentId, paid))
      expect(row.finishedAt).not.toBeNull()
    })

    it('keeps listing a recent schedule the RPC does not know yet', async () => {
      readIntentMock.mockResolvedValue({ found: false })
      await get()
      const [row] = await harness.db
        .select()
        .from(payments)
        .where(eq(payments.intentId, INTENT))
      expect(row.finishedAt).toBeNull()
    })

    it('reads at most 20, soonest due first', async () => {
      const ids: string[] = []
      for (let index = 25; index >= 1; index -= 1)
        ids.unshift(await schedule(index))

      await get()

      // By first due ledger; the order recorded without one comes last.
      expect(readIds().sort()).toEqual(ids.slice(0, 20).sort())
    })
  })

  it('answers 502 when the chain cannot be read', async () => {
    readLatestLedgerMock.mockRejectedValue(new Error('rpc down'))
    const response = await get()
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({
      error: 'Could not load the upcoming payments. Try again.',
    })
  })
})
