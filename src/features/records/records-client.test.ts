import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  fetchActivity,
  fetchUpcoming,
  postCancellation,
  postChanges,
  postDeposit,
  postIntentCancellation,
  postLandedOrder,
  postSignedOrder,
} from '@/features/records/records-client'
import { isUpcomingNotReady } from '@/features/records/upcoming-retry'

vi.mock('@/lib/basePath', () => ({ apiUrl: (path: string) => path }))

const TREASURY = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const HASH = 'a'.repeat(64)
const PAYMENT = '0b1c7a52-7f43-4e0b-9a43-1f1a6f5b2c11'

function json(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function sentBody(call = 0) {
  const [, init] = fetchMock.mock.calls[call]
  return JSON.parse(init.body as string)
}

describe('postSignedOrder', () => {
  it('posts the envelope, the reference and the plan, with the session cookie', async () => {
    fetchMock.mockResolvedValueOnce(json({ order: {}, queue: null }))
    const plan = {
      frequency: 'once',
      firstDate: '2027-01-15',
      endDate: null,
    } as const

    await postSignedOrder(TREASURY, {
      signedEnvelopeXdr: 'AAAA',
      reference: 'Invoice 12',
      plan,
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`/api/treasuries/${TREASURY}/payments`)
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('same-origin')
    expect(sentBody()).toEqual({
      signedEnvelopeXdr: 'AAAA',
      reference: 'Invoice 12',
      plan,
    })
  })

  it('leaves out a reference and a plan that are not set', async () => {
    fetchMock.mockResolvedValueOnce(json({ order: {}, queue: null }))
    await postSignedOrder(TREASURY, {
      signedEnvelopeXdr: 'AAAA',
      reference: null,
      plan: null,
    })
    expect(sentBody()).toEqual({ signedEnvelopeXdr: 'AAAA' })
  })

  it("answers a refusal with the server's words and status, never a throw", async () => {
    fetchMock.mockResolvedValueOnce(
      json({ error: 'Sign in with your wallet first.' }, 401)
    )
    await expect(
      postSignedOrder(TREASURY, { signedEnvelopeXdr: 'AAAA' })
    ).resolves.toEqual({
      ok: false,
      status: 401,
      error: 'Sign in with your wallet first.',
    })
  })

  it('answers a transport failure as a refusal too', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(
      postSignedOrder(TREASURY, { signedEnvelopeXdr: 'AAAA' })
    ).resolves.toEqual({
      ok: false,
      status: 0,
      error: 'Could not reach the server.',
    })
  })
})

describe('postLandedOrder', () => {
  it('returns the queue outcome the server reports', async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        order: { id: PAYMENT },
        queue: { queued: false, message: 'Too many' },
      })
    )
    const result = await postLandedOrder(TREASURY, { txHash: HASH })
    expect(sentBody()).toEqual({ txHash: HASH })
    expect(result).toEqual({
      ok: true,
      data: {
        order: { id: PAYMENT },
        queue: { queued: false, message: 'Too many' },
      },
    })
  })
})

describe('the other record posts', () => {
  it('posts a cancellation to its payment', async () => {
    fetchMock.mockResolvedValueOnce(json({ order: {} }))
    await postCancellation(TREASURY, PAYMENT, HASH)
    expect(fetchMock.mock.calls[0][0]).toBe(
      `/api/treasuries/${TREASURY}/payments/${PAYMENT}/cancel`
    )
    expect(sentBody()).toEqual({ txHash: HASH })
  })

  it('posts a cancellation to its intent', async () => {
    const intentId = 'ab'.repeat(32)
    fetchMock.mockResolvedValueOnce(json({ order: {} }))
    await postIntentCancellation(TREASURY, intentId, HASH)
    expect(fetchMock.mock.calls[0][0]).toBe(
      `/api/treasuries/${TREASURY}/intents/${intentId}/cancel`
    )
    expect(sentBody()).toEqual({ txHash: HASH })
  })

  it('posts a deposit and a change by their hash', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ recorded: 1 }))
      .mockResolvedValueOnce(json({ recorded: 2 }))
    await expect(postDeposit(TREASURY, HASH)).resolves.toEqual({
      ok: true,
      data: { recorded: 1 },
    })
    await expect(postChanges(TREASURY, HASH)).resolves.toEqual({
      ok: true,
      data: { recorded: 2 },
    })
    expect(fetchMock.mock.calls[0][0]).toBe(
      `/api/treasuries/${TREASURY}/deposits`
    )
    expect(fetchMock.mock.calls[1][0]).toBe(
      `/api/treasuries/${TREASURY}/changes`
    )
  })
})

describe('reads', () => {
  it('reads Upcoming with the session cookie, and throws on a refusal', async () => {
    fetchMock.mockResolvedValueOnce(json({ schedules: [] }))
    await expect(fetchUpcoming(TREASURY)).resolves.toEqual({ schedules: [] })
    expect(fetchMock.mock.calls[0][1].credentials).toBe('same-origin')

    fetchMock.mockResolvedValueOnce(
      json({ error: 'Could not load the upcoming payments. Try again.' }, 502)
    )
    await expect(fetchUpcoming(TREASURY)).rejects.toThrow(
      'Could not load the upcoming payments. Try again.'
    )
  })

  it('reads a loading answer (503) as not ready, with its Retry-After', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: 'The upcoming payments are loading. Try again shortly.',
        }),
        { status: 503, headers: { 'Retry-After': '7' } }
      )
    )
    const failure = await fetchUpcoming(TREASURY).catch((error) => error)
    expect(isUpcomingNotReady(failure)).toBe(true)
    expect(failure.retryAfterMs).toBe(7_000)
  })

  it('pages Activity by its filter and the last row read', async () => {
    fetchMock.mockResolvedValueOnce(json({ items: [], nextBefore: null }))
    await fetchActivity(TREASURY, {
      filter: 'deposits',
      before: { occurredAt: '2026-12-20T10:00:00.000Z', id: PAYMENT },
    })
    expect(fetchMock.mock.calls[0][0]).toBe(
      `/api/treasuries/${TREASURY}/activity?filter=deposits&limit=50&beforeAt=2026-12-20T10%3A00%3A00.000Z&beforeId=${PAYMENT}`
    )
  })
})
