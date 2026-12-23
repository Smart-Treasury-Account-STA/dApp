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
import { readIntent } from '@/lib/payments/chain'
import {
  childPastGrace,
  plannedReleaseAt,
  recordRelayerOutcome,
} from '@/lib/payments/relayerRecords'
import { confirmOrder, getOrderByIntent } from '@/lib/payments/store'
import type { RelayerJobRecord } from '@/lib/relayer/types'

const harness = vi.hoisted(() => ({ db: null as unknown as Database }))

vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  getDb: () => harness.db,
}))
vi.mock('@/lib/payments/chain', () => ({ readIntent: vi.fn() }))
const readIntentMock = vi.mocked(readIntent)

const SA = 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ'
const UNREGISTERED = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const OWNER = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const DEST = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'
const INTENT = 'ab'.repeat(32)
const HASH = 'c'.repeat(64)

function job(overrides: Partial<RelayerJobRecord> = {}): RelayerJobRecord {
  return {
    smartAccountId: SA,
    intentId: INTENT,
    childSequence: 2,
    startLedger: 1_000,
    endLedger: 900_000,
    maxExecutions: 4,
    executionCount: 1,
    status: 'ready',
    note: '',
    intervalLedgers: 109_309,
    nextDueLedger: 110_309,
    consecutiveFailures: 0,
    createdAt: '2026-12-21T00:00:00.000Z',
    updatedAt: '2026-12-21T00:00:00.000Z',
    ...overrides,
  }
}

async function scheduleOrder(
  plan: { frequency: 'weekly'; firstDate: string } | null = null
) {
  return confirmOrder({
    smartAccountId: SA,
    kind: 'recurring',
    asset: USDC,
    recipients: [{ address: DEST, amount: '3500000000' }],
    amount: 3_500_000_000n,
    intentId: INTENT,
    startLedger: 1_000,
    endLedger: 900_000,
    intervalLedgers: 109_309,
    maxExecutions: 4,
    plan,
    createdTxHash: 'f'.repeat(64),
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
  vi.clearAllMocks()
  await harness.db.delete(treasuryActivity)
  await harness.db.delete(payments)
  await harness.db.delete(activityCursors)
  await harness.db.delete(treasuries)
  await harness.db.insert(treasuries).values({
    smartAccountId: SA,
    policyEngineId: SA,
    intentRegistryId: SA,
    recoveryManagerId: SA,
    transferAdapterId: SA,
    splitAdapterId: SA,
    ownerAddress: OWNER,
    executorAddress: OWNER,
    deployTxHash: HASH,
  })
})

const activity = () => harness.db.select().from(treasuryActivity)

describe('recordRelayerOutcome', () => {
  it("records a paid child under the job's child sequence, before the job advanced", async () => {
    await scheduleOrder()
    await recordRelayerOutcome({
      type: 'child_paid',
      job: job({ childSequence: 2 }),
      txHash: HASH,
      ledger: 500,
      closedAt: new Date('2026-12-21T10:00:00Z'),
    })
    const [row] = await activity()
    expect(row).toMatchObject({
      kind: 'payment',
      childSequence: 2,
      status: 'validated',
      txHash: HASH,
      ledger: 500,
      amount: '3500000000',
      counterparty: DEST,
    })
  })

  it('flips a failed child to validated when a later attempt pays it', async () => {
    await scheduleOrder()
    await recordRelayerOutcome({
      type: 'child_failed',
      job: job(),
      txHash: null,
      detail: 'Balance too low.',
    })
    await recordRelayerOutcome({ type: 'child_paid', job: job(), txHash: HASH })
    const rows = await activity()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: 'validated', detail: null })
  })

  it('records the unpaid children once the window closes', async () => {
    await scheduleOrder()
    await recordRelayerOutcome({
      type: 'window_closed',
      job: job({ executionCount: 2 }),
    })
    const [row] = await activity()
    expect(row).toMatchObject({
      childSequence: null,
      status: 'missed',
      detail: '2 of 4 not paid',
    })
  })

  it('records a child past its grace window as missed, counting every child left unpaid so far', async () => {
    await scheduleOrder()
    // Child 3 skipped after one child was paid: children 2 and 3 unpaid.
    await recordRelayerOutcome({
      type: 'child_missed',
      job: job({ childSequence: 3, executionCount: 1 }),
    })
    const [row] = await activity()
    expect(row).toMatchObject({
      childSequence: null,
      status: 'missed',
      detail: '2 of 4 not paid',
    })
    // The window closing later counts the same unpaid children.
    await recordRelayerOutcome({
      type: 'window_closed',
      job: job({ childSequence: 5, executionCount: 1 }),
    })
    const rows = await activity()
    expect(rows).toHaveLength(1)
    expect(rows[0].detail).toBe('3 of 4 not paid')
  })

  it('never counts more unpaid children than the schedule has', async () => {
    await scheduleOrder()
    await recordRelayerOutcome({
      type: 'child_missed',
      job: job({ childSequence: 6, executionCount: 3 }),
    })
    const [row] = await activity()
    expect(row.detail).toBe('1 of 4 not paid')
  })

  it('records nothing missed when every child was paid', async () => {
    await scheduleOrder()
    await recordRelayerOutcome({
      type: 'window_closed',
      job: job({ executionCount: 4 }),
    })
    expect(await activity()).toHaveLength(0)
  })

  it('records a cancellation the relayer found on chain', async () => {
    const order = await scheduleOrder()
    await recordRelayerOutcome({ type: 'cancelled', job: job() })
    expect((await getOrderByIntent(SA, INTENT))?.cancelledAt).not.toBeNull()
    const [row] = await activity()
    expect(row).toMatchObject({
      kind: 'cancellation',
      paymentId: order.id,
      status: 'cancelled',
    })
  })

  it('records the order of a job queued before this slice from get_intent first', async () => {
    readIntentMock.mockResolvedValue({
      found: true,
      intent: {
        asset: USDC,
        destination: DEST,
        amount: 10n,
        start_ledger: 1_000,
        end_ledger: 900_000,
        interval_ledgers: 109_309,
        max_executions: 4,
        execution_count: 1,
        cancelled: false,
      },
    })
    await recordRelayerOutcome({ type: 'child_paid', job: job(), txHash: HASH })
    expect(readIntentMock).toHaveBeenCalledWith(
      expect.objectContaining({ smartAccount: SA }),
      OWNER,
      INTENT
    )
    expect(await getOrderByIntent(SA, INTENT)).toMatchObject({
      kind: 'recurring',
      status: 'validated',
      amount: '10',
    })
    expect(await activity()).toHaveLength(1)
  })

  it('writes nothing for a treasury outside the registry', async () => {
    await recordRelayerOutcome({
      type: 'child_paid',
      job: job({ smartAccountId: UNREGISTERED }),
      txHash: HASH,
    })
    expect(readIntentMock).not.toHaveBeenCalled()
    expect(await activity()).toHaveLength(0)
  })

  it('never throws, whatever fails', async () => {
    readIntentMock.mockRejectedValue(new Error('rpc down'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      recordRelayerOutcome({ type: 'child_paid', job: job(), txHash: HASH })
    ).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})

describe('plannedReleaseAt', () => {
  // Child 2 of a weekly plan from 2027-01-04 is planned for 2027-01-11
  // 00:00 New York, 05:00 UTC.
  const plan = { frequency: 'weekly' as const, firstDate: '2027-01-04' }
  const CHILD_2 = Date.parse('2027-01-11T05:00:00Z')

  it('holds a child until its planned instant', async () => {
    await scheduleOrder(plan)
    const held = await plannedReleaseAt(job(), 1_000, CHILD_2 - 60_000)
    expect(held?.getTime()).toBe(CHILD_2)
  })

  it('releases a child whose instant has come', async () => {
    await scheduleOrder(plan)
    expect(await plannedReleaseAt(job(), 1_000, CHILD_2)).toBeNull()
  })

  it('never holds past the window at the fastest close time', async () => {
    await scheduleOrder(plan)
    // 60 s ahead is 24 ledgers at 2.5 s.
    const now = CHILD_2 - 60_000
    expect(
      await plannedReleaseAt(job({ endLedger: 1_024 }), 1_000, now)
    ).toBeNull()
    expect(
      (await plannedReleaseAt(job({ endLedger: 1_025 }), 1_000, now))?.getTime()
    ).toBe(CHILD_2)
  })

  it('does not hold an order without a plan', async () => {
    await scheduleOrder(null)
    expect(await plannedReleaseAt(job(), 1_000, 0)).toBeNull()
  })
})

describe('childPastGrace', () => {
  const plan = { frequency: 'weekly' as const, firstDate: '2027-01-04' }
  // Child 2: 2027-01-11 00:00 New York, 05:00 UTC.
  const CHILD_2 = Date.parse('2027-01-11T05:00:00Z')
  const SEVEN_DAYS = 7 * 86_400_000

  it('still pays a child exactly 7 days after its planned instant', async () => {
    await scheduleOrder(plan)
    expect(await childPastGrace(job(), CHILD_2 + SEVEN_DAYS)).toBe(false)
  })

  it('does not pay a child 7 days and 1 s after its planned instant', async () => {
    await scheduleOrder(plan)
    expect(await childPastGrace(job(), CHILD_2 + SEVEN_DAYS + 1_000)).toBe(true)
  })

  it('keeps paying a schedule without a plan as the chain allows', async () => {
    await scheduleOrder(null)
    expect(await childPastGrace(job(), CHILD_2 + 365 * 86_400_000)).toBe(false)
  })
})

describe('when the order cannot be read', () => {
  it('throws, so the relayer neither pays nor skips the child on a guess', async () => {
    const current = harness.db
    harness.db = {
      select: () => {
        throw new Error('connection reset')
      },
    } as unknown as Database
    try {
      await expect(plannedReleaseAt(job(), 1_000)).rejects.toThrow(
        'connection reset'
      )
      await expect(childPastGrace(job())).rejects.toThrow('connection reset')
    } finally {
      harness.db = current
    }
  })
})

describe('on a database without migration 0003', () => {
  let legacy: Awaited<ReturnType<typeof createTestDatabase>>
  let current: Database

  beforeAll(async () => {
    legacy = await createTestDatabase({ through: '0002_special_mentor' })
  })

  afterAll(async () => {
    await legacy.client.close()
  })

  it('neither records nor holds, and never throws', async () => {
    current = harness.db
    harness.db = legacy.db
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(
        recordRelayerOutcome({ type: 'child_paid', job: job(), txHash: HASH })
      ).resolves.toBeUndefined()
      await expect(plannedReleaseAt(job(), 1_000)).resolves.toBeNull()
      await expect(childPastGrace(job())).resolves.toBe(false)
      expect(warn).toHaveBeenCalledTimes(3)
    } finally {
      warn.mockRestore()
      harness.db = current
    }
  })
})
