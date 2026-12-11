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

import type { Database } from '@/lib/db'
import { relayerAlerts } from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import type { RelayerAlert } from '@/lib/relayer/alerts'
import { sendRelayerAlert } from '@/lib/relayer/alerts'

/** Real Postgres (PGlite): the throttle is a claim on a row, and whether two
 * runs can both win it is Postgres's answer to give, not a double's. */
const harness = vi.hoisted(() => ({ db: null as unknown as Database }))

vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  getDb: () => harness.db,
}))

const WEBHOOK = 'https://hooks.example.com/relayer'
const lowBalance: RelayerAlert = {
  kind: 'executor_low_balance',
  balanceXlm: 12.5,
  executor: 'GCCPEHVE',
}
const runFailures: RelayerAlert = {
  kind: 'relayer_run_failures',
  errors: [{ smartAccountId: 'C1', intentId: 'a'.repeat(64), message: 'x' }],
}

const fetchMock = vi.fn()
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
  await harness.db.delete(relayerAlerts)
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('sendRelayerAlert', () => {
  it('only logs when no webhook is configured', async () => {
    expect(await sendRelayerAlert(lowBalance, null)).toBe('logged')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('executor_low_balance')
    )
  })

  it('posts the alert to the webhook as JSON', async () => {
    expect(await sendRelayerAlert(lowBalance, WEBHOOK)).toBe('sent')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(WEBHOOK)
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    })
    expect(JSON.parse(init.body)).toEqual(lowBalance)
  })

  it('posts each kind at most once an hour', async () => {
    await sendRelayerAlert(lowBalance, WEBHOOK)
    expect(await sendRelayerAlert(lowBalance, WEBHOOK)).toBe('throttled')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await harness.db
      .update(relayerAlerts)
      .set({ lastSentAt: new Date(Date.now() - 61 * 60_000) })
    expect(await sendRelayerAlert(lowBalance, WEBHOOK)).toBe('sent')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throttles each kind on its own', async () => {
    expect(await sendRelayerAlert(lowBalance, WEBHOOK)).toBe('sent')
    expect(await sendRelayerAlert(runFailures, WEBHOOK)).toBe('sent')
  })

  it('lets only one of two simultaneous runs send', async () => {
    const outcomes = await Promise.all([
      sendRelayerAlert(lowBalance, WEBHOOK),
      sendRelayerAlert(lowBalance, WEBHOOK),
    ])

    expect(outcomes.sort()).toEqual(['sent', 'throttled'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports a webhook that refuses or cannot be reached, without throwing', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }))
    expect(await sendRelayerAlert(lowBalance, WEBHOOK)).toBe('failed')

    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    expect(await sendRelayerAlert(runFailures, WEBHOOK)).toBe('failed')
  })
})
