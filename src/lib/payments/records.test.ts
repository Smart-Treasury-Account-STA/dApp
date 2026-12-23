import { nativeToScVal, xdr } from '@stellar/stellar-sdk'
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

import { loadTreasurySigners } from '@/lib/auth/treasuryAccess'
import { projectSchedule } from '@/lib/calendarSchedule'
import type { CalendarPlan } from '@/lib/calendarSchedule'
import type { Database } from '@/lib/db'
import {
  activityCursors,
  payments,
  treasuries,
  treasuryActivity,
} from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import {
  fetchTransaction,
  readIntent,
  readLatestLedger,
  readNonceUsed,
  readOnChainOwner,
} from '@/lib/payments/chain'
import {
  factsOfEvents,
  recordCancellation,
  recordChanges,
  recordConfirmedOrder,
  recordDeposit,
  recordIntentCancellation,
  recordSignedOrder,
  recordTransactionFacts,
  settleOrder,
  settlePendingOrders,
} from '@/lib/payments/records'
import { plannedReleaseAt } from '@/lib/payments/relayerRecords'
import { confirmOrder, getOrder, recordChainOrder } from '@/lib/payments/store'
import {
  CLOSED_AT,
  DEST,
  INTENT,
  LEDGER,
  OWNER,
  PE,
  SA,
  SIGNER,
  STRANGER,
  USDC,
  XLM,
  callEnvelope,
  events,
  hashOf,
  refused,
  scheduleEnvelope,
  splitEnvelope,
  succeeded,
  transferEnvelope,
  treasuryRow,
  unknownToRpc,
} from '@/lib/payments/syntheticTransactions.fixture'
import type { IntentFields } from '@/lib/payments/syntheticTransactions.fixture'
import { TESTNET_TRANSACTIONS } from '@/lib/payments/testnetTransactions.fixture'
import {
  blockCancelledRelayerJob,
  enqueueRelayerJob,
} from '@/lib/relayer/executor'
import { queueRefusal } from '@/lib/relayer/queueRefusal'
import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'

const harness = vi.hoisted(() => ({ db: null as unknown as Database }))

vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  getDb: () => harness.db,
}))
vi.mock('@/lib/payments/chain', () => ({
  fetchTransaction: vi.fn(),
  readIntent: vi.fn(),
  readLatestLedger: vi.fn(),
  readNonceUsed: vi.fn(),
  readOnChainOwner: vi.fn(),
}))
vi.mock('@/lib/auth/treasuryAccess', () => ({
  loadTreasurySigners: vi.fn(),
}))
vi.mock('@/lib/relayer/executor', () => ({
  blockCancelledRelayerJob: vi.fn(),
  enqueueRelayerJob: vi.fn(),
}))
const fetchTransactionMock = vi.mocked(fetchTransaction)
const readIntentMock = vi.mocked(readIntent)
const readLatestLedgerMock = vi.mocked(readLatestLedger)
const readNonceUsedMock = vi.mocked(readNonceUsed)
const readOwnerMock = vi.mocked(readOnChainOwner)
const enqueueMock = vi.mocked(enqueueRelayerJob)
const blockMock = vi.mocked(blockCancelledRelayerJob)
const signersMock = vi.mocked(loadTreasurySigners)

const TREASURY: TreasuryRecord = {
  ...treasuryRow(),
  createdAt: '2026-12-01T00:00:00.000Z',
}
const BY_OWNER = { address: OWNER }
const BY_SIGNER = { address: SIGNER }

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
  signersMock.mockResolvedValue(new Set([OWNER, SIGNER]))
  readOwnerMock.mockResolvedValue(null)
  await harness.db.delete(treasuryActivity)
  await harness.db.delete(payments)
  await harness.db.delete(activityCursors)
  await harness.db.delete(treasuries)
  await harness.db.insert(treasuries).values(treasuryRow())
})

const orders = () => harness.db.select().from(payments)
const activity = () => harness.db.select().from(treasuryActivity)

async function expectNothingWritten() {
  expect(await orders()).toHaveLength(0)
  expect(await activity()).toHaveLength(0)
}

/** Both tables exactly as they were, `updated_at` included. */
async function snapshot() {
  return { orders: await orders(), activity: await activity() }
}

const NOT_A_SIGNER = 'Only a signer of this treasury can record its payments.'

/** The ms timestamp an envelope stops being valid at. */
function expiryOf(envelope: ReturnType<typeof transferEnvelope>) {
  return Number(envelope.timeBounds?.maxTime) * 1000
}

describe('recordSignedOrder', () => {
  it('records a pending transfer and its pending row from the envelope alone', async () => {
    const envelope = transferEnvelope(42n)

    const { order } = await recordSignedOrder(
      TREASURY,
      envelope.toXDR(),
      BY_OWNER
    )

    expect(order).toMatchObject({
      kind: 'transfer',
      status: 'pending',
      nonce: '42',
      amount: '25000000',
      recipients: [{ address: DEST, amount: '25000000' }],
      createdTxHash: hashOf(envelope),
      createdBy: OWNER,
      validUntil: new Date(expiryOf(envelope)).toISOString(),
    })
    const [row] = await activity()
    expect(row).toMatchObject({
      kind: 'payment',
      paymentId: order.id,
      status: 'pending',
      txHash: hashOf(envelope),
      counterparty: DEST,
    })
    expect(fetchTransactionMock).not.toHaveBeenCalled()
  })

  it("keeps a signer's claim out of the creator's Activity until its transaction lands", async () => {
    // A claim proves only that an auth entry names the treasury: a signer
    // could post envelopes that never land.
    const envelope = transferEnvelope(42n)
    const { order } = await recordSignedOrder(
      TREASURY,
      envelope.toXDR(),
      BY_SIGNER
    )
    expect(order).toMatchObject({ status: 'pending', createdBy: SIGNER })
    expect(await activity()).toHaveLength(0)
  })

  it('records it once, however often it is posted', async () => {
    const envelope = transferEnvelope(42n)
    await recordSignedOrder(TREASURY, envelope.toXDR(), BY_OWNER)
    await recordSignedOrder(TREASURY, envelope.toXDR(), BY_OWNER)
    expect(await orders()).toHaveLength(1)
    expect(await activity()).toHaveLength(1)
  })

  it('refuses an envelope that pays from another treasury, writing nothing', async () => {
    const envelope = transferEnvelope(42n, { contract: STRANGER_CONTRACT })
    await expect(
      recordSignedOrder(TREASURY, envelope.toXDR(), BY_OWNER)
    ).rejects.toThrow('The transaction does not call this treasury.')
    await expectNothingWritten()
  })

  it('accepts an envelope expiring 15 minutes out, and refuses one a millisecond later, writing nothing', async () => {
    const envelope = transferEnvelope(42n, { timeout: 3_600 })
    const limit = expiryOf(envelope) - 15 * 60_000

    await expect(
      recordSignedOrder(TREASURY, envelope.toXDR(), BY_OWNER, {}, limit - 1)
    ).rejects.toThrow(
      'The signed envelope must expire within 15 minutes to be recorded before it lands.'
    )
    await expectNothingWritten()

    await recordSignedOrder(TREASURY, envelope.toXDR(), BY_OWNER, {}, limit)
    expect(await orders()).toHaveLength(1)
  })

  it('refuses an author who is not a signer on chain, writing nothing', async () => {
    // The registry's creator included: what counts is the chain's signers.
    signersMock.mockResolvedValue(new Set([SIGNER]))
    for (const author of [{ address: STRANGER }, BY_OWNER]) {
      await expect(
        recordSignedOrder(TREASURY, transferEnvelope(42n).toXDR(), author)
      ).rejects.toMatchObject({ status: 403, message: NOT_A_SIGNER })
    }
    await expectNothingWritten()
  })

  it('accepts the on-chain owner when no signer rule names them', async () => {
    signersMock.mockResolvedValue(new Set([SIGNER]))
    readOwnerMock.mockResolvedValue(OWNER)
    await recordSignedOrder(TREASURY, transferEnvelope(42n).toXDR(), BY_OWNER)
    expect(await orders()).toHaveLength(1)
  })

  it('refuses an envelope that carries no authorization from the treasury, writing nothing', async () => {
    for (const authorizers of [[], [STRANGER]]) {
      await expect(
        recordSignedOrder(
          TREASURY,
          transferEnvelope(42n, { authorizers }).toXDR(),
          BY_OWNER
        )
      ).rejects.toThrow(
        'The transaction carries no authorization from this treasury.'
      )
    }
    await expectNothingWritten()
  })

  it('accepts an envelope at its expiry, and refuses one a millisecond past it, writing nothing', async () => {
    const envelope = transferEnvelope(42n)
    await expect(
      recordSignedOrder(
        TREASURY,
        envelope.toXDR(),
        BY_OWNER,
        {},
        expiryOf(envelope) + 1
      )
    ).rejects.toThrow('The signed envelope has already expired.')
    await expectNothingWritten()

    await recordSignedOrder(
      TREASURY,
      envelope.toXDR(),
      BY_OWNER,
      {},
      expiryOf(envelope)
    )
    expect(await orders()).toHaveLength(1)
  })

  describe('two envelopes for one nonce, from two sessions', () => {
    const first = transferEnvelope(42n)
    const second = transferEnvelope(42n, { timeout: 90 })

    async function bothClaimed() {
      const a = await recordSignedOrder(TREASURY, first.toXDR(), BY_OWNER, {
        reference: 'Invoice 7',
      })
      const b = await recordSignedOrder(TREASURY, second.toXDR(), BY_SIGNER)
      return { a: a.order, b: b.order }
    }

    async function statusOf(id: string) {
      const order = await getOrder(SA, id)
      const [row] = (await activity()).filter((r) => r.paymentId === id)
      return { order: order?.status, row: row?.status, detail: row?.detail }
    }

    it('accepts both as pending claims', async () => {
      const { a, b } = await bothClaimed()
      expect(a.id).not.toBe(b.id)
      expect(await statusOf(a.id)).toMatchObject({
        order: 'pending',
        row: 'pending',
      })
      // The signer's claim shows in Activity only once it lands.
      expect(await statusOf(b.id)).toMatchObject({
        order: 'pending',
        row: undefined,
      })
    })

    it('settles the one that lands when its session confirms it, and fails the other', async () => {
      const { a, b } = await bothClaimed()
      fetchTransactionMock.mockResolvedValue(
        succeeded(second, [events.payOk(42n)])
      )
      await recordConfirmedOrder(TREASURY, hashOf(second), BY_SIGNER)

      expect(await statusOf(b.id)).toMatchObject({
        order: 'validated',
        row: 'validated',
      })
      expect(await statusOf(a.id)).toEqual({
        order: 'failed',
        row: 'failed',
        detail: 'Not included: another transaction used the same nonce.',
      })
    })

    it('settles the one that lands on a settling pass, and fails the other once the nonce is used', async () => {
      const { a, b } = await bothClaimed()
      fetchTransactionMock.mockImplementation(async (hash) =>
        hash === hashOf(second)
          ? succeeded(second, [events.payOk(42n)])
          : unknownToRpc()
      )
      readLatestLedgerMock.mockResolvedValue({
        ledger: LEDGER,
        closeTime: new Date(expiryOf(first) + 1_000),
      })
      readNonceUsedMock.mockResolvedValue(true)
      // Oldest first: the claim that did not land is looked at before the
      // one that did, and must not be validated on the used nonce.
      await settlePendingOrders(TREASURY, 1)
      expect((await statusOf(a.id)).order).toBe('pending')
      await settlePendingOrders(TREASURY, 5)

      expect((await statusOf(b.id)).order).toBe('validated')
      expect((await statusOf(a.id)).order).toBe('failed')
    })

    it('settles the one the indexer finds in a pay_ok event, and fails the other', async () => {
      const { a, b } = await bothClaimed()
      await recordTransactionFacts(
        TREASURY,
        {
          txHash: hashOf(second),
          ledger: LEDGER,
          at: new Date(CLOSED_AT * 1000),
        },
        [
          {
            type: 'transfer_paid',
            asset: USDC,
            destination: DEST,
            amount: 25_000_000n,
            nonce: 42n,
          },
        ]
      )
      expect((await statusOf(b.id)).order).toBe('validated')
      expect((await statusOf(a.id)).order).toBe('failed')
    })

    it('refuses a third envelope once the chain confirmed one, writing nothing', async () => {
      await bothClaimed()
      fetchTransactionMock.mockResolvedValue(
        succeeded(second, [events.payOk(42n)])
      )
      await recordConfirmedOrder(TREASURY, hashOf(second), BY_SIGNER)
      const before = await snapshot()

      const third = transferEnvelope(42n, { timeout: 60 })
      await expect(
        recordSignedOrder(TREASURY, third.toXDR(), BY_OWNER)
      ).rejects.toMatchObject({
        status: 409,
        message:
          "Another transaction already used this payment's nonce on chain.",
      })
      expect(await snapshot()).toEqual(before)
    })

    it('answers the confirmed order when the landed envelope is posted again', async () => {
      const { b } = await bothClaimed()
      fetchTransactionMock.mockResolvedValue(
        succeeded(second, [events.payOk(42n)])
      )
      await recordConfirmedOrder(TREASURY, hashOf(second), BY_SIGNER)
      const { order } = await recordSignedOrder(
        TREASURY,
        second.toXDR(),
        BY_SIGNER
      )
      expect(order).toMatchObject({ id: b.id, status: 'validated' })
    })
  })

  it('refuses a calendar plan on a payment made now, writing nothing', async () => {
    await expect(
      recordSignedOrder(TREASURY, transferEnvelope(1n).toXDR(), BY_OWNER, {
        plan: { frequency: 'once', firstDate: '2027-01-04', endDate: null },
      })
    ).rejects.toThrow('Only a scheduled payment takes a calendar plan.')
    await expectNothingWritten()
  })

  describe('a schedule made on the calendar', () => {
    const clock = { ledger: LEDGER, closeTime: new Date(CLOSED_AT * 1000) }
    const plan: CalendarPlan = {
      frequency: 'weekly',
      firstDate: '2027-01-04',
      endDate: '2027-01-25',
    }
    function intentFor(planned: CalendarPlan): IntentFields {
      const projection = projectSchedule(planned, clock)
      return {
        startLedger: projection.startLedger,
        endLedger: projection.endLedger,
        intervalLedgers: projection.intervalLedgers,
        maxExecutions: projection.maxExecutions,
      }
    }

    // As the app builds it: the signer's wallet is the source, and its
    // Entry B carries the signer's own authorization beside the treasury's.
    const SIGNED_BY_SIGNER = { source: SIGNER, authorizers: [SA, SIGNER] }

    beforeEach(() => {
      readLatestLedgerMock.mockResolvedValue(clock)
    })

    it('keeps the plan its intent honours, without a pending payment row', async () => {
      const envelope = scheduleEnvelope(intentFor(plan))
      const { order } = await recordSignedOrder(
        TREASURY,
        envelope.toXDR(),
        BY_OWNER,
        { plan, reference: 'Rent' }
      )
      expect(order).toMatchObject({
        kind: 'recurring',
        intentId: INTENT,
        maxExecutions: 4,
        status: 'pending',
        reference: 'Rent',
        plan: { frequency: 'weekly', firstDate: '2027-01-04' },
      })
      expect(await activity()).toHaveLength(0)
    })

    it('fills the reference and plan of a schedule the chain confirmed before its envelope was posted', async () => {
      const envelope = scheduleEnvelope(intentFor(plan))
      // The indexer settled the schedule first, from events alone.
      await confirmOrder({
        smartAccountId: SA,
        kind: 'recurring',
        asset: USDC,
        recipients: [{ address: DEST, amount: '10' }],
        amount: 10n,
        intentId: INTENT,
        maxExecutions: 4,
        createdTxHash: hashOf(envelope),
      })
      const { order } = await recordSignedOrder(
        TREASURY,
        envelope.toXDR(),
        BY_OWNER,
        { plan, reference: 'Rent' }
      )
      expect(order).toMatchObject({
        status: 'validated',
        reference: 'Rent',
        plan: { frequency: 'weekly', firstDate: '2027-01-04' },
      })
      expect(await getOrder(SA, order.id)).toMatchObject({
        reference: 'Rent',
        plan: { frequency: 'weekly', firstDate: '2027-01-04' },
      })
    })

    it('refuses a plan its confirmed schedule does not honour, changing nothing', async () => {
      const envelope = scheduleEnvelope(intentFor(plan))
      const confirmed = await confirmOrder({
        smartAccountId: SA,
        kind: 'recurring',
        asset: USDC,
        recipients: [{ address: DEST, amount: '10' }],
        amount: 10n,
        intentId: INTENT,
        maxExecutions: 4,
        createdTxHash: hashOf(envelope),
      })
      await expect(
        recordSignedOrder(TREASURY, envelope.toXDR(), BY_OWNER, {
          plan: { ...plan, firstDate: '2027-02-01', endDate: '2027-02-22' },
          reference: 'Rent',
        })
      ).rejects.toMatchObject({ status: 400 })
      expect(await getOrder(SA, confirmed.id)).toMatchObject({
        reference: null,
        plan: null,
      })
    })

    it("keeps a signer's plan, but not a signer's reference", async () => {
      const envelope = scheduleEnvelope(intentFor(plan), SIGNED_BY_SIGNER)
      const { order } = await recordSignedOrder(
        TREASURY,
        envelope.toXDR(),
        BY_SIGNER,
        { plan }
      )
      expect(order.plan).toEqual({
        frequency: 'weekly',
        firstDate: '2027-01-04',
      })
      expect(order.reference).toBeNull()
    })

    it("holds a signer's schedule to its planned 00:00 New York once it lands", async () => {
      const envelope = scheduleEnvelope(intentFor(plan), SIGNED_BY_SIGNER)
      await recordSignedOrder(TREASURY, envelope.toXDR(), BY_SIGNER, { plan })
      fetchTransactionMock.mockResolvedValue(
        succeeded(envelope, [events.intentCreated()])
      )
      await recordConfirmedOrder(TREASURY, hashOf(envelope), BY_SIGNER)
      // Child 2 of a weekly plan from 2027-01-04: 2027-01-11 00:00 New
      // York, 05:00 UTC.
      const child2 = Date.parse('2027-01-11T05:00:00Z')
      const projection = intentFor(plan)
      const held = await plannedReleaseAt(
        {
          smartAccountId: SA,
          intentId: INTENT,
          childSequence: 2,
          startLedger: projection.startLedger,
          endLedger: projection.endLedger,
          maxExecutions: projection.maxExecutions,
          executionCount: 1,
          status: 'ready',
          note: '',
          intervalLedgers: projection.intervalLedgers,
          nextDueLedger: null,
          consecutiveFailures: 0,
          createdAt: '2026-12-21T00:00:00.000Z',
          updatedAt: '2026-12-21T00:00:00.000Z',
        },
        LEDGER,
        child2 - 60_000
      )
      expect(held?.getTime()).toBe(child2)
    })

    it('ignores the plan of a signer who did not sign the envelope, recording it without one', async () => {
      const envelope = scheduleEnvelope(intentFor(plan))
      const { order } = await recordSignedOrder(
        TREASURY,
        envelope.toXDR(),
        BY_SIGNER,
        { plan }
      )
      expect(order).toMatchObject({ status: 'pending', plan: null })
    })

    it("ignores a non-author's plan on an envelope the chain already confirmed, changing nothing", async () => {
      const envelope = scheduleEnvelope(intentFor(plan))
      await confirmOrder({
        smartAccountId: SA,
        kind: 'recurring',
        asset: USDC,
        recipients: [{ address: DEST, amount: '10' }],
        amount: 10n,
        intentId: INTENT,
        maxExecutions: 4,
        createdTxHash: hashOf(envelope),
      })
      const before = await snapshot()
      const { order } = await recordSignedOrder(
        TREASURY,
        envelope.toXDR(),
        BY_SIGNER,
        { plan }
      )
      expect(order.plan).toBeNull()
      expect(await snapshot()).toEqual(before)
    })

    it("lets the envelope's author replace a plan someone else set", async () => {
      const envelope = scheduleEnvelope(intentFor(plan), SIGNED_BY_SIGNER)
      // Set before plans were checked against their author.
      const confirmed = await confirmOrder({
        smartAccountId: SA,
        kind: 'recurring',
        asset: USDC,
        recipients: [{ address: DEST, amount: '10' }],
        amount: 10n,
        intentId: INTENT,
        maxExecutions: 4,
        plan: { frequency: 'weekly', firstDate: '2027-02-01' },
        createdTxHash: hashOf(envelope),
      })
      await recordSignedOrder(TREASURY, envelope.toXDR(), BY_SIGNER, { plan })
      expect((await getOrder(SA, confirmed.id))?.plan).toEqual({
        frequency: 'weekly',
        firstDate: '2027-01-04',
      })
    })

    it('refuses a plan its intent does not honour, writing nothing', async () => {
      const envelope = scheduleEnvelope(intentFor(plan))
      await expect(
        recordSignedOrder(TREASURY, envelope.toXDR(), BY_OWNER, {
          plan: { ...plan, endDate: '2027-02-01' },
        })
      ).rejects.toThrow('The plan makes 5 payments; the intent allows 4.')
      await expectNothingWritten()
    })
  })
})

const STRANGER_CONTRACT =
  'CAUJFJSDFQF4ZX4UWFAEGGPWT4DHPK47HWV3YSDNXVXRFSXB37JUVRY4'

describe('recordConfirmedOrder', () => {
  it('records a confirmed transfer once its pay_ok shows the nonce', async () => {
    const envelope = transferEnvelope(42n)
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.payOk(42n)])
    )

    const { order, queue } = await recordConfirmedOrder(
      TREASURY,
      hashOf(envelope),
      BY_OWNER
    )

    expect(order).toMatchObject({ status: 'validated', nonce: '42' })
    expect(queue).toBeNull()
    const [row] = await activity()
    expect(row).toMatchObject({
      status: 'validated',
      ledger: LEDGER,
      occurredAt: new Date(CLOSED_AT * 1000),
    })
  })

  it('flips the pending order and row the signed envelope left', async () => {
    const envelope = transferEnvelope(42n)
    await recordSignedOrder(TREASURY, envelope.toXDR(), BY_OWNER)
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.payOk(42n)])
    )
    await recordConfirmedOrder(TREASURY, hashOf(envelope), BY_OWNER)

    const [order] = await orders()
    expect(order.status).toBe('validated')
    const rows = await activity()
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('validated')
  })

  it('refuses a transaction whose events do not show the payment, writing nothing', async () => {
    const envelope = transferEnvelope(42n)
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.payOk(43n)])
    )
    await expect(
      recordConfirmedOrder(TREASURY, hashOf(envelope), BY_OWNER)
    ).rejects.toThrow('The transaction did not make this payment.')
    await expectNothingWritten()
  })

  it('fails a claimed transfer the chain refused under its own hash', async () => {
    const envelope = transferEnvelope(42n)
    await recordSignedOrder(TREASURY, envelope.toXDR(), BY_OWNER)
    fetchTransactionMock.mockResolvedValue(refused(envelope))
    const { order } = await recordConfirmedOrder(
      TREASURY,
      hashOf(envelope),
      BY_OWNER
    )
    expect(order.status).toBe('failed')
    const [row] = await activity()
    expect(row).toMatchObject({ status: 'failed', detail: 'Refused on chain.' })
  })

  it("refuses another transaction's failure, leaving the claim as it was", async () => {
    await recordSignedOrder(TREASURY, transferEnvelope(42n).toXDR(), BY_OWNER)
    const before = await snapshot()
    const other = transferEnvelope(42n, { timeout: 90 })
    fetchTransactionMock.mockResolvedValue(refused(other))

    await expect(
      recordConfirmedOrder(TREASURY, hashOf(other), BY_SIGNER)
    ).rejects.toMatchObject({
      status: 409,
      message: 'The transaction is not the one this payment was recorded with.',
    })
    expect(await snapshot()).toEqual(before)
  })

  it('refuses a failure no claim was recorded with, writing nothing', async () => {
    const envelope = transferEnvelope(42n)
    fetchTransactionMock.mockResolvedValue(refused(envelope))
    await expect(
      recordConfirmedOrder(TREASURY, hashOf(envelope), BY_OWNER)
    ).rejects.toMatchObject({
      status: 409,
      message: 'The transaction is not the one this payment was recorded with.',
    })
    await expectNothingWritten()
  })

  it("takes the landed transaction's order over a rival claim, and drops the claim's reference", async () => {
    const claim = transferEnvelope(42n)
    await recordSignedOrder(TREASURY, claim.toXDR(), BY_OWNER, {
      reference: 'Invoice 7',
    })
    const landed = transferEnvelope(42n, { timeout: 90 })
    fetchTransactionMock.mockResolvedValue(
      succeeded(landed, [events.payOk(42n)])
    )

    const { order } = await recordConfirmedOrder(
      TREASURY,
      hashOf(landed),
      BY_SIGNER
    )
    expect(order).toMatchObject({
      status: 'validated',
      createdTxHash: hashOf(landed),
      reference: null,
      createdBy: SIGNER,
    })
    const rows = await activity()
    expect(rows.find((r) => r.paymentId === order.id)).toMatchObject({
      status: 'validated',
      txHash: hashOf(landed),
    })
    expect(rows.find((r) => r.paymentId !== order.id)).toMatchObject({
      status: 'failed',
      txHash: hashOf(claim),
    })
  })

  it('refuses a transaction whose pay_ok names another recipient or amount, writing nothing', async () => {
    const envelope = transferEnvelope(42n)
    for (const event of [
      events.payOk(42n, 1n),
      events.payOk(42n, 25_000_000n, STRANGER),
    ]) {
      fetchTransactionMock.mockResolvedValue(succeeded(envelope, [event]))
      await expect(
        recordConfirmedOrder(TREASURY, hashOf(envelope), BY_OWNER)
      ).rejects.toThrow('The transaction did not make this payment.')
    }
    await expectNothingWritten()
  })

  it('refuses an author who is not a signer on chain, before reading the transaction', async () => {
    await expect(
      recordConfirmedOrder(TREASURY, 'a'.repeat(64), { address: STRANGER })
    ).rejects.toMatchObject({ status: 403, message: NOT_A_SIGNER })
    expect(fetchTransactionMock).not.toHaveBeenCalled()
    await expectNothingWritten()
  })

  it('answers 404 for a transaction the RPC does not know, writing nothing', async () => {
    fetchTransactionMock.mockResolvedValue(unknownToRpc())
    await expect(
      recordConfirmedOrder(TREASURY, 'a'.repeat(64), BY_OWNER)
    ).rejects.toMatchObject({
      status: 404,
      message:
        'Transaction not found. If it was just submitted, try again in a few seconds.',
    })
    await expectNothingWritten()
  })

  it('records a confirmed schedule and queues it with the relayer', async () => {
    const envelope = scheduleEnvelope({
      startLedger: LEDGER + 100,
      endLedger: LEDGER + 1_000,
      intervalLedgers: 0,
      maxExecutions: 1,
    })
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.intentCreated()])
    )
    const { order, queue } = await recordConfirmedOrder(
      TREASURY,
      hashOf(envelope),
      BY_OWNER
    )
    expect(order).toMatchObject({ kind: 'deferred', status: 'validated' })
    expect(enqueueMock).toHaveBeenCalledWith(SA, INTENT)
    expect(queue).toEqual({ queued: true })
  })

  describe('the plan of a landed schedule', () => {
    const clock = { ledger: LEDGER, closeTime: new Date(CLOSED_AT * 1000) }
    const plan: CalendarPlan = {
      frequency: 'weekly',
      firstDate: '2027-01-04',
      endDate: '2027-01-25',
    }
    const projection = projectSchedule(plan, clock)
    const fields: IntentFields = {
      startLedger: projection.startLedger,
      endLedger: projection.endLedger,
      intervalLedgers: projection.intervalLedgers,
      maxExecutions: projection.maxExecutions,
    }
    const STORED = { frequency: 'weekly', firstDate: '2027-01-04' }
    // A plan already on the row, set by someone else before plans were
    // checked against their author.
    const OTHER_PLAN = { frequency: 'weekly' as const, firstDate: '2027-02-01' }

    async function confirm(
      author: { address: string },
      options: Parameters<typeof scheduleEnvelope>[1] = {}
    ) {
      const envelope = scheduleEnvelope(fields, options)
      fetchTransactionMock.mockResolvedValue(
        succeeded(envelope, [events.intentCreated()])
      )
      return recordConfirmedOrder(TREASURY, hashOf(envelope), author, { plan })
    }

    async function seedWithOtherPlan(
      options: Parameters<typeof scheduleEnvelope>[1] = {}
    ) {
      return confirmOrder({
        smartAccountId: SA,
        kind: 'recurring',
        asset: USDC,
        recipients: [{ address: DEST, amount: '3500000000' }],
        amount: 3_500_000_000n,
        intentId: INTENT,
        maxExecutions: 4,
        plan: OTHER_PLAN,
        createdTxHash: hashOf(scheduleEnvelope(fields, options)),
      })
    }

    it("ignores a signer's plan for a transaction they did not sign, and still confirms and queues it", async () => {
      const { order, queue } = await confirm(BY_SIGNER)
      expect(order).toMatchObject({ status: 'validated', plan: null })
      expect(queue).toEqual({ queued: true })
    })

    it("keeps the plan of the transaction's source", async () => {
      const { order } = await confirm(BY_SIGNER, { source: SIGNER })
      expect(order.plan).toEqual(STORED)
    })

    it('keeps the plan of a signer the transaction carries authorization from', async () => {
      const { order } = await confirm(BY_SIGNER, { authorizers: [SA, SIGNER] })
      expect(order.plan).toEqual(STORED)
    })

    it("keeps the owner's plan, though the owner signed nothing", async () => {
      const { order } = await confirm(BY_OWNER)
      expect(order.plan).toEqual(STORED)
    })

    it('lets the author replace a plan someone else set', async () => {
      const seeded = await seedWithOtherPlan({ source: SIGNER })
      await confirm(BY_SIGNER, { source: SIGNER })
      expect((await getOrder(SA, seeded.id))?.plan).toEqual(STORED)
    })

    it('lets the owner replace a plan someone else set', async () => {
      const seeded = await seedWithOtherPlan()
      await confirm(BY_OWNER)
      expect((await getOrder(SA, seeded.id))?.plan).toEqual(STORED)
    })

    it('leaves a plan someone else set as it was for a non-author', async () => {
      const seeded = await seedWithOtherPlan()
      await confirm(BY_SIGNER)
      expect((await getOrder(SA, seeded.id))?.plan).toEqual(OTHER_PLAN)
    })

    it("does not check a non-author's plan at all: one the intent does not honour changes nothing", async () => {
      const envelope = scheduleEnvelope(fields)
      fetchTransactionMock.mockResolvedValue(
        succeeded(envelope, [events.intentCreated()])
      )
      const { order } = await recordConfirmedOrder(
        TREASURY,
        hashOf(envelope),
        BY_SIGNER,
        { plan: { ...plan, endDate: '2027-02-01' } }
      )
      expect(order).toMatchObject({ status: 'validated', plan: null })
    })
  })

  it('keeps a confirmed schedule the relayer refuses, and says why', async () => {
    const envelope = scheduleEnvelope({
      startLedger: LEDGER + 100,
      endLedger: LEDGER + 1_000,
      intervalLedgers: 0,
      maxExecutions: 1,
    })
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.intentCreated()])
    )
    enqueueMock.mockRejectedValue(queueRefusal('Relayer limit reached.'))
    const { queue } = await recordConfirmedOrder(
      TREASURY,
      hashOf(envelope),
      BY_OWNER
    )
    expect(queue).toEqual({ queued: false, message: 'Relayer limit reached.' })
    expect(await orders()).toHaveLength(1)
  })

  it('keeps a confirmed schedule the relayer could not queue, saying only to try again', async () => {
    const envelope = scheduleEnvelope({
      startLedger: LEDGER + 100,
      endLedger: LEDGER + 1_000,
      intervalLedgers: 0,
      maxExecutions: 1,
    })
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.intentCreated()])
    )
    const failure = new Error(
      'connect ECONNREFUSED https://rpc.example/?key=secret'
    )
    enqueueMock.mockRejectedValue(failure)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { queue } = await recordConfirmedOrder(
      TREASURY,
      hashOf(envelope),
      BY_OWNER
    )
    expect(queue).toEqual({
      queued: false,
      message: 'Could not queue the schedule. Try again.',
    })
    expect(logged).toHaveBeenCalledWith(
      `Could not queue schedule ${INTENT} of ${SA}.`,
      failure
    )
    logged.mockRestore()
    expect(await orders()).toHaveLength(1)
  })
})

describe('settleOrder', () => {
  async function pendingTransfer(nonce = 42n) {
    const envelope = transferEnvelope(nonce)
    const { order } = await recordSignedOrder(
      TREASURY,
      envelope.toXDR(),
      BY_OWNER
    )
    return { envelope, order }
  }
  const afterExpiry = (envelope: ReturnType<typeof transferEnvelope>) => ({
    ledger: LEDGER,
    closeTime: new Date(expiryOf(envelope) + 1_000),
  })

  it('validates a pending payment that landed', async () => {
    const { envelope, order } = await pendingTransfer()
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.payOk(42n)])
    )
    await settleOrder(TREASURY, order)
    expect((await getOrder(SA, order.id))?.status).toBe('validated')
    expect((await activity())[0]).toMatchObject({
      status: 'validated',
      ledger: LEDGER,
    })
  })

  it('leaves an unknown transaction pending while the chain has not passed its expiry', async () => {
    const { envelope, order } = await pendingTransfer()
    fetchTransactionMock.mockResolvedValue(unknownToRpc())
    readLatestLedgerMock.mockResolvedValue({
      ledger: LEDGER,
      closeTime: new Date(expiryOf(envelope)),
    })
    await settleOrder(TREASURY, order)
    expect((await getOrder(SA, order.id))?.status).toBe('pending')
    expect(readNonceUsedMock).not.toHaveBeenCalled()
  })

  it('fails an expired payment whose nonce is unused: never included', async () => {
    const { envelope, order } = await pendingTransfer()
    fetchTransactionMock.mockResolvedValue(unknownToRpc())
    readLatestLedgerMock.mockResolvedValue(afterExpiry(envelope))
    readNonceUsedMock.mockResolvedValue(false)
    await settleOrder(TREASURY, order)
    expect(readNonceUsedMock).toHaveBeenCalledWith(
      expect.objectContaining({ smartAccount: SA }),
      OWNER,
      42n
    )
    expect((await getOrder(SA, order.id))?.status).toBe('failed')
    expect((await activity())[0]).toMatchObject({
      status: 'failed',
      detail: 'Never included before it expired.',
    })
  })

  describe("a signer's claim that never lands", () => {
    async function signerTransfer() {
      const envelope = transferEnvelope(42n)
      const { order } = await recordSignedOrder(
        TREASURY,
        envelope.toXDR(),
        BY_SIGNER
      )
      fetchTransactionMock.mockResolvedValue(unknownToRpc())
      readLatestLedgerMock.mockResolvedValue(afterExpiry(envelope))
      return order
    }

    it('fails, never included, without a row in Activity', async () => {
      const order = await signerTransfer()
      readNonceUsedMock.mockResolvedValue(false)
      await settleOrder(TREASURY, order)
      expect((await getOrder(SA, order.id))?.status).toBe('failed')
      expect(await activity()).toHaveLength(0)
    })

    it('stays pending, outcome unknown, without a row in Activity', async () => {
      const order = await signerTransfer()
      readNonceUsedMock.mockResolvedValue(true)
      await settleOrder(TREASURY, order)
      expect((await getOrder(SA, order.id))?.status).toBe('pending')
      expect(await activity()).toHaveLength(0)
    })

    it("fails as a rival once another transaction lands, leaving only the landed payment's row", async () => {
      const order = await signerTransfer()
      const landed = transferEnvelope(42n, { timeout: 90 })
      fetchTransactionMock.mockResolvedValue(
        succeeded(landed, [events.payOk(42n)])
      )
      await recordConfirmedOrder(TREASURY, hashOf(landed), BY_OWNER)
      expect((await getOrder(SA, order.id))?.status).toBe('failed')
      const rows = await activity()
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        status: 'validated',
        txHash: hashOf(landed),
      })
    })
  })

  it('leaves an expired payment whose nonce is used pending, outcome unknown', async () => {
    // The nonce may have been used by another transaction: no proof that
    // this envelope is the one that landed.
    const { envelope, order } = await pendingTransfer()
    fetchTransactionMock.mockResolvedValue(unknownToRpc())
    readLatestLedgerMock.mockResolvedValue(afterExpiry(envelope))
    readNonceUsedMock.mockResolvedValue(true)
    await settleOrder(TREASURY, order)
    expect(await getOrder(SA, order.id)).toMatchObject({
      status: 'pending',
      createdTxHash: hashOf(envelope),
    })
    expect((await activity())[0]).toMatchObject({
      status: 'pending',
      detail:
        'Outcome unknown: the network no longer reports this transaction.',
    })
  })

  it('leaves an expired schedule whose intent exists pending, and does not queue it', async () => {
    const envelope = scheduleEnvelope({
      startLedger: LEDGER + 100,
      endLedger: LEDGER + 1_000,
      intervalLedgers: 0,
      maxExecutions: 1,
    })
    const { order } = await recordSignedOrder(
      TREASURY,
      envelope.toXDR(),
      BY_OWNER
    )
    fetchTransactionMock.mockResolvedValue(unknownToRpc())
    readLatestLedgerMock.mockResolvedValue(afterExpiry(envelope))
    readIntentMock.mockResolvedValue({ found: true, intent: {} })
    await settleOrder(TREASURY, order)
    expect((await getOrder(SA, order.id))?.status).toBe('pending')
    expect(enqueueMock).not.toHaveBeenCalled()
  })

  it('fails a landed transaction whose pay_ok does not match the order', async () => {
    const { envelope, order } = await pendingTransfer()
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.payOk(42n, 1n)])
    )
    await settleOrder(TREASURY, order)
    expect((await getOrder(SA, order.id))?.status).toBe('failed')
  })

  it('fails an expired claim once the chain confirmed another transaction for its nonce', async () => {
    const { envelope, order } = await pendingTransfer()
    await confirmOrder({
      smartAccountId: SA,
      kind: 'transfer',
      asset: USDC,
      recipients: [{ address: DEST, amount: '25000000' }],
      amount: 25_000_000n,
      nonce: 42n,
      createdTxHash: 'f'.repeat(64),
    })
    fetchTransactionMock.mockResolvedValue(unknownToRpc())
    readLatestLedgerMock.mockResolvedValue(afterExpiry(envelope))
    readNonceUsedMock.mockResolvedValue(true)
    await settleOrder(TREASURY, order)
    expect((await getOrder(SA, order.id))?.status).toBe('failed')
  })

  it('turns to the next pending order after one whose outcome is unknown', async () => {
    const first = await pendingTransfer(1n)
    const second = await pendingTransfer(2n)
    fetchTransactionMock.mockResolvedValue(unknownToRpc())
    readLatestLedgerMock.mockResolvedValue(afterExpiry(first.envelope))
    readNonceUsedMock.mockResolvedValue(true)

    await settlePendingOrders(TREASURY, 1)
    await settlePendingOrders(TREASURY, 1)
    expect(fetchTransactionMock.mock.calls.map(([hash]) => hash)).toEqual([
      hashOf(first.envelope),
      hashOf(second.envelope),
    ])
  })

  it('fails an expired schedule whose intent does not exist', async () => {
    const envelope = scheduleEnvelope({
      startLedger: LEDGER + 100,
      endLedger: LEDGER + 1_000,
      intervalLedgers: 0,
      maxExecutions: 1,
    })
    const { order } = await recordSignedOrder(
      TREASURY,
      envelope.toXDR(),
      BY_OWNER
    )
    fetchTransactionMock.mockResolvedValue(unknownToRpc())
    readLatestLedgerMock.mockResolvedValue(afterExpiry(envelope))
    readIntentMock.mockResolvedValue({ found: false })
    await settleOrder(TREASURY, order)
    expect((await getOrder(SA, order.id))?.status).toBe('failed')
    expect(enqueueMock).not.toHaveBeenCalled()
  })

  it('settles the others when one read fails', async () => {
    const first = await pendingTransfer(1n)
    const second = await pendingTransfer(2n)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fetchTransactionMock.mockImplementation(async (hash) => {
      if (hash === hashOf(first.envelope)) throw new Error('rpc down')
      return succeeded(second.envelope, [events.payOk(2n)])
    })
    await settlePendingOrders(TREASURY, 5)
    expect((await getOrder(SA, first.order.id))?.status).toBe('pending')
    expect((await getOrder(SA, second.order.id))?.status).toBe('validated')
    warn.mockRestore()
  })
})

describe('recordDeposit', () => {
  const envelope = callEnvelope('transfer', [], { contract: USDC })

  it('records what each token moved into the treasury, once', async () => {
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [
        events.transfer(USDC, STRANGER, SA, 10n),
        events.transfer(XLM, STRANGER, SA, 5n),
      ])
    )
    await recordDeposit(TREASURY, hashOf(envelope))
    await recordDeposit(TREASURY, hashOf(envelope))
    const rows = await activity()
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.asset === USDC)).toMatchObject({
      kind: 'deposit',
      status: 'validated',
      amount: '10',
      counterparty: STRANGER,
    })
  })

  it('refuses a transaction that paid nothing into the treasury, writing nothing', async () => {
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.transfer(USDC, SA, STRANGER, 10n)])
    )
    await expect(recordDeposit(TREASURY, hashOf(envelope))).rejects.toThrow(
      'The transaction made no deposit into this treasury.'
    )
    await expectNothingWritten()
  })

  it('refuses a transaction the chain refused, writing nothing', async () => {
    fetchTransactionMock.mockResolvedValue(refused(envelope))
    await expect(recordDeposit(TREASURY, hashOf(envelope))).rejects.toThrow(
      'The transaction failed on chain: it made no deposit.'
    )
    await expectNothingWritten()
  })
})

describe('recordChanges', () => {
  const envelope = callEnvelope('add_guardian', [])

  it('records one row per change, two guardians included, and stays at two', async () => {
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [
        events.guardianAdded(STRANGER),
        events.guardianAdded(SIGNER),
      ])
    )
    await recordChanges(TREASURY, hashOf(envelope))
    await recordChanges(TREASURY, hashOf(envelope))
    const rows = await activity()
    expect(rows.map((row) => row.counterparty).sort()).toEqual(
      [SIGNER, STRANGER].sort()
    )
    expect(rows[0]).toMatchObject({
      kind: 'change',
      action: 'guardian_added',
      effectiveLedger: 7_000,
    })
  })

  it('refuses a transaction that changed nothing, writing nothing', async () => {
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.payOk(1n)])
    )
    await expect(recordChanges(TREASURY, hashOf(envelope))).rejects.toThrow(
      'The transaction changed nothing this treasury records.'
    )
    await expectNothingWritten()
  })
})

describe('the new limit an asset rule change records', () => {
  // Recorded on testnet: the policy engine (PE) setting USDC's rule to
  // enabled, at most 10,000 USDC a transfer.
  const recorded = TESTNET_TRANSACTIONS.setAssetRule
  const assetEvent = xdr.ContractEvent.fromXDR(
    recorded.contractEventsXdr[0][0],
    'base64'
  )
  const recordedReply = {
    status: 'SUCCESS',
    ledger: recorded.ledger,
    createdAt: recorded.createdAt,
    envelopeXdr: xdr.TransactionEnvelope.fromXDR(
      recorded.envelopeXdr,
      'base64'
    ),
    events: { contractEventsXdr: [[assetEvent]], transactionEventsXdr: [] },
  } as unknown as Awaited<ReturnType<typeof fetchTransactionMock>>
  const ruleArgs = (enabled: boolean, max: bigint) => [
    nativeToScVal(USDC, { type: 'address' }),
    xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('enabled'),
        val: xdr.ScVal.scvBool(enabled),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('max_single_transfer'),
        val: nativeToScVal(max, { type: 'i128' }),
      }),
    ]),
  ]

  it('reads it from the call that set it, as base units', async () => {
    fetchTransactionMock.mockResolvedValue(recordedReply)
    await recordChanges(TREASURY, recorded.hash)
    expect(await activity()).toEqual([
      expect.objectContaining({
        kind: 'change',
        action: 'asset_rule_set',
        counterparty: USDC,
        asset: USDC,
        amount: '100000000000',
        detail: null,
      }),
    ])
  })

  it('reads it the same way when the indexer finds the change', async () => {
    fetchTransactionMock.mockResolvedValue(recordedReply)
    await recordTransactionFacts(
      TREASURY,
      {
        txHash: recorded.hash,
        ledger: recorded.ledger,
        at: new Date(recorded.createdAt * 1000),
      },
      factsOfEvents(TREASURY, [
        {
          contractId: PE,
          topics: assetEvent.body().v0().topics(),
          value: assetEvent.body().v0().data(),
          eventId: `${recorded.hash}:0:0`,
        },
      ])
    )
    expect((await activity())[0]).toMatchObject({
      action: 'asset_rule_set',
      asset: USDC,
      amount: '100000000000',
    })
  })

  describe('when the indexer finds it and the RPC does not return its transaction', () => {
    const indexed = () =>
      recordTransactionFacts(
        TREASURY,
        {
          txHash: recorded.hash,
          ledger: recorded.ledger,
          at: new Date(recorded.createdAt * 1000),
        },
        factsOfEvents(TREASURY, [
          {
            contractId: PE,
            topics: assetEvent.body().v0().topics(),
            value: assetEvent.body().v0().data(),
            eventId: `${recorded.hash}:0:0`,
          },
        ])
      )

    it('reads it again on the next pass while the RPC should still keep it', async () => {
      fetchTransactionMock.mockResolvedValue(
        unknownToRpc({ oldestLedger: recorded.ledger })
      )
      await expect(indexed()).rejects.toThrow(
        `The RPC does not have transaction ${recorded.hash} yet, though it keeps ledger ${recorded.ledger}; reading it again on the next pass.`
      )
      expect(await activity()).toHaveLength(0)
    })

    it('records the change without a limit once the RPC no longer keeps it', async () => {
      fetchTransactionMock.mockResolvedValue(
        unknownToRpc({ oldestLedger: recorded.ledger + 1 })
      )
      await indexed()
      expect((await activity())[0]).toMatchObject({
        action: 'asset_rule_set',
        counterparty: USDC,
        amount: null,
      })
    })
  })

  it('records a disabled rule as disabled, with no limit', async () => {
    const envelope = callEnvelope('set_asset_rule', ruleArgs(false, 0n), {
      contract: PE,
    })
    fetchTransactionMock.mockResolvedValue(succeeded(envelope, [assetEvent]))
    await recordChanges(TREASURY, hashOf(envelope))
    expect((await activity())[0]).toMatchObject({
      action: 'asset_rule_set',
      amount: null,
      detail: 'disabled',
    })
  })

  it('records the change without a limit when the rule was not set by the call itself', async () => {
    // Through another contract: the arguments are not the envelope's.
    const envelope = callEnvelope('set_asset_rule', ruleArgs(true, 5n), {
      contract: SA,
    })
    fetchTransactionMock.mockResolvedValue(succeeded(envelope, [assetEvent]))
    await recordChanges(TREASURY, hashOf(envelope))
    expect((await activity())[0]).toMatchObject({
      action: 'asset_rule_set',
      counterparty: USDC,
      amount: null,
      detail: null,
    })
  })
})

describe('recordCancellation', () => {
  const envelope = callEnvelope('cancel_scheduled_payment', [])

  async function schedule() {
    return recordChainOrder({
      smartAccountId: SA,
      kind: 'recurring',
      asset: USDC,
      recipients: [{ address: DEST, amount: '10' }],
      amount: 10n,
      intentId: INTENT,
      maxExecutions: 4,
    })
  }

  it('records the cancel its registry event proves, and blocks the job', async () => {
    const order = await schedule()
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.intentCancelled()])
    )
    const updated = await recordCancellation(
      TREASURY,
      order.id,
      hashOf(envelope)
    )
    expect(updated).toMatchObject({
      cancelledAt: new Date(CLOSED_AT * 1000).toISOString(),
      cancelTxHash: hashOf(envelope),
    })
    expect((await activity())[0]).toMatchObject({
      kind: 'cancellation',
      status: 'cancelled',
      paymentId: order.id,
    })
    expect(blockMock).toHaveBeenCalledWith(SA, INTENT)
  })

  it('refuses a transaction that cancelled another schedule, writing nothing', async () => {
    const order = await schedule()
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.intentCancelled('cd'.repeat(32))])
    )
    await expect(
      recordCancellation(TREASURY, order.id, hashOf(envelope))
    ).rejects.toThrow('The transaction did not cancel this schedule.')
    expect((await getOrder(SA, order.id))?.cancelledAt).toBeNull()
    expect(await activity()).toHaveLength(0)
    expect(blockMock).not.toHaveBeenCalled()
  })

  it('answers 404 for a payment of another treasury or none', async () => {
    await expect(
      recordCancellation(TREASURY, crypto.randomUUID(), hashOf(envelope))
    ).rejects.toMatchObject({ status: 404, message: 'Payment not found.' })
    expect(fetchTransactionMock).not.toHaveBeenCalled()
  })
})

describe('recordIntentCancellation', () => {
  const envelope = callEnvelope('cancel_scheduled_payment', [])

  function schedule(intentId: string) {
    return recordChainOrder({
      smartAccountId: SA,
      kind: 'recurring',
      asset: USDC,
      recipients: [{ address: DEST, amount: '10' }],
      amount: 10n,
      intentId,
      maxExecutions: 4,
    })
  }

  it('records a schedule older than the newest 50 orders, and blocks its job', async () => {
    const order = await schedule(INTENT)
    for (let index = 1; index <= 50; index += 1) {
      await schedule(index.toString(16).padStart(64, '0'))
    }
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.intentCancelled()])
    )

    const updated = await recordIntentCancellation(
      TREASURY,
      `0x${INTENT.toUpperCase()}`,
      hashOf(envelope)
    )

    expect(updated).toMatchObject({
      id: order.id,
      cancelledAt: new Date(CLOSED_AT * 1000).toISOString(),
      cancelTxHash: hashOf(envelope),
    })
    expect(await activity()).toEqual([
      expect.objectContaining({
        kind: 'cancellation',
        status: 'cancelled',
        paymentId: order.id,
      }),
    ])
    expect(blockMock).toHaveBeenCalledWith(SA, INTENT)
  })

  it('records nothing for an intent the transaction did not cancel', async () => {
    const order = await schedule(INTENT)
    const forged = 'cd'.repeat(32)
    await schedule(forged)
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.intentCancelled()])
    )

    await expect(
      recordIntentCancellation(TREASURY, forged, hashOf(envelope))
    ).rejects.toThrow('The transaction did not cancel this schedule.')
    expect((await getOrder(SA, order.id))?.cancelledAt).toBeNull()
    expect(await activity()).toHaveLength(0)
    expect(blockMock).not.toHaveBeenCalled()
  })

  it('records nothing for a forged intent id with no cancel event and no order', async () => {
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.intentCancelled()])
    )

    await expect(
      recordIntentCancellation(TREASURY, 'ef'.repeat(32), hashOf(envelope))
    ).rejects.toThrow('The transaction did not cancel this schedule.')
    expect(await orders()).toHaveLength(0)
    expect(await activity()).toHaveLength(0)
    expect(blockMock).not.toHaveBeenCalled()
  })

  it('answers 404 for a cancel the records have no order for, writing nothing', async () => {
    fetchTransactionMock.mockResolvedValue(
      succeeded(envelope, [events.intentCancelled()])
    )

    await expect(
      recordIntentCancellation(TREASURY, INTENT, hashOf(envelope))
    ).rejects.toMatchObject({ status: 404, message: 'Payment not found.' })
    expect(await activity()).toHaveLength(0)
    expect(blockMock).not.toHaveBeenCalled()
  })
})

describe('recordTransactionFacts', () => {
  const landing = {
    txHash: 'e'.repeat(64),
    ledger: LEDGER,
    at: new Date(CLOSED_AT * 1000),
  }
  const intent = {
    asset: USDC,
    destination: DEST,
    amount: 10n,
    start_ledger: LEDGER + 100,
    end_ledger: LEDGER + 1_000,
    interval_ledgers: 0,
    max_executions: 1,
    execution_count: 0,
  }

  // An RPC whose window starts past the transaction's ledger.
  const agedOutOfRpc = () => unknownToRpc({ oldestLedger: LEDGER + 1 })
  const splitPaid = (nonce = 7n, txHash = landing.txHash) => ({
    type: 'split_paid' as const,
    asset: USDC,
    recipientCount: 2,
    nonce,
    eventId: `${txHash}:0:0`,
  })

  it('records a split with the amounts its envelope carries', async () => {
    const envelope = splitEnvelope(7n)
    fetchTransactionMock.mockResolvedValue(succeeded(envelope, []))
    const recorded = await recordTransactionFacts(
      TREASURY,
      { ...landing, txHash: hashOf(envelope) },
      [splitPaid(7n, hashOf(envelope))]
    )
    expect(recorded).toBe(1)
    const [order] = await orders()
    expect(order).toMatchObject({
      kind: 'split',
      status: 'validated',
      recipients: [
        { address: DEST, amount: '10' },
        { address: OWNER, amount: '15' },
      ],
    })
  })

  describe('a split whose envelope it cannot read as this treasury paying', () => {
    // A split the treasury paid through another contract's call.
    const envelope = splitEnvelope(7n, { contract: USDC })
    const at = { ...landing, txHash: hashOf(envelope) }
    const warn = vi.fn()
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(warn)
    })
    afterEach(() => {
      vi.mocked(console.warn).mockRestore()
      warn.mockReset()
    })

    it('records it from the transfers its events show leaving the treasury', async () => {
      fetchTransactionMock.mockResolvedValue(
        succeeded(envelope, [
          events.splitOk(7n),
          events.transfer(USDC, SA, DEST, 10n),
          events.transfer(USDC, SA, OWNER, 15n),
        ])
      )
      const recorded = await recordTransactionFacts(TREASURY, at, [
        splitPaid(7n, at.txHash),
      ])
      expect(recorded).toBe(1)
      const [order] = await orders()
      expect(order).toMatchObject({
        kind: 'split',
        status: 'validated',
        asset: USDC,
        amount: '25',
        nonce: '7',
        recipients: [
          { address: DEST, amount: '10' },
          { address: OWNER, amount: '15' },
        ],
      })
      const [row] = await activity()
      expect(row).toMatchObject({
        kind: 'payment',
        paymentId: order.id,
        status: 'validated',
        txHash: at.txHash,
      })
    })

    it('records two splits of one transaction, in two assets, each with its own terms', async () => {
      fetchTransactionMock.mockResolvedValue(
        succeeded(envelope, [
          events.transfer(USDC, SA, DEST, 10n),
          events.transfer(USDC, SA, OWNER, 15n),
          events.transfer(XLM, SA, DEST, 5n),
        ])
      )
      const recorded = await recordTransactionFacts(TREASURY, at, [
        splitPaid(7n, at.txHash),
        {
          type: 'split_paid',
          asset: XLM,
          recipientCount: 1,
          nonce: 8n,
          eventId: `${at.txHash}:0:1`,
        },
      ])
      expect(recorded).toBe(2)
      const byNonce = (await orders()).sort((a, b) =>
        String(a.nonce).localeCompare(String(b.nonce))
      )
      expect(byNonce).toEqual([
        expect.objectContaining({
          nonce: '7',
          asset: USDC,
          amount: '25',
          createdTxHash: at.txHash,
          recipients: [
            { address: DEST, amount: '10' },
            { address: OWNER, amount: '15' },
          ],
        }),
        expect.objectContaining({
          nonce: '8',
          asset: XLM,
          amount: '5',
          createdTxHash: at.txHash,
          recipients: [{ address: DEST, amount: '5' }],
        }),
      ])
      expect((await activity()).map((row) => row.paymentId).sort()).toEqual(
        byNonce.map((order) => order.id).sort()
      )
    })

    it('keeps the evidence, marked, when the events do not show every recipient', async () => {
      fetchTransactionMock.mockResolvedValue(
        succeeded(envelope, [
          events.splitOk(7n),
          events.transfer(USDC, SA, DEST, 10n),
        ])
      )
      const recorded = await recordTransactionFacts(TREASURY, at, [
        splitPaid(7n, at.txHash),
      ])
      expect(recorded).toBe(1)
      expect(await orders()).toHaveLength(0)
      expect(await activity()).toEqual([
        expect.objectContaining({
          kind: 'payment',
          paymentId: null,
          status: 'validated',
          asset: USDC,
          amount: null,
          counterparty: null,
          txHash: at.txHash,
          ledger: LEDGER,
          eventId: `${at.txHash}:0:0`,
          detail: 'Paid through another contract · details unreadable',
        }),
      ])
      expect(warn).toHaveBeenCalledWith(
        `Split ${at.txHash} cannot be read as this treasury paying; recorded without its details.`,
        expect.objectContaining({
          message: 'The transaction does not call this treasury.',
        })
      )
    })

    it('records the marked row once, however often the transaction is read', async () => {
      fetchTransactionMock.mockResolvedValue(
        succeeded(envelope, [events.splitOk(7n)])
      )
      await recordTransactionFacts(TREASURY, at, [splitPaid(7n, at.txHash)])
      await recordTransactionFacts(TREASURY, at, [splitPaid(7n, at.txHash)])
      expect(await activity()).toHaveLength(1)
    })
  })

  describe('a split already in the records', () => {
    const envelope = splitEnvelope(7n)
    const at = { ...landing, txHash: hashOf(envelope) }
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
    })
    afterEach(() => {
      vi.mocked(console.warn).mockRestore()
    })

    it('adds no marked row beside a split confirmed in the app', async () => {
      fetchTransactionMock.mockResolvedValue(succeeded(envelope, []))
      await recordTransactionFacts(TREASURY, at, [splitPaid(7n, at.txHash)])
      fetchTransactionMock.mockResolvedValue(unknownToRpc())

      await recordTransactionFacts(TREASURY, at, [splitPaid(7n, at.txHash)])

      expect(await activity()).toHaveLength(1)
      expect((await activity())[0].paymentId).not.toBeNull()
    })

    it("validates the app's pending claim with its terms: its envelope is the one that landed", async () => {
      const { order: claim } = await recordSignedOrder(
        TREASURY,
        envelope.toXDR(),
        BY_OWNER
      )
      fetchTransactionMock.mockResolvedValue(unknownToRpc())

      await recordTransactionFacts(TREASURY, at, [splitPaid(7n, at.txHash)])

      expect(await orders()).toEqual([
        expect.objectContaining({ id: claim.id, status: 'validated' }),
      ])
      expect(await activity()).toEqual([
        expect.objectContaining({ paymentId: claim.id, status: 'validated' }),
      ])
    })

    it('drops the marked row once the split is recorded with its terms', async () => {
      fetchTransactionMock.mockResolvedValue(agedOutOfRpc())
      await recordTransactionFacts(TREASURY, at, [splitPaid(7n, at.txHash)])
      fetchTransactionMock.mockResolvedValue(succeeded(envelope, []))

      await recordTransactionFacts(TREASURY, at, [splitPaid(7n, at.txHash)])

      const [order] = await orders()
      expect(await activity()).toEqual([
        expect.objectContaining({ paymentId: order.id, detail: null }),
      ])
    })

    describe('beside another split of the same transaction', () => {
      // Two splits in one transaction: nonce 7 at event 0, nonce 8 at 1.
      const other = {
        type: 'split_paid' as const,
        asset: XLM,
        recipientCount: 2,
        nonce: 8n,
        eventId: `${at.txHash}:0:1`,
      }
      const markedOther = expect.objectContaining({
        paymentId: null,
        asset: XLM,
        eventId: other.eventId,
      })
      async function markBoth() {
        fetchTransactionMock.mockResolvedValue(agedOutOfRpc())
        await recordTransactionFacts(TREASURY, at, [
          splitPaid(7n, at.txHash),
          other,
        ])
        expect(await activity()).toHaveLength(2)
      }
      const landed = () =>
        succeeded(envelope, [events.splitOk(7n), events.splitOk(8n, 2, XLM)])

      it('keeps the marked row of the unreadable one when the other is read', async () => {
        // The XLM split's events miss a recipient: only the USDC one reads.
        fetchTransactionMock.mockResolvedValue(
          succeeded(splitEnvelope(9n, { contract: USDC }), [
            events.transfer(USDC, SA, DEST, 10n),
            events.transfer(USDC, SA, OWNER, 15n),
            events.transfer(XLM, SA, DEST, 5n),
          ])
        )
        await recordTransactionFacts(TREASURY, at, [
          other,
          splitPaid(7n, at.txHash),
        ])
        const [order] = await orders()
        expect(order).toMatchObject({ nonce: '7', asset: USDC })
        expect(await activity()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ paymentId: order.id }),
            markedOther,
          ])
        )
        expect(await activity()).toHaveLength(2)
      })

      it('drops only its own marked row when the app confirms one of them', async () => {
        await markBoth()
        fetchTransactionMock.mockResolvedValue(landed())

        await recordConfirmedOrder(TREASURY, at.txHash, BY_OWNER)

        const [order] = await orders()
        expect(await activity()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ paymentId: order.id }),
            markedOther,
          ])
        )
        expect(await activity()).toHaveLength(2)
      })

      it('drops only its own marked row when its pending claim settles', async () => {
        await markBoth()
        // The claim reached the records after the indexer's pass.
        const { order: claim } = await recordSignedOrder(
          TREASURY,
          envelope.toXDR(),
          BY_OWNER
        )
        await harness.db
          .delete(treasuryActivity)
          .where(eq(treasuryActivity.paymentId, claim.id))
        fetchTransactionMock.mockResolvedValue(landed())

        await settleOrder(TREASURY, claim)

        expect(await activity()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ paymentId: claim.id }),
            markedOther,
          ])
        )
        expect(await activity()).toHaveLength(2)
      })
    })
  })

  it('reads a split again on the next pass while the RPC should still keep its transaction', async () => {
    fetchTransactionMock.mockResolvedValue(
      unknownToRpc({ oldestLedger: LEDGER })
    )
    await expect(
      recordTransactionFacts(TREASURY, landing, [splitPaid()])
    ).rejects.toThrow(
      `The RPC does not have transaction ${landing.txHash} yet, though it keeps ledger ${LEDGER}; reading it again on the next pass.`
    )
    expect(await orders()).toHaveLength(0)
    expect(await activity()).toHaveLength(0)
  })

  it('keeps the evidence, marked, of a split whose transaction the RPC no longer keeps', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fetchTransactionMock.mockResolvedValue(agedOutOfRpc())
    const recorded = await recordTransactionFacts(TREASURY, landing, [
      splitPaid(),
    ])
    expect(recorded).toBe(1)
    expect(await orders()).toHaveLength(0)
    expect(await activity()).toEqual([
      expect.objectContaining({
        kind: 'payment',
        paymentId: null,
        status: 'validated',
        asset: USDC,
        amount: null,
        detail: 'Transaction no longer kept by the RPC · details unreadable',
      }),
    ])
    warn.mockRestore()
  })

  it('confirms the claim of a schedule made in the app, keeping its reference, and queues it', async () => {
    const envelope = scheduleEnvelope({
      startLedger: LEDGER + 100,
      endLedger: LEDGER + 1_000,
      intervalLedgers: 0,
      maxExecutions: 1,
    })
    const { order: claim } = await recordSignedOrder(
      TREASURY,
      envelope.toXDR(),
      BY_OWNER,
      { reference: 'Rent' }
    )
    readIntentMock.mockResolvedValue({ found: true, intent })
    await recordTransactionFacts(
      TREASURY,
      { ...landing, txHash: hashOf(envelope) },
      [{ type: 'intent_created', intentId: INTENT }]
    )
    expect(await getOrder(SA, claim.id)).toMatchObject({
      status: 'validated',
      reference: 'Rent',
      createdTxHash: hashOf(envelope),
    })
    expect(enqueueMock).toHaveBeenCalledWith(SA, INTENT)
  })

  it('records a schedule made outside the app without queueing it', async () => {
    readIntentMock.mockResolvedValue({ found: true, intent })
    await recordTransactionFacts(TREASURY, landing, [
      { type: 'intent_created', intentId: INTENT },
    ])
    const [order] = await orders()
    expect(order).toMatchObject({
      kind: 'deferred',
      status: 'validated',
      createdTxHash: landing.txHash,
      createdBy: null,
    })
    expect(enqueueMock).not.toHaveBeenCalled()
  })

  it('records a child the relayer paid, backfilling its schedule from get_intent', async () => {
    readIntentMock.mockResolvedValue({ found: true, intent })
    await recordTransactionFacts(TREASURY, landing, [
      {
        type: 'child_paid',
        intentId: INTENT,
        childSequence: 1,
        asset: USDC,
        destination: DEST,
        amount: 10n,
      },
    ])
    const [row] = await activity()
    expect(row).toMatchObject({
      kind: 'payment',
      childSequence: 1,
      status: 'validated',
      txHash: landing.txHash,
    })
    expect((await orders())[0].status).toBe('validated')
  })

  it('records a cancel found in events and blocks the job', async () => {
    readIntentMock.mockResolvedValue({ found: true, intent })
    await recordTransactionFacts(TREASURY, landing, [
      { type: 'intent_cancelled', intentId: INTENT },
    ])
    expect((await orders())[0]).toMatchObject({
      cancelTxHash: landing.txHash,
    })
    expect((await activity())[0]).toMatchObject({
      kind: 'cancellation',
      status: 'cancelled',
    })
    expect(blockMock).toHaveBeenCalledWith(SA, INTENT)
  })

  it('counts each deposit and change row it writes', async () => {
    const recorded = await recordTransactionFacts(TREASURY, landing, [
      { type: 'deposit', asset: USDC, from: STRANGER, amount: 5n },
      {
        type: 'change',
        action: 'guardian_added',
        counterparty: STRANGER,
        effectiveLedger: 7_000,
        detail: null,
        eventId: `${landing.txHash}:0:1`,
      },
    ])
    expect(recorded).toBe(2)
    expect(await activity()).toHaveLength(2)
  })
})
