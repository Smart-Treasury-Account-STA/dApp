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
  treasuries,
  treasuryActivity,
} from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import {
  confirmOrder,
  getActivityCursors,
  getOrder,
  getOrderByIntent,
  getOrderByKey,
  listActivity,
  listLiveScheduleOrders,
  listPendingOrders,
  listRivalClaims,
  markOrderCancelled,
  recordChainOrder,
  recordClaim,
  saveActivityCursor,
  setOrderStatus,
  upsertActivity,
} from '@/lib/payments/store'
import type { LandedOrderInput } from '@/lib/payments/store'

/** PGlite, a real Postgres in-process: the partial unique indexes and the
 * ON CONFLICT rules below are claims about Postgres, which a double could
 * only make about itself. */
const harness = vi.hoisted(() => ({ db: null as unknown as Database }))

vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  getDb: () => harness.db,
}))

const SA = 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ'
const OTHER_SA = 'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS'
const ASSET = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const DEST = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const INTENT = 'ab'.repeat(32)
const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)
const HASH_C = 'c'.repeat(64)

function transfer(overrides: Partial<LandedOrderInput> = {}): LandedOrderInput {
  return {
    smartAccountId: SA,
    kind: 'transfer',
    asset: ASSET,
    recipients: [{ address: DEST, amount: '25000000' }],
    amount: 25_000_000n,
    nonce: 42n,
    createdTxHash: HASH_A,
    validUntil: new Date('2026-12-21T12:02:00Z'),
    createdBy: DEST,
    ...overrides,
  }
}

function schedule(overrides: Partial<LandedOrderInput> = {}): LandedOrderInput {
  return {
    smartAccountId: SA,
    kind: 'recurring',
    asset: ASSET,
    recipients: [{ address: DEST, amount: '3500000000' }],
    amount: 3_500_000_000n,
    intentId: INTENT,
    startLedger: 1000,
    endLedger: 900_000,
    intervalLedgers: 109_309,
    maxExecutions: 4,
    createdTxHash: HASH_C,
    ...overrides,
  }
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
  await harness.db.delete(treasuryActivity)
  await harness.db.delete(payments)
  await harness.db.delete(activityCursors)
  await harness.db.delete(treasuries)
  for (const id of [SA, OTHER_SA]) {
    await harness.db.insert(treasuries).values({
      smartAccountId: id,
      policyEngineId: id,
      intentRegistryId: id,
      recoveryManagerId: id,
      transferAdapterId: id,
      splitAdapterId: id,
      ownerAddress: DEST,
      executorAddress: DEST,
      deployTxHash: HASH_A,
    })
  }
})

async function countRows() {
  return {
    payments: (await harness.db.select().from(payments)).length,
    activity: (await harness.db.select().from(treasuryActivity)).length,
  }
}

describe('recordClaim', () => {
  it('stores a claim keyed on its envelope, pending, amounts as exact strings', async () => {
    const claim = await recordClaim(
      transfer({ amount: 170_141_183_460_469_231_731_687_303_715_884_105_727n })
    )
    expect(claim).toMatchObject({
      status: 'pending',
      nonce: '42',
      createdTxHash: HASH_A,
      amount: '170141183460469231731687303715884105727',
    })
  })

  it('keeps one row per envelope, filling only what it lacks', async () => {
    await recordClaim(schedule({ reference: null, plan: null }))
    const filled = await recordClaim(
      schedule({
        reference: 'Invoice 7',
        plan: { frequency: 'weekly', firstDate: '2027-01-04' },
      })
    )
    const kept = await recordClaim(
      schedule({
        reference: 'Other',
        plan: { frequency: 'monthly', firstDate: '2027-02-01' },
      })
    )
    expect(filled.id).toBe(kept.id)
    expect(kept).toMatchObject({
      reference: 'Invoice 7',
      plan: { frequency: 'weekly', firstDate: '2027-01-04' },
    })
    expect((await countRows()).payments).toBe(1)
  })

  it('keeps two envelopes for one nonce as two pending claims', async () => {
    const first = await recordClaim(transfer({ createdTxHash: HASH_A }))
    const second = await recordClaim(
      transfer({ createdTxHash: HASH_B, amount: 1n })
    )
    expect(second.id).not.toBe(first.id)
    expect((await getOrder(SA, first.id))?.status).toBe('pending')
    expect(second.status).toBe('pending')
  })

  it('never reopens a settled claim on a re-post', async () => {
    const claim = await recordClaim(transfer())
    await setOrderStatus(claim.id, 'failed')
    expect((await recordClaim(transfer())).status).toBe('failed')
  })

  it('refuses an order with neither a nonce nor an intent id, writing nothing', async () => {
    await expect(
      recordClaim(transfer({ nonce: null, intentId: null }))
    ).rejects.toThrow('An order needs its nonce or its intent id.')
    expect((await countRows()).payments).toBe(0)
  })
})

describe('confirmOrder', () => {
  it('keeps two payments of one transaction apart, by their nonce', async () => {
    const first = await confirmOrder(transfer({ nonce: 42n }))
    const second = await confirmOrder(
      transfer({
        nonce: 43n,
        asset: DEST,
        recipients: [{ address: DEST, amount: '5' }],
        amount: 5n,
      })
    )
    expect(second.id).not.toBe(first.id)
    expect(await getOrder(SA, first.id)).toMatchObject({
      nonce: '42',
      asset: ASSET,
      amount: '25000000',
    })
    expect(second).toMatchObject({ nonce: '43', asset: DEST, amount: '5' })
  })

  it("confirms only the claim of the payment's own nonce, in a transaction of two", async () => {
    const claim = await recordClaim(transfer({ nonce: 42n }))
    const other = await confirmOrder(transfer({ nonce: 43n, amount: 5n }))
    expect(other.id).not.toBe(claim.id)
    expect(await getOrder(SA, claim.id)).toMatchObject({
      status: 'pending',
      nonce: '42',
    })
  })

  it("turns the landed claim into the order, keeping the claim's reference, plan and author", async () => {
    const claim = await recordClaim(
      schedule({
        reference: 'Rent',
        createdBy: DEST,
        plan: { frequency: 'weekly', firstDate: '2027-01-04' },
      })
    )
    const confirmed = await confirmOrder(
      schedule({ reference: null, createdBy: null, plan: null })
    )
    expect(confirmed).toMatchObject({
      id: claim.id,
      status: 'validated',
      reference: 'Rent',
      createdBy: DEST,
      plan: { frequency: 'weekly', firstDate: '2027-01-04' },
    })
  })

  it('records a new order for a hash no claim has, leaving the rival claims pending', async () => {
    const rival = await recordClaim(
      transfer({
        createdTxHash: HASH_A,
        recipients: [{ address: OTHER_SA, amount: '1' }],
        amount: 1n,
        reference: 'Forged',
      })
    )
    const confirmed = await confirmOrder(
      transfer({ createdTxHash: HASH_B, reference: null })
    )
    expect(confirmed).toMatchObject({
      status: 'validated',
      createdTxHash: HASH_B,
      amount: '25000000',
      recipients: [{ address: DEST, amount: '25000000' }],
      reference: null,
    })
    expect(confirmed.id).not.toBe(rival.id)
    expect((await getOrder(SA, rival.id))?.status).toBe('pending')
    expect(
      (await listRivalClaims(SA, { nonce: 42n }, HASH_B)).map((c) => c.id)
    ).toEqual([rival.id])
  })

  it('undoes a failure concluded earlier for the same transaction', async () => {
    const claim = await recordClaim(transfer())
    await setOrderStatus(claim.id, 'failed')
    expect((await confirmOrder(transfer())).status).toBe('validated')
  })

  it('keeps one confirmed order per nonce: another hash changes nothing', async () => {
    const first = await confirmOrder(transfer({ createdTxHash: HASH_A }))
    const second = await confirmOrder(
      transfer({ createdTxHash: HASH_B, amount: 1n })
    )
    expect(second).toEqual(first)
    expect((await countRows()).payments).toBe(1)
  })

  it('fills the gaps of a confirmed order, never its terms', async () => {
    await confirmOrder(schedule({ startLedger: null, reference: null }))
    const again = await confirmOrder(
      schedule({ amount: 1n, startLedger: 1000, reference: 'Rent' })
    )
    expect(again).toMatchObject({
      amount: '3500000000',
      startLedger: 1000,
      reference: 'Rent',
    })
  })

  it("gives a schedule read without a hash the landed claim's hash, reference and plan, and drops the claim row", async () => {
    const chain = await recordChainOrder({
      ...schedule(),
      intentId: INTENT,
      createdTxHash: null,
    })
    await recordClaim(
      schedule({
        reference: 'Rent',
        plan: { frequency: 'weekly', firstDate: '2027-01-04' },
        createdBy: DEST,
      })
    )
    const confirmed = await confirmOrder(schedule({ reference: null }))
    expect(confirmed).toMatchObject({
      id: chain.id,
      createdTxHash: HASH_C,
      reference: 'Rent',
      createdBy: DEST,
      plan: { frequency: 'weekly', firstDate: '2027-01-04' },
    })
    expect((await countRows()).payments).toBe(1)
  })

  it('converges when a get_intent read records the schedule while it confirms', async () => {
    await recordClaim(schedule({ reference: 'Rent' }))
    const [confirmed] = await Promise.all([
      confirmOrder(schedule({ reference: null })),
      recordChainOrder({
        ...schedule(),
        intentId: INTENT,
        createdTxHash: null,
      }),
    ])
    expect(confirmed).toMatchObject({
      status: 'validated',
      createdTxHash: HASH_C,
      reference: 'Rent',
    })
    expect((await countRows()).payments).toBe(1)
  })

  it('keys nonces and intent ids per treasury', async () => {
    await confirmOrder(transfer({ createdTxHash: HASH_A }))
    await confirmOrder(
      transfer({ smartAccountId: OTHER_SA, createdTxHash: HASH_B })
    )
    await confirmOrder(schedule({ createdTxHash: HASH_C }))
    await confirmOrder(
      schedule({ smartAccountId: OTHER_SA, createdTxHash: 'd'.repeat(64) })
    )
    expect((await countRows()).payments).toBe(4)
  })
})

describe('recordChainOrder', () => {
  it('records a schedule read from get_intent once, confirmed, without a hash', async () => {
    const first = await recordChainOrder({
      ...schedule(),
      intentId: INTENT,
      createdTxHash: null,
      startLedger: null,
    })
    const second = await recordChainOrder({
      ...schedule(),
      intentId: INTENT,
      createdTxHash: null,
    })
    expect(second).toMatchObject({
      id: first.id,
      status: 'validated',
      createdTxHash: null,
      startLedger: 1000,
    })
  })

  it('leaves a pending claim of the same intent alone', async () => {
    const claim = await recordClaim(schedule())
    await recordChainOrder({
      ...schedule(),
      intentId: INTENT,
      createdTxHash: null,
    })
    expect((await getOrder(SA, claim.id))?.status).toBe('pending')
    expect((await countRows()).payments).toBe(2)
  })

  it('normalizes the intent id to lowercase hex without 0x', async () => {
    await recordChainOrder({
      ...schedule(),
      intentId: `0x${INTENT.toUpperCase()}`,
    })
    expect(await getOrderByIntent(SA, INTENT)).not.toBeNull()
  })
})

describe('getOrderByKey', () => {
  it('finds only the confirmed order, never a claim', async () => {
    await recordClaim(transfer())
    expect(await getOrderByKey(SA, { nonce: 42n })).toBeNull()
    const confirmed = await confirmOrder(transfer({ createdTxHash: HASH_B }))
    expect((await getOrderByKey(SA, { nonce: 42n }))?.id).toBe(confirmed.id)
  })
})

describe('order reads and updates', () => {
  it('reads an order only within its treasury', async () => {
    const order = await recordClaim(transfer())
    expect((await getOrder(SA, order.id))?.id).toBe(order.id)
    expect(await getOrder(OTHER_SA, order.id)).toBeNull()
    expect(await getOrder(SA, 'not-a-uuid')).toBeNull()
  })

  it('setOrderStatus never downgrades a validated order', async () => {
    const order = await confirmOrder(transfer())
    await setOrderStatus(order.id, 'failed')
    expect((await getOrder(SA, order.id))?.status).toBe('validated')
  })

  it('lists pending orders oldest first', async () => {
    await recordClaim(transfer({ nonce: 1n, createdTxHash: HASH_A }))
    await confirmOrder(transfer({ nonce: 2n, createdTxHash: HASH_B }))
    await recordClaim(transfer({ nonce: 3n, createdTxHash: HASH_C }))
    const pending = await listPendingOrders({ limit: 10 })
    expect(pending.map((order) => order.nonce)).toEqual(['1', '3'])
  })

  it('lists the live schedules: validated, not cancelled', async () => {
    const live = await confirmOrder(schedule())
    const cancelled = await confirmOrder(
      schedule({ intentId: 'cd'.repeat(32), createdTxHash: HASH_B })
    )
    await markOrderCancelled(cancelled.id, {
      at: new Date('2026-12-21T00:00:00Z'),
      txHash: HASH_B,
    })
    await recordClaim(
      schedule({ intentId: 'ef'.repeat(32), createdTxHash: 'e'.repeat(64) })
    )
    await confirmOrder(transfer())
    const listed = await listLiveScheduleOrders(SA, 50)
    expect(listed.map((order) => order.id)).toEqual([live.id])
  })

  it('markOrderCancelled keeps the first cancellation it learns', async () => {
    const order = await confirmOrder(schedule())
    await markOrderCancelled(order.id, {
      at: new Date('2026-12-21T10:00:00Z'),
      txHash: null,
    })
    await markOrderCancelled(order.id, {
      at: new Date('2026-12-21T09:00:00Z'),
      txHash: HASH_B,
    })
    expect(await getOrder(SA, order.id)).toMatchObject({
      cancelledAt: '2026-12-21T10:00:00.000Z',
      cancelTxHash: HASH_B,
    })
  })
})

describe('upsertActivity', () => {
  const AT = new Date('2026-12-21T12:00:00Z')
  const LATER = new Date('2026-12-21T12:00:05Z')

  it('keeps one pay-now row per order', async () => {
    const order = await recordClaim(transfer())
    const base = {
      smartAccountId: SA,
      kind: 'payment' as const,
      paymentId: order.id,
      occurredAt: AT,
    }
    await upsertActivity({ ...base, status: 'pending', txHash: HASH_A })
    const settled = await upsertActivity({
      ...base,
      status: 'validated',
      txHash: HASH_A,
      ledger: 500,
      occurredAt: LATER,
    })
    expect(settled).toMatchObject({ status: 'validated', ledger: 500 })
    expect(settled.occurredAt).toBe(LATER.toISOString())
    expect((await countRows()).activity).toBe(1)
  })

  it('keeps one row per scheduled child, which a success flips from failed', async () => {
    const order = await confirmOrder(schedule())
    const child = {
      smartAccountId: SA,
      kind: 'payment' as const,
      paymentId: order.id,
      childSequence: 2,
    }
    await upsertActivity({
      ...child,
      status: 'failed',
      detail: 'Balance too low.',
      occurredAt: AT,
    })
    const paid = await upsertActivity({
      ...child,
      status: 'validated',
      txHash: HASH_B,
      ledger: 900,
      occurredAt: LATER,
    })
    expect(paid).toMatchObject({ status: 'validated', detail: null })
    await upsertActivity({
      ...child,
      childSequence: 3,
      status: 'failed',
      occurredAt: AT,
    })
    expect((await countRows()).activity).toBe(2)
  })

  it('never downgrades a validated row, and a stale writer only fills gaps', async () => {
    const order = await confirmOrder(schedule())
    const child = {
      smartAccountId: SA,
      kind: 'payment' as const,
      paymentId: order.id,
      childSequence: 1,
    }
    // The relayer's "already consumed" branch: validated, no hash.
    await upsertActivity({ ...child, status: 'validated', occurredAt: AT })
    // A stale run's failure must not undo it.
    await upsertActivity({
      ...child,
      status: 'failed',
      detail: 'Refused.',
      occurredAt: LATER,
    })
    // The indexer brings the hash and the close time from `auto_ok`.
    const filled = await upsertActivity({
      ...child,
      status: 'validated',
      txHash: HASH_B,
      ledger: 777,
      occurredAt: LATER,
      eventId: '0000000001-0000000001',
    })
    expect(filled).toMatchObject({
      status: 'validated',
      detail: null,
      txHash: HASH_B,
      ledger: 777,
      eventId: '0000000001-0000000001',
    })
    expect(filled.occurredAt).toBe(LATER.toISOString())
  })

  it('does not bring a settled row back to pending on a stale re-post', async () => {
    const order = await recordClaim(transfer())
    const base = {
      smartAccountId: SA,
      kind: 'payment' as const,
      paymentId: order.id,
      occurredAt: AT,
    }
    await upsertActivity({ ...base, status: 'failed', detail: 'Not included.' })
    const reposted = await upsertActivity({ ...base, status: 'pending' })
    expect(reposted).toMatchObject({
      status: 'failed',
      detail: 'Not included.',
    })
  })

  it('keeps a failed row failed against a pending row with another hash', async () => {
    const order = await recordClaim(transfer())
    const base = {
      smartAccountId: SA,
      kind: 'payment' as const,
      paymentId: order.id,
    }
    await upsertActivity({
      ...base,
      status: 'failed',
      txHash: HASH_A,
      ledger: 50,
      detail: 'Refused on chain.',
      occurredAt: AT,
    })
    const claimed = await upsertActivity({
      ...base,
      status: 'pending',
      txHash: HASH_B,
      occurredAt: LATER,
    })
    expect(claimed).toMatchObject({
      status: 'failed',
      txHash: HASH_A,
      ledger: 50,
      detail: 'Refused on chain.',
    })
  })

  it('fills the detail of a pending row', async () => {
    const order = await recordClaim(transfer())
    const base = {
      smartAccountId: SA,
      kind: 'payment' as const,
      paymentId: order.id,
      status: 'pending' as const,
      occurredAt: AT,
    }
    await upsertActivity(base)
    const noted = await upsertActivity({ ...base, detail: 'Outcome unknown.' })
    expect(noted).toMatchObject({
      status: 'pending',
      detail: 'Outcome unknown.',
    })
  })

  it('keeps one cancellation per order', async () => {
    const order = await confirmOrder(schedule())
    const cancellation = {
      smartAccountId: SA,
      kind: 'cancellation' as const,
      paymentId: order.id,
      status: 'cancelled' as const,
    }
    // The relayer saw it first, without a hash; the indexer fills it.
    await upsertActivity({ ...cancellation, occurredAt: LATER })
    const filled = await upsertActivity({
      ...cancellation,
      txHash: HASH_B,
      ledger: 321,
      occurredAt: AT,
    })
    expect(filled).toMatchObject({ txHash: HASH_B, ledger: 321 })
    expect(filled.occurredAt).toBe(AT.toISOString())
    expect((await countRows()).activity).toBe(1)
  })

  it('keeps one deposit row per transaction and asset', async () => {
    const deposit = {
      smartAccountId: SA,
      kind: 'deposit' as const,
      status: 'validated' as const,
      txHash: HASH_A,
      occurredAt: AT,
    }
    await upsertActivity({ ...deposit, asset: ASSET, amount: 1n })
    await upsertActivity({ ...deposit, asset: OTHER_SA, amount: 2n })
    await upsertActivity({ ...deposit, asset: ASSET, amount: 1n })
    expect((await countRows()).activity).toBe(2)
  })

  it.each([
    ['the dApp first', [false, true]],
    ['the indexer first', [true, false]],
  ])('keeps one deposit per transaction, %s', async (_label, order) => {
    for (const fromIndexer of order) {
      await upsertActivity({
        smartAccountId: SA,
        kind: 'deposit',
        status: 'validated',
        asset: ASSET,
        amount: 10_000_000n,
        counterparty: DEST,
        txHash: HASH_A,
        ledger: 400,
        occurredAt: AT,
        eventId: fromIndexer ? '0001-0001' : null,
      })
    }
    const rows = await harness.db.select().from(treasuryActivity)
    expect(rows).toHaveLength(1)
    expect(rows[0].eventId).toBe('0001-0001')
  })

  it('keeps one change row per event: two of one kind in one call stay two, and re-indexing adds none', async () => {
    const change = {
      smartAccountId: SA,
      kind: 'change' as const,
      status: 'validated' as const,
      action: 'guardian_added',
      txHash: HASH_A,
      occurredAt: AT,
    }
    const rows = [
      { ...change, counterparty: DEST, eventId: `${HASH_A}:0:0` },
      { ...change, counterparty: OTHER_SA, eventId: `${HASH_A}:0:1` },
    ]
    for (let pass = 0; pass < 2; pass += 1) {
      for (const row of rows) await upsertActivity(row)
    }
    const stored = await harness.db.select().from(treasuryActivity)
    expect(stored.map((row) => row.counterparty).sort()).toEqual(
      [DEST, OTHER_SA].sort()
    )
  })

  it('refuses a change row without its event id, writing nothing', async () => {
    await expect(
      upsertActivity({
        smartAccountId: SA,
        kind: 'change',
        status: 'validated',
        action: 'paused',
        txHash: HASH_A,
        occurredAt: AT,
      })
    ).rejects.toThrow('A change row needs its event id.')
    expect((await countRows()).activity).toBe(0)
  })

  it('refuses a status the database does not know, writing nothing', async () => {
    await expect(
      upsertActivity({
        smartAccountId: SA,
        kind: 'deposit',
        // @ts-expect-error -- the CHECK constraint is what is under test.
        status: 'paid',
        txHash: HASH_A,
        occurredAt: AT,
      })
    ).rejects.toThrow()
    expect((await countRows()).activity).toBe(0)
  })
})

describe('listActivity', () => {
  it('lists newest first with the order it belongs to, filtered by kind', async () => {
    const order = await confirmOrder(transfer({ reference: 'Invoice 9' }))
    await upsertActivity({
      smartAccountId: SA,
      kind: 'payment',
      paymentId: order.id,
      status: 'validated',
      occurredAt: new Date('2026-12-20T00:00:00Z'),
    })
    await upsertActivity({
      smartAccountId: SA,
      kind: 'deposit',
      status: 'validated',
      asset: ASSET,
      txHash: HASH_B,
      occurredAt: new Date('2026-12-21T00:00:00Z'),
    })
    await upsertActivity({
      smartAccountId: OTHER_SA,
      kind: 'deposit',
      status: 'validated',
      asset: ASSET,
      txHash: HASH_B,
      occurredAt: new Date('2026-12-22T00:00:00Z'),
    })

    const all = await listActivity(SA, { limit: 10 })
    expect(all.map((row) => row.kind)).toEqual(['deposit', 'payment'])
    expect(all[1].payment).toMatchObject({
      kind: 'transfer',
      reference: 'Invoice 9',
      recipientCount: 1,
    })
    expect(all[0].payment).toBeNull()

    const paymentsOnly = await listActivity(SA, {
      limit: 10,
      kinds: ['payment', 'cancellation'],
    })
    expect(paymentsOnly.map((row) => row.kind)).toEqual(['payment'])
  })

  it("gives a cancelled schedule's planned date: its plan's first date, and its first child's ledger", async () => {
    const order = await confirmOrder(
      schedule({
        kind: 'deferred',
        maxExecutions: 1,
        plan: { frequency: 'once', firstDate: '2027-03-01' },
      })
    )
    await upsertActivity({
      smartAccountId: SA,
      kind: 'cancellation',
      paymentId: order.id,
      status: 'cancelled',
      occurredAt: new Date('2026-12-20T00:00:00Z'),
    })
    const [row] = await listActivity(SA, { limit: 10 })
    expect(row.payment).toMatchObject({
      planFrequency: 'once',
      planFirstDate: '2027-03-01',
      startLedger: 1000,
    })
  })

  it('pages with a cursor of the last row seen', async () => {
    for (let day = 1; day <= 3; day += 1) {
      await upsertActivity({
        smartAccountId: SA,
        kind: 'deposit',
        status: 'validated',
        asset: ASSET,
        txHash: String(day).repeat(64),
        occurredAt: new Date(`2026-12-0${day}T00:00:00Z`),
      })
    }
    const first = await listActivity(SA, { limit: 2 })
    const last = first[first.length - 1]
    const next = await listActivity(SA, {
      limit: 2,
      before: { occurredAt: last.occurredAt, id: last.id },
    })
    expect(first.map((row) => row.occurredAt.slice(0, 10))).toEqual([
      '2026-12-03',
      '2026-12-02',
    ])
    expect(next.map((row) => row.occurredAt.slice(0, 10))).toEqual([
      '2026-12-01',
    ])
  })
})

describe('activity cursors', () => {
  const at = (ledger: number, pagingCursor: string | null = null) => ({
    ledger,
    pagingCursor,
  })
  const EVENT_A = '0000002147483648000-0000000001'
  const EVENT_B = '0000002147483648000-0000000002'

  it('starts unknown, one per stream', async () => {
    expect(await getActivityCursors(SA)).toEqual({
      contract: null,
      transfer: null,
    })
    await saveActivityCursor(SA, 'transfer', at(500))
    expect(await getActivityCursors(SA)).toEqual({
      contract: null,
      transfer: at(500),
    })
  })

  it('moves forward through a ledger, never back', async () => {
    await saveActivityCursor(SA, 'contract', at(500, EVENT_B))
    await saveActivityCursor(SA, 'contract', at(500, EVENT_A))
    await saveActivityCursor(SA, 'contract', at(500))
    await saveActivityCursor(SA, 'contract', at(499))
    expect((await getActivityCursors(SA)).contract).toEqual(at(500, EVENT_B))
    await saveActivityCursor(SA, 'contract', at(501))
    expect((await getActivityCursors(SA)).contract).toEqual(at(501))
  })

  it('refuses a paging cursor that is not an RPC event id', async () => {
    await expect(
      saveActivityCursor(SA, 'contract', at(500, 'not-a-cursor'))
    ).rejects.toThrow()
    expect((await getActivityCursors(SA)).contract).toBeNull()
  })
})
