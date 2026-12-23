import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { GET, POST } from '@/app/api/treasuries/[smartAccountId]/payments/route'
import { projectSchedule } from '@/lib/calendarSchedule'
import type { Database } from '@/lib/db'
import { payments, treasuries, treasuryActivity } from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import { fetchTransaction, readLatestLedger } from '@/lib/payments/chain'
import { confirmOrder, recordClaim } from '@/lib/payments/store'
import {
  CLOSED_AT,
  DEST,
  LEDGER,
  OWNER,
  SA,
  SIGNER,
  STRANGER,
  USDC,
  events,
  hashOf,
  scheduleEnvelope,
  succeeded,
  transferEnvelope,
  treasuryRow,
  unknownToRpc,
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
const fetchTransactionMock = vi.mocked(fetchTransaction)
const readLatestLedgerMock = vi.mocked(readLatestLedger)

function post(body: unknown, raw?: string) {
  return POST(
    new Request(`https://app.test/api/treasuries/${SA}/payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: raw ?? JSON.stringify(body),
    }),
    { params: Promise.resolve({ smartAccountId: SA }) }
  )
}

function get() {
  return GET(new Request(`https://app.test/api/treasuries/${SA}/payments`), {
    params: Promise.resolve({ smartAccountId: SA }),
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

const orders = () => harness.db.select().from(payments)

describe('POST /payments', () => {
  const envelope = transferEnvelope(42n)

  it('is 403 for the creator once they no longer sign on chain, writing nothing', async () => {
    loadTreasurySigners.mockResolvedValue(new Set([SIGNER]))
    const response = await post({ signedEnvelopeXdr: envelope.toXDR() })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({
      error: 'You are not allowed to use this treasury.',
    })
    expect(await orders()).toHaveLength(0)
  })

  it('is 401 without a session, 403 for a stranger, writing nothing', async () => {
    readRelayerSessionSubject.mockReturnValue(null)
    expect((await post({ signedEnvelopeXdr: envelope.toXDR() })).status).toBe(
      401
    )
    readRelayerSessionSubject.mockReturnValue(STRANGER)
    expect((await post({ signedEnvelopeXdr: envelope.toXDR() })).status).toBe(
      403
    )
    expect(await orders()).toHaveLength(0)
  })

  it('records what a signer signed, as theirs, without a reference', async () => {
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    const response = await post({ signedEnvelopeXdr: envelope.toXDR() })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.order).toMatchObject({
      status: 'pending',
      createdBy: SIGNER,
      createdTxHash: hashOf(envelope),
      reference: null,
    })
  })

  it('reads the signers once a post, for the creator and for a signer', async () => {
    for (const subject of [OWNER, SIGNER]) {
      loadTreasurySigners.mockClear()
      readRelayerSessionSubject.mockReturnValue(subject)
      expect((await post({ signedEnvelopeXdr: envelope.toXDR() })).status).toBe(
        200
      )
      expect(loadTreasurySigners).toHaveBeenCalledTimes(1)
    }
  })

  it("refuses a signer's reference with 403, writing nothing", async () => {
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    const response = await post({
      signedEnvelopeXdr: envelope.toXDR(),
      reference: 'Invoice 12',
    })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({
      error: 'Only the treasury creator can set a reference.',
    })
    expect(await orders()).toHaveLength(0)
  })

  it("keeps the creator's reference, trimmed", async () => {
    const response = await post({
      signedEnvelopeXdr: envelope.toXDR(),
      reference: '  Invoice 12 ',
    })
    expect((await response.json()).order.reference).toBe('Invoice 12')
  })

  it('refuses a reference over 64 characters, writing nothing', async () => {
    const response = await post({
      signedEnvelopeXdr: envelope.toXDR(),
      reference: 'x'.repeat(65),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'Reference must be 1 to 64 characters.',
    })
    expect(await orders()).toHaveLength(0)
  })

  it.each([
    ['neither', {}],
    ['both', { signedEnvelopeXdr: 'AAAA', txHash: 'a'.repeat(64) }],
    ['a malformed hash', { txHash: 'xyz' }],
  ])('refuses %s with 400', async (_case, body) => {
    const response = await post(body)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'Send either the signed envelope or the transaction hash.',
    })
  })

  describe('a calendar plan', () => {
    const clock = { ledger: LEDGER, closeTime: new Date(CLOSED_AT * 1000) }
    const plan = {
      frequency: 'weekly' as const,
      firstDate: '2027-01-04',
      endDate: '2027-01-25',
    }
    const projection = projectSchedule(plan, clock)
    const fields = {
      startLedger: projection.startLedger,
      endLedger: projection.endLedger,
      intervalLedgers: projection.intervalLedgers,
      maxExecutions: projection.maxExecutions,
    }

    beforeEach(() => {
      readRelayerSessionSubject.mockReturnValue(SIGNER)
      readLatestLedgerMock.mockResolvedValue(clock)
    })

    it('ignores the plan of a signer who did not sign the schedule, recording it without one', async () => {
      const schedule = scheduleEnvelope(fields)
      const response = await post({ signedEnvelopeXdr: schedule.toXDR(), plan })
      expect(response.status).toBe(200)
      const [row] = await orders()
      expect(row).toMatchObject({ planFrequency: null, planFirstDate: null })
    })

    it("stores the plan of the signer who signed it; the reference stays the creator's", async () => {
      const schedule = scheduleEnvelope(fields, {
        source: SIGNER,
        authorizers: [SA, SIGNER],
      })

      const response = await post({ signedEnvelopeXdr: schedule.toXDR(), plan })

      expect(response.status).toBe(200)
      expect((await response.json()).order).toMatchObject({
        createdBy: SIGNER,
        reference: null,
      })
      const [row] = await orders()
      expect(row).toMatchObject({
        planFrequency: 'weekly',
        planFirstDate: '2027-01-04',
      })
    })
  })

  it('refuses a malformed plan with 400', async () => {
    const response = await post({
      signedEnvelopeXdr: envelope.toXDR(),
      plan: { frequency: 'daily', firstDate: '2027-01-04' },
    })
    expect(response.status).toBe(400)
  })

  it('records a landed payment from its hash', async () => {
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.payOk(42n)])
    )
    const response = await post({ txHash: hashOf(envelope) })
    expect((await response.json()).order.status).toBe('validated')
  })

  it('records an uppercase hash as the same payment, without a rival row', async () => {
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.payOk(42n)])
    )
    await post({ txHash: hashOf(envelope) })
    const response = await post({ txHash: hashOf(envelope).toUpperCase() })

    expect(response.status).toBe(200)
    expect(fetchTransactionMock).toHaveBeenLastCalledWith(hashOf(envelope))
    const rows = await orders()
    expect(rows).toHaveLength(1)
    expect(rows[0].createdTxHash).toBe(hashOf(envelope))
  })

  it("answers a verification's own status: 404 for an unknown hash", async () => {
    fetchTransactionMock.mockResolvedValue(unknownToRpc())
    const response = await post({ txHash: 'a'.repeat(64) })
    expect(response.status).toBe(404)
    expect(await orders()).toHaveLength(0)
  })

  it('answers 502 without the cause when the RPC fails, writing nothing', async () => {
    fetchTransactionMock.mockRejectedValue(
      new Error('fetch failed https://rpc.example/?key=secret')
    )
    const response = await post({ txHash: 'a'.repeat(64) })
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({
      error: 'Could not record the payment. Try again.',
    })
    expect(await orders()).toHaveLength(0)
  })
})

describe('GET /payments', () => {
  beforeEach(async () => {
    await confirmOrder({
      smartAccountId: SA,
      kind: 'transfer',
      asset: USDC,
      recipients: [{ address: DEST, amount: '1' }],
      amount: 1n,
      nonce: 1n,
      reference: 'Invoice 12',
      createdTxHash: 'f'.repeat(64),
    })
  })

  it('gives the creator the references', async () => {
    const body = await (await get()).json()
    expect(body.orders[0].reference).toBe('Invoice 12')
  })

  it('lists the orders to a signer without references', async () => {
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    const body = await (await get()).json()
    expect(body.orders).toHaveLength(1)
    expect(body.orders[0].reference).toBeNull()
  })

  it('is 403 for a stranger', async () => {
    readRelayerSessionSubject.mockReturnValue(STRANGER)
    expect((await get()).status).toBe(403)
  })

  it('says in plain words when a pending order expired with no known outcome', async () => {
    await recordClaim({
      smartAccountId: SA,
      kind: 'transfer',
      asset: USDC,
      recipients: [{ address: DEST, amount: '1' }],
      amount: 1n,
      nonce: 2n,
      createdTxHash: 'c'.repeat(64),
      validUntil: new Date('2020-01-01T00:00:00Z'),
    })
    fetchTransactionMock.mockResolvedValue(unknownToRpc())
    readLatestLedgerMock.mockRejectedValue(new Error('rpc down'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const body = await (await get()).json()
    const byNonce = new Map(
      body.orders.map((order: { nonce: string }) => [order.nonce, order])
    )
    expect(byNonce.get('2')).toMatchObject({
      status: 'pending',
      detail:
        'Outcome unknown: the network no longer reports this transaction.',
    })
    expect(byNonce.get('1')).toMatchObject({ detail: null })
  })
})
