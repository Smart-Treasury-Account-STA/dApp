import { Address, Keypair } from '@stellar/stellar-sdk'
import type { rpc } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { eq } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import type { Database } from '@/lib/db'
import {
  activityCursors,
  payments,
  relayerJobs,
  treasuries,
  treasuryActivity,
} from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import {
  fetchTransaction,
  readEventPage,
  readIntentsLiveUntil,
  readLedgerWindow,
  sendIntentTtlExtension,
} from '@/lib/payments/chain'
import type { EventPageStart } from '@/lib/payments/chain'
import { verificationError } from '@/lib/payments/envelope'
import { PAGE_LIMIT, runActivityIndex } from '@/lib/payments/indexer'
import {
  confirmOrder,
  getActivityCursors,
  recordClaim,
  saveActivityCursor,
} from '@/lib/payments/store'
import {
  DEST,
  LEDGER,
  SA,
  STRANGER,
  USDC,
  events,
  hashOf,
  rpcEvent,
  splitEnvelope,
  succeeded,
  transferEnvelope,
  treasuryRow,
  unknownToRpc,
} from '@/lib/payments/syntheticTransactions.fixture'
import { sendRelayerAlert } from '@/lib/relayer/alerts'
import { getExecutorKeypair } from '@/lib/relayer/executor'
import { RelayerConfigError } from '@/lib/relayer/limits'

const harness = vi.hoisted(() => ({ db: null as unknown as Database }))
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  getDb: () => harness.db,
}))
vi.mock('@/lib/payments/chain', () => ({
  fetchTransaction: vi.fn(),
  readEventPage: vi.fn(),
  readIntent: vi.fn(),
  readIntentsLiveUntil: vi.fn(),
  readLatestLedger: vi.fn(),
  readLedgerWindow: vi.fn(),
  readNonceUsed: vi.fn(),
  readOnChainOwner: vi.fn(),
  sendIntentTtlExtension: vi.fn(),
}))
vi.mock('@/lib/relayer/executor', () => ({
  blockCancelledRelayerJob: vi.fn(),
  enqueueRelayerJob: vi.fn(),
  getExecutorKeypair: vi.fn(),
}))
vi.mock('@/lib/relayer/alerts', () => ({ sendRelayerAlert: vi.fn() }))

const windowMock = vi.mocked(readLedgerWindow)
// The pages the RPC serves, as event lists; the latest ledger the events
// node reports with them is `eventsNodeLatest`.
const pageMock =
  vi.fn<
    (
      filters: rpc.Api.EventFilter[],
      start: EventPageStart,
      limit: number
    ) => Promise<rpc.Api.EventResponse[]>
  >()
let eventsNodeLatest = 5_500
const fetchMock = vi.mocked(fetchTransaction)
const liveUntilMock = vi.mocked(readIntentsLiveUntil)
/** Every intent read lives to `ledger`. */
const everyIntentLivesUntil = (ledger: number) =>
  liveUntilMock.mockImplementation(async (intents) => intents.map(() => ledger))
const extendMock = vi.mocked(sendIntentTtlExtension)
const keypairMock = vi.mocked(getExecutorKeypair)
const alertMock = vi.mocked(sendRelayerAlert)

const OTHER_SA = 'CAUJFJSDFQF4ZX4UWFAEGGPWT4DHPK47HWV3YSDNXVXRFSXB37JUVRY4'
const EXECUTOR = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3))
const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)
/** 120 ledgers past the oldest the window below reports. */
const EARLIEST = 1_120
const FLOODED = 1_500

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
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await harness.db.delete(treasuryActivity)
  await harness.db.delete(relayerJobs)
  await harness.db.delete(payments)
  await harness.db.delete(activityCursors)
  await harness.db.delete(treasuries)
  await harness.db.insert(treasuries).values(treasuryRow())
  windowMock.mockResolvedValue({ oldest: 1_000, latest: 5_500 })
  pageMock.mockResolvedValue([])
  eventsNodeLatest = 5_500
  vi.mocked(readEventPage).mockImplementation(
    async (filters, start, limit) => ({
      events: await pageMock(filters, start, limit),
      latestLedger: eventsNodeLatest,
    })
  )
  keypairMock.mockReturnValue(EXECUTOR)
})

type Filters = rpc.Api.EventFilter[]
const isTransfer = (filters: Filters) => filters[0].topics !== undefined
const treasuryOf = (filters: Filters) => filters[0].contractIds?.[0]
const streamOf = (filters: Filters) =>
  isTransfer(filters) ? 'transfer' : 'contract'
/** Contract filters name the treasury first; transfer filters carry it as
 * the `to` topic. */
const belongsTo = (filters: Filters, smartAccountId: string) =>
  isTransfer(filters)
    ? filters[0].topics?.[0][2] ===
      new Address(smartAccountId).toScVal().toXDR('base64')
    : treasuryOf(filters) === smartAccountId

/** The page requests one stream made, as [start, end] or the cursor. */
function requests(stream: 'contract' | 'transfer', smartAccountId = SA) {
  return pageMock.mock.calls
    .filter(
      ([filters]) =>
        streamOf(filters) === stream && belongsTo(filters, smartAccountId)
    )
    .map(([, start]) =>
      'cursor' in start ? start.cursor : [start.startLedger, start.endLedger]
    )
}

/** A deposit of `amount` USDC in its own transaction. */
function deposit(index: number, ledger = FLOODED, amount = 1n) {
  return rpcEvent(events.transfer(USDC, STRANGER, SA, amount), {
    txHash: index.toString(16).padStart(64, '0'),
    ledger,
    eventIndex: index,
  })
}

/** Serves `stream`'s events like the RPC: in order, at most `limit`. */
function serve(stream: 'contract' | 'transfer', all: rpc.Api.EventResponse[]) {
  return async (filters: Filters, start: EventPageStart, limit: number) => {
    if (streamOf(filters) !== stream) return []
    const selected =
      'cursor' in start
        ? all.filter((event) => event.id > start.cursor)
        : all.filter(
            (event) =>
              event.ledger >= start.startLedger &&
              event.ledger < start.endLedger
          )
    return selected.slice(0, limit)
  }
}

/**
 * A clock that stands still until the `nth` transfer page is read, then
 * jumps past any budget: that page's first transaction is recorded, and
 * the pass stops before the next one.
 */
function slowTransferPage(
  serving: ReturnType<typeof serve>,
  nth: number
): { now: () => number } {
  let clock = 0
  let reads = 0
  pageMock.mockImplementation(async (filters, start, limit) => {
    if (isTransfer(filters)) {
      reads += 1
      if (reads === nth) clock = 1_000_000
    }
    return serving(filters, start, limit)
  })
  return { now: () => clock }
}

async function depositRows() {
  return (await harness.db.select().from(treasuryActivity)).filter(
    (row) => row.kind === 'deposit'
  )
}

describe('runActivityIndex: ranges and cursors', () => {
  it('starts 120 ledgers past the oldest one the RPC holds and reads 2000-ledger ranges through the latest, per stream', async () => {
    // The RPC prunes as a pass runs: testnet refused a start at the
    // oldest ledger getHealth had just reported (2026-12-21).
    const result = await runActivityIndex()
    const ranges = [
      [1_120, 3_120],
      [3_120, 5_120],
      [5_120, 5_501],
    ]
    expect(requests('contract')).toEqual(ranges)
    expect(requests('transfer')).toEqual(ranges)
    expect(await getActivityCursors(SA)).toEqual({
      contract: { ledger: 5_500, pagingCursor: null },
      transfer: { ledger: 5_500, pagingCursor: null },
    })
    expect(result.treasuries).toEqual([
      { smartAccountId: SA, cursor: 5_500, recorded: 0, error: null },
    ])
  })

  it('resumes each stream after its own cursor', async () => {
    await saveActivityCursor(SA, 'contract', {
      ledger: 5_000,
      pagingCursor: null,
    })
    await saveActivityCursor(SA, 'transfer', {
      ledger: 4_000,
      pagingCursor: null,
    })
    await runActivityIndex()
    expect(requests('contract')).toEqual([[5_001, 5_501]])
    expect(requests('transfer')).toEqual([[4_001, 5_501]])
  })

  it("reads the treasury's own contracts apart from token transfers into it, every treasury's contracts first", async () => {
    await harness.db
      .insert(treasuries)
      .values({ ...treasuryRow(), smartAccountId: OTHER_SA })
    await runActivityIndex()
    const calls = pageMock.mock.calls.map(([filters]) => filters)
    expect(calls.slice(0, 6).every((filters) => !isTransfer(filters))).toBe(
      true
    )
    expect(calls.slice(6).every(isTransfer)).toBe(true)
    expect(calls.find((filters) => belongsTo(filters, SA))).toEqual([
      {
        type: 'contract',
        contractIds: [
          SA,
          treasuryRow().policyEngineId,
          treasuryRow().intentRegistryId,
          treasuryRow().recoveryManagerId,
        ],
      },
    ])
    const transfer = calls.find(
      (filters) => isTransfer(filters) && belongsTo(filters, SA)
    )
    expect(transfer).toHaveLength(1)
    expect(transfer?.[0].contractIds).toContain(USDC)
    expect(transfer?.[0].topics).toHaveLength(2)
  })

  it('ends a range at the latest ledger the events node has, when it lags getHealth', async () => {
    // A load-balanced RPC: getEvents answers from a node 100 ledgers behind.
    eventsNodeLatest = 5_400
    await runActivityIndex()
    expect((await getActivityCursors(SA)).transfer?.ledger).toBe(5_400)
    expect((await getActivityCursors(SA)).contract?.ledger).toBe(5_400)

    eventsNodeLatest = 5_500
    pageMock.mockImplementation(serve('transfer', [deposit(0, 5_450)]))
    await runActivityIndex()
    expect(await depositRows()).toHaveLength(1)
  })

  it('keeps the cursor of a stream that fails at its last whole page, and goes on with the other treasuries', async () => {
    await harness.db
      .insert(treasuries)
      .values({ ...treasuryRow(), smartAccountId: OTHER_SA })
    pageMock.mockImplementation(async (filters, start) => {
      if (
        treasuryOf(filters) === SA &&
        'startLedger' in start &&
        start.startLedger === 3_120
      ) {
        throw new Error('rpc down')
      }
      return []
    })
    const result = await runActivityIndex()
    expect((await getActivityCursors(SA)).contract?.ledger).toBe(3_119)
    expect((await getActivityCursors(OTHER_SA)).contract?.ledger).toBe(5_500)
    expect(result.treasuries).toContainEqual({
      smartAccountId: SA,
      cursor: 3_119,
      recorded: 0,
      error: 'contract: rpc down',
    })
  })

  it('starts no page once its time budget is spent', async () => {
    const result = await runActivityIndex({ budgetMs: 0 })
    expect(pageMock).not.toHaveBeenCalled()
    expect(result.treasuries[0].cursor).toBeNull()
  })
})

describe('runActivityIndex: a ledger holding more than a page', () => {
  it(`records a ledger of PAGE_LIMIT + 1 (${PAGE_LIMIT + 1}) deposits across pages and ends past it`, async () => {
    const flood = Array.from({ length: PAGE_LIMIT + 1 }, (_, index) =>
      deposit(index)
    )
    pageMock.mockImplementation(serve('transfer', flood))
    const result = await runActivityIndex()
    expect(requests('transfer').slice(0, 2)).toEqual([
      [1_120, 3_120],
      [1_500, 3_500],
    ])
    expect(requests('transfer')[2]).toBe(flood[PAGE_LIMIT - 2].id)
    expect(await depositRows()).toHaveLength(PAGE_LIMIT + 1)
    expect(result.treasuries[0].recorded).toBe(PAGE_LIMIT + 1)
    expect((await getActivityCursors(SA)).transfer).toEqual({
      ledger: 5_500,
      pagingCursor: null,
    })
  }, 30_000)

  it('never cuts a transaction at the page edge: its deposits are summed whole', async () => {
    // A 4-event page ends after the first transfer of the fourth
    // transaction; its second transfer is the fifth event.
    const straddling = [
      deposit(0),
      deposit(1),
      deposit(2),
      deposit(3),
      { ...deposit(4, FLOODED, 4n), txHash: deposit(3).txHash },
    ]
    pageMock.mockImplementation(serve('transfer', straddling))
    await runActivityIndex({ pageLimit: 4 })
    const rows = await depositRows()
    expect(rows).toHaveLength(4)
    expect(rows.find((row) => row.txHash === deposit(3).txHash)?.amount).toBe(
      '5'
    )
  })

  it('leaves the next ledger a cursor page reaches to the next range', async () => {
    const flood = [
      deposit(0),
      deposit(1),
      deposit(2),
      deposit(3),
      deposit(4, FLOODED + 7),
    ]
    pageMock.mockImplementation(serve('transfer', flood))
    await runActivityIndex({ pageLimit: 3 })
    expect(requests('transfer')).toEqual([
      [1_120, 3_120],
      [1_500, 3_500],
      flood[1].id,
      [1_501, 3_501],
      [3_501, 5_501],
    ])
    expect(await depositRows()).toHaveLength(5)
  })

  it('reads the rest of the ledger alone when the cursor scan is refused', async () => {
    const flood = [deposit(0), deposit(1), deposit(2), deposit(3)]
    const served = serve('transfer', flood)
    pageMock.mockImplementation(async (filters, start, limit) => {
      if ('cursor' in start) {
        // What the SDK throws, as seen on both networks (2026-12-22).
        throw {
          code: -32001,
          message: '[-32001] request exceeded processing limit threshold',
        }
      }
      return served(filters, start, limit)
    })
    await runActivityIndex({ pageLimit: 3 })
    expect(requests('transfer')).toEqual([
      [1_120, 3_120],
      [1_500, 3_500],
      flood[1].id,
      [1_500, 1_501],
      [1_501, 3_501],
      [3_501, 5_501],
    ])
    expect(pageMock.mock.calls[pageMock.mock.calls.length - 3][2]).toBe(10_000)
    expect(await depositRows()).toHaveLength(4)
  })

  it('resumes inside the ledger, from the stored paging cursor, after a run that ran out of time', async () => {
    const flood = Array.from({ length: 6 }, (_, index) => deposit(index))
    // The first page holds no whole ledger; the second, inside the flooded
    // ledger, runs out of time after its first deposit.
    const { now } = slowTransferPage(serve('transfer', flood), 2)
    await runActivityIndex({ pageLimit: 4, budgetMs: 100, now })
    const stored = (await getActivityCursors(SA)).transfer
    expect(stored).toEqual({ ledger: 1_499, pagingCursor: flood[0].id })
    expect(await depositRows()).toHaveLength(1)

    pageMock.mockClear()
    await runActivityIndex({ pageLimit: 4 })
    expect(requests('transfer')[0]).toBe(stored?.pagingCursor)
    expect(await depositRows()).toHaveLength(6)
  })

  it('does not let a flooded treasury stop the next one in the same run', async () => {
    await harness.db
      .insert(treasuries)
      .values({ ...treasuryRow(), smartAccountId: OTHER_SA })
    const endless = Array.from({ length: 200 }, (_, index) => deposit(index))
    const flooded = serve('transfer', endless)
    pageMock.mockImplementation(async (filters, start, limit) =>
      belongsTo(filters, SA) ? flooded(filters, start, limit) : []
    )
    const result = await runActivityIndex({ pageLimit: 3, maxPages: 5 })
    expect((await getActivityCursors(OTHER_SA)).transfer).toEqual({
      ledger: 5_500,
      pagingCursor: null,
    })
    expect((await getActivityCursors(OTHER_SA)).contract?.ledger).toBe(5_500)
    expect((await getActivityCursors(SA)).contract?.ledger).toBe(5_500)
    expect(result.treasuries.find((t) => t.smartAccountId === SA)?.cursor).toBe(
      FLOODED - 1
    )
  })

  it('keeps the paging cursor, and reads nothing else, when a cursor read fails another way', async () => {
    const flood = [deposit(0), deposit(1), deposit(2), deposit(3)]
    const served = serve('transfer', flood)
    pageMock.mockImplementation(async (filters, start, limit) => {
      if ('cursor' in start) throw new Error('socket hang up')
      return served(filters, start, limit)
    })
    const result = await runActivityIndex({ pageLimit: 3 })
    expect(requests('transfer')).toEqual([
      [1_120, 3_120],
      [1_500, 3_500],
      flood[1].id,
    ])
    expect((await getActivityCursors(SA)).transfer).toEqual({
      ledger: 1_499,
      pagingCursor: flood[1].id,
    })
    expect(result.treasuries[0].error).toBe('transfer: socket hang up')
  })

  it('stops between ledgers at a ledger boundary, so the next pass resumes with a range', async () => {
    const spread = [deposit(0, 1_200), deposit(1, 1_300), deposit(2, 1_400)]
    const { now } = slowTransferPage(serve('transfer', spread), 1)
    await runActivityIndex({ budgetMs: 100, now })
    expect(await depositRows()).toHaveLength(1)
    expect((await getActivityCursors(SA)).transfer).toEqual({
      ledger: 1_299,
      pagingCursor: null,
    })
  })
})

describe('runActivityIndex: a flood cannot starve the rest of the pass', () => {
  const later = new Date('2030-01-01T00:00:00Z')
  const endless = Array.from({ length: 400 }, (_, index) => deposit(index))

  it('settles pending claims and extends intents before reading deposits', async () => {
    const envelope = transferEnvelope(7n)
    await recordClaim({
      smartAccountId: SA,
      kind: 'transfer',
      asset: USDC,
      recipients: [{ address: DEST, amount: '25000000' }],
      amount: 25_000_000n,
      nonce: 7n,
      createdTxHash: hashOf(envelope),
    })
    fetchMock.mockResolvedValue(succeeded(envelope, [events.payOk(7n)]))
    const id = '01'.repeat(32)
    await confirmOrder({
      smartAccountId: SA,
      kind: 'recurring',
      asset: USDC,
      recipients: [{ address: DEST, amount: '10' }],
      amount: 10n,
      intentId: id,
      endLedger: LEDGER,
      maxExecutions: 4,
      createdTxHash: id,
    })
    everyIntentLivesUntil(5_600)
    extendMock.mockResolvedValue('f'.repeat(64))
    pageMock.mockImplementation(serve('transfer', endless))
    let clock = 0
    const result = await runActivityIndex({
      budgetMs: 200,
      now: () => (clock += 1),
      pageLimit: 3,
      maxPages: 1_000,
    })
    // The flood ran the transfer stream to the end of the budget...
    expect((await getActivityCursors(SA)).transfer?.pagingCursor).not.toBeNull()
    // ...after the claim was settled and the intent extended.
    const claim = (await harness.db.select().from(payments)).find(
      (row) => row.nonce === '7'
    )
    expect(claim?.status).toBe('validated')
    expect(result.ttl.extended).toEqual([id])
  })

  it("lets a contract flood on the last treasury take only the contract phase, not the first treasury's deposits", async () => {
    await harness.db
      .insert(treasuries)
      .values({ ...treasuryRow(), smartAccountId: OTHER_SA, createdAt: later })
    const payments = Array.from({ length: 400 }, (_, index) =>
      rpcEvent(events.payOk(BigInt(index + 1)), {
        txHash: (index + 1).toString(16).padStart(64, '0'),
        ledger: FLOODED,
        eventIndex: index,
      })
    )
    const flooded = serve('contract', payments)
    pageMock.mockImplementation(async (filters, start, limit) =>
      !isTransfer(filters) && belongsTo(filters, SA)
        ? flooded(filters, start, limit)
        : []
    )
    let clock = 0
    const result = await runActivityIndex({
      budgetMs: 200,
      now: () => (clock += 1),
      pageLimit: 3,
      maxPages: 1_000,
    })
    expect(result.treasuries.map((t) => t.smartAccountId)).toEqual([
      OTHER_SA,
      SA,
    ])
    expect((await getActivityCursors(SA)).contract?.pagingCursor).not.toBeNull()
    expect((await getActivityCursors(OTHER_SA)).transfer).toEqual({
      ledger: 5_500,
      pagingCursor: null,
    })
  })
})

describe('runActivityIndex: every treasury gets its turn', () => {
  const later = new Date('2030-01-01T00:00:00Z')

  it('reads first, next pass, the treasury a failing one kept out of this one', async () => {
    // Registered last, so first in the registry's order.
    await harness.db
      .insert(treasuries)
      .values({ ...treasuryRow(), smartAccountId: OTHER_SA, createdAt: later })
    let clock = 0
    pageMock.mockImplementation(async (filters) => {
      if (!isTransfer(filters) && belongsTo(filters, OTHER_SA)) {
        // A slow failure that eats the whole contract phase.
        clock = 1_000_000
        throw new Error('rpc down')
      }
      return []
    })
    await runActivityIndex({ budgetMs: 100, now: () => clock })
    expect(requests('contract', SA)).toEqual([])

    pageMock.mockClear()
    await runActivityIndex()
    const [first] = pageMock.mock.calls.filter(
      ([filters]) => !isTransfer(filters)
    )
    expect(treasuryOf(first[0])).toBe(SA)
  })

  it('settles first, next pass, the treasury the settle phase did not reach', async () => {
    await harness.db
      .insert(treasuries)
      .values({ ...treasuryRow(), smartAccountId: OTHER_SA, createdAt: later })
    const claim = {
      kind: 'transfer' as const,
      asset: USDC,
      recipients: [{ address: DEST, amount: '25000000' }],
      amount: 25_000_000n,
      nonce: 7n,
      validUntil: new Date('2099-01-01T00:00:00Z'),
    }
    await recordClaim({ ...claim, smartAccountId: SA, createdTxHash: HASH_A })
    await recordClaim({
      ...claim,
      smartAccountId: OTHER_SA,
      createdTxHash: HASH_B,
    })
    let clock = 0
    fetchMock.mockImplementation(async () => {
      // A slow failure that eats the rest of the settle phase.
      clock = 1_000_000
      throw new Error('rpc down')
    })
    await runActivityIndex({ budgetMs: 100, now: () => clock })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [[reached]] = fetchMock.mock.calls

    fetchMock.mockClear()
    await runActivityIndex()
    expect(fetchMock.mock.calls[0][0]).not.toBe(reached)
  })
})

describe('runActivityIndex: records', () => {
  it('records a deposit and a payment found in events', async () => {
    pageMock.mockImplementation(async (filters, start) =>
      'startLedger' in start && start.startLedger === EARLIEST
        ? isTransfer(filters)
          ? [
              rpcEvent(events.transfer(USDC, STRANGER, SA, 5n), {
                txHash: HASH_A,
              }),
            ]
          : [rpcEvent(events.payOk(42n), { txHash: HASH_B })]
        : []
    )
    const result = await runActivityIndex()
    expect(result.treasuries[0].recorded).toBe(2)
    const rows = await harness.db.select().from(treasuryActivity)
    expect(rows.map((row) => [row.kind, row.status, row.txHash])).toEqual(
      expect.arrayContaining([
        ['deposit', 'validated', HASH_A],
        ['payment', 'validated', HASH_B],
      ])
    )
    const [order] = await harness.db.select().from(payments)
    expect(order).toMatchObject({
      kind: 'transfer',
      status: 'validated',
      createdTxHash: HASH_B,
      recipients: [{ address: DEST, amount: '25000000' }],
    })
  })

  describe('a transaction it cannot record', () => {
    const split = rpcEvent(events.splitOk(7n), {
      txHash: HASH_A,
      ledger: 1_200,
    })
    const payment = rpcEvent(events.payOk(42n), {
      txHash: HASH_B,
      ledger: 1_300,
    })
    beforeEach(() => {
      pageMock.mockImplementation(serve('contract', [split, payment]))
    })

    it('keeps a split paid through another contract, marked, and records the next transaction', async () => {
      fetchMock.mockResolvedValue(
        succeeded(splitEnvelope(7n, { contract: USDC }), [])
      )
      const result = await runActivityIndex()
      expect(result.treasuries[0].error).toBeNull()
      expect((await getActivityCursors(SA)).contract?.ledger).toBe(5_500)
      const [order] = await harness.db.select().from(payments)
      expect(order).toMatchObject({ kind: 'transfer', createdTxHash: HASH_B })
      const marked = (await harness.db.select().from(treasuryActivity)).find(
        (row) => row.txHash === HASH_A
      )
      expect(marked).toMatchObject({
        kind: 'payment',
        paymentId: null,
        detail: 'Paid through another contract · details unreadable',
      })
    })

    it('waits at a split the RPC should still keep, and records it on a later pass', async () => {
      fetchMock.mockResolvedValue(unknownToRpc({ oldestLedger: 1_200 }))
      const first = await runActivityIndex()
      expect(first.treasuries[0].error).toBe(
        `contract: The RPC does not have transaction ${HASH_A} yet, though it keeps ledger 1200; reading it again on the next pass.`
      )
      expect((await getActivityCursors(SA)).contract).toEqual({
        ledger: EARLIEST - 1,
        pagingCursor: null,
      })
      expect(await harness.db.select().from(treasuryActivity)).toHaveLength(0)

      fetchMock.mockResolvedValue(succeeded(splitEnvelope(7n), []))
      const second = await runActivityIndex()
      expect(second.treasuries[0].error).toBeNull()
      expect(
        (await harness.db.select().from(payments)).map((order) => order.kind)
      ).toEqual(expect.arrayContaining(['split', 'transfer']))
    })

    it('passes a transaction refused as unverifiable, logging it', async () => {
      fetchMock.mockRejectedValue(verificationError('Not a payment.'))
      const result = await runActivityIndex()
      expect(result.treasuries[0].error).toBeNull()
      expect((await getActivityCursors(SA)).contract?.ledger).toBe(5_500)
      expect(console.warn).toHaveBeenCalledWith(
        `Skipped transaction ${HASH_A} of ${SA}: it cannot be recorded.`,
        expect.objectContaining({ message: 'Not a payment.' })
      )
    })

    it('stops the stream before it on an RPC failure, recording nothing past it', async () => {
      fetchMock.mockRejectedValue(new Error('rpc down'))
      const result = await runActivityIndex()
      expect(result.treasuries[0].error).toBe('contract: rpc down')
      // Where it would have started: the visit is noted, nothing read.
      expect((await getActivityCursors(SA)).contract).toEqual({
        ledger: EARLIEST - 1,
        pagingCursor: null,
      })
      expect(await harness.db.select().from(payments)).toHaveLength(0)
    })
  })

  it('validates the claim whose hash the event names, and fails its rival', async () => {
    const claim = {
      smartAccountId: SA,
      kind: 'transfer' as const,
      asset: USDC,
      recipients: [{ address: DEST, amount: '25000000' }],
      amount: 25_000_000n,
      nonce: 42n,
      validUntil: new Date('2099-01-01T00:00:00Z'),
    }
    const lost = await recordClaim({ ...claim, createdTxHash: HASH_A })
    const landed = await recordClaim({ ...claim, createdTxHash: HASH_B })
    pageMock.mockImplementation(async (filters, start) =>
      !isTransfer(filters) &&
      'startLedger' in start &&
      start.startLedger === EARLIEST
        ? [rpcEvent(events.payOk(42n), { txHash: HASH_B })]
        : []
    )
    await runActivityIndex()
    const byId = new Map(
      (await harness.db.select().from(payments)).map((row) => [row.id, row])
    )
    expect(byId.get(landed.id)?.status).toBe('validated')
    expect(byId.get(lost.id)?.status).toBe('failed')
  })

  it('settles pending claims once the events are in', async () => {
    const envelope = transferEnvelope(7n)
    await recordClaim({
      smartAccountId: SA,
      kind: 'transfer',
      asset: USDC,
      recipients: [{ address: DEST, amount: '25000000' }],
      amount: 25_000_000n,
      nonce: 7n,
      createdTxHash: hashOf(envelope),
    })
    fetchMock.mockResolvedValue(succeeded(envelope, [events.payOk(7n)]))
    await runActivityIndex()
    const [order] = await harness.db.select().from(payments)
    expect(order.status).toBe('validated')
  })
})

describe('runActivityIndex: lag', () => {
  it('alerts when a cursor lags past half the retention, and says when events were lost', async () => {
    windowMock.mockResolvedValue({ oldest: 1_000, latest: 100_000 })
    await saveActivityCursor(SA, 'contract', {
      ledger: 500,
      pagingCursor: null,
    })
    await saveActivityCursor(SA, 'transfer', {
      ledger: 500,
      pagingCursor: null,
    })
    const result = await runActivityIndex({ budgetMs: 0 })
    const lag = [{ smartAccountId: SA, cursor: 500, lost: true }]
    expect(result.lagging).toEqual(lag)
    expect(alertMock).toHaveBeenCalledWith(
      { kind: 'activity_index_lag', latestLedger: 100_000, treasuries: lag },
      null
    )
  })

  it('counts as lost the ledgers it skips past a cursor the RPC no longer holds', async () => {
    await saveActivityCursor(SA, 'contract', {
      ledger: 5_000,
      pagingCursor: null,
    })
    await saveActivityCursor(SA, 'transfer', {
      ledger: 1_050,
      pagingCursor: null,
    })
    const result = await runActivityIndex()
    expect(requests('transfer')[0]).toEqual([1_120, 3_120])
    expect(result.lagging).toEqual([
      { smartAccountId: SA, cursor: 5_500, lost: true },
    ])
  })

  it('stays quiet when every cursor is recent', async () => {
    await runActivityIndex()
    expect(alertMock).not.toHaveBeenCalled()
  })
})

describe('runActivityIndex: intent TTL', () => {
  function schedule(index: number, endLedger = LEDGER) {
    const id = index.toString(16).padStart(2, '0').repeat(32)
    return confirmOrder({
      smartAccountId: SA,
      kind: 'recurring',
      asset: USDC,
      recipients: [{ address: DEST, amount: '10' }],
      amount: 10n,
      intentId: id,
      endLedger,
      maxExecutions: 4,
      createdTxHash: id,
    })
  }

  it('extends the live schedules within 7 days of expiry, at most 5 a pass', async () => {
    for (let index = 1; index <= 6; index += 1) await schedule(index)
    everyIntentLivesUntil(5_500 + 100)
    const result = await runActivityIndex()
    expect(extendMock).toHaveBeenCalledTimes(5)
    expect(extendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        intentRegistry: treasuryRow().intentRegistryId,
      }),
      expect.any(String),
      EXECUTOR
    )
    expect(result.ttl.extended).toHaveLength(5)
  })

  it('leaves a schedule with time to spare, and one whose window has closed', async () => {
    await schedule(1)
    await schedule(2, 5_000)
    everyIntentLivesUntil(5_500 + 8 * 17_280)
    await runActivityIndex()
    expect(liveUntilMock).toHaveBeenCalledTimes(1)
    expect(extendMock).not.toHaveBeenCalled()
  })

  it('reads every live schedule of a treasury, not only its first 20', async () => {
    const ids: string[] = []
    for (let index = 1; index <= 25; index += 1) {
      ids.push((await schedule(index)).intentId ?? '')
    }
    const last = ids[24]
    liveUntilMock.mockImplementation(async (intents) =>
      intents.map(({ intentId }) =>
        intentId === last ? 5_600 : 5_500 + 8 * 17_280
      )
    )
    const result = await runActivityIndex()
    expect(liveUntilMock.mock.calls[0][0]).toHaveLength(25)
    expect(result.ttl.extended).toEqual([last])
  })

  it('pages through the live schedules, however many there are', async () => {
    const ids: string[] = []
    for (let index = 1; index <= 3; index += 1) {
      ids.push((await schedule(index)).intentId ?? '')
    }
    const last = ids[2]
    liveUntilMock.mockImplementation(async (intents) =>
      intents.map(({ intentId }) =>
        intentId === last ? 5_600 : 5_500 + 8 * 17_280
      )
    )
    const result = await runActivityIndex({ ttlPageSize: 2 })
    expect(liveUntilMock.mock.calls.map(([intents]) => intents.length)).toEqual(
      [2, 1]
    )
    expect(result.ttl.extended).toEqual([last])
  })

  it('extends the most urgent first, one a live relayer job pays before one it does not', async () => {
    const ids: string[] = []
    for (let index = 1; index <= 7; index += 1) {
      ids.push((await schedule(index)).intentId ?? '')
    }
    // The queued one has the most time left of all seven.
    await harness.db.insert(relayerJobs).values({
      smartAccountId: SA,
      intentId: ids[0],
      childSequence: 1,
      startLedger: 1,
      endLedger: LEDGER,
      maxExecutions: 4,
      executionCount: 0,
      status: 'ready',
      note: '',
      intervalLedgers: 0,
      nextDueLedger: null,
      consecutiveFailures: 0,
    })
    const liveUntil = new Map(ids.map((id, index) => [id, 5_600 - index * 10]))
    liveUntilMock.mockImplementation(async (intents) =>
      intents.map(({ intentId }) => liveUntil.get(intentId) ?? null)
    )
    const result = await runActivityIndex()
    expect(result.ttl.extended).toEqual([
      ids[0],
      ids[6],
      ids[5],
      ids[4],
      ids[3],
    ])
  })

  it('leaves out a schedule found finished and one whose relayer job is done', async () => {
    const finished = await schedule(1)
    const done = await schedule(2)
    const live = await schedule(3)
    await harness.db
      .update(payments)
      .set({ finishedAt: new Date() })
      .where(eq(payments.id, finished.id))
    await harness.db.insert(relayerJobs).values({
      smartAccountId: SA,
      intentId: done.intentId ?? '',
      childSequence: 5,
      startLedger: 1,
      endLedger: LEDGER,
      maxExecutions: 4,
      executionCount: 4,
      status: 'executed',
      note: '',
      intervalLedgers: 0,
      nextDueLedger: null,
      consecutiveFailures: 0,
    })
    everyIntentLivesUntil(5_600)
    await runActivityIndex()
    expect(liveUntilMock.mock.calls[0][0]).toEqual([
      {
        intentRegistryId: treasuryRow().intentRegistryId,
        intentId: live.intentId,
      },
    ])
  })

  it('skips the extension without an executor key, and indexes all the same', async () => {
    await schedule(1)
    keypairMock.mockImplementation(() => {
      throw new RelayerConfigError('RELAYER_EXECUTOR_SECRET is not configured.')
    })
    const result = await runActivityIndex()
    expect(result.ttl.skipped).toBe(
      'RELAYER_EXECUTOR_SECRET is not configured.'
    )
    expect(extendMock).not.toHaveBeenCalled()
    expect((await getActivityCursors(SA)).contract?.ledger).toBe(5_500)
  })

  it('goes on with the next schedule when one extension fails', async () => {
    await schedule(1)
    await schedule(2)
    everyIntentLivesUntil(5_600)
    extendMock.mockRejectedValueOnce(new Error('refused'))
    extendMock.mockResolvedValue('f'.repeat(64))
    const result = await runActivityIndex()
    expect(result.ttl.extended).toHaveLength(1)
    expect(result.ttl.errors).toHaveLength(1)
  })
})
