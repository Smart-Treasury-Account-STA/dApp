import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '@/app/api/relayer/index/route'
import { runActivityIndex } from '@/lib/payments/indexer'
import { RelayerConfigError } from '@/lib/relayer/limits'
import { requireRelayerTrigger } from '@/lib/relayer/qstash'

vi.mock('@/lib/payments/indexer', () => ({ runActivityIndex: vi.fn() }))
vi.mock('@/lib/relayer/qstash', () => ({ requireRelayerTrigger: vi.fn() }))

const runMock = vi.mocked(runActivityIndex)
const triggerMock = vi.mocked(requireRelayerTrigger)

function request(body = '') {
  return new Request('http://localhost/app/api/relayer/index', {
    method: 'POST',
    body,
  })
}

const RESULT = {
  window: { oldest: 1, latest: 2 },
  treasuries: [],
  lagging: [],
  ttl: { extended: [], skipped: null, errors: [] },
}

beforeEach(() => {
  vi.resetAllMocks()
  triggerMock.mockResolvedValue('qstash')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('POST /api/relayer/index', () => {
  it('checks the trigger against the indexer URL, on the raw body', async () => {
    runMock.mockResolvedValue(RESULT)
    const response = await POST(request('{"x":1}'))
    expect(triggerMock).toHaveBeenCalledWith(
      expect.any(Request),
      '{"x":1}',
      'QSTASH_RELAYER_INDEX_URL'
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ trigger: 'qstash', ...RESULT })
  })

  it('answers 401 for a bad trigger, running nothing', async () => {
    triggerMock.mockRejectedValue(new Error('Unauthorized relayer request.'))
    const response = await POST(request())
    expect(response.status).toBe(401)
    expect(runMock).not.toHaveBeenCalled()
  })

  it('answers a configuration error with a generic 503, not its text', async () => {
    runMock.mockRejectedValue(
      new RelayerConfigError(
        'RELAYER_ALERT_WEBHOOK_URL must be an http(s) URL.'
      )
    )
    const response = await POST(request())
    expect(response.status).toBe(503)
    expect(((await response.json()) as { error: string }).error).not.toMatch(
      /WEBHOOK/
    )
  })

  it('answers 500 when the pass itself cannot run', async () => {
    runMock.mockRejectedValue(new Error('database unreachable'))
    expect((await POST(request())).status).toBe(500)
  })

  it('keeps the failure out of the 500 body, logging it on the server', async () => {
    const failure = new Error(
      'fetch failed: https://rpc.example.test/key-123 timed out'
    )
    runMock.mockRejectedValue(failure)

    const response = await POST(request())

    expect(await response.json()).toEqual({
      error: 'Indexer pass failed; see server logs.',
    })
    expect(console.error).toHaveBeenCalledWith('Indexer pass failed.', failure)
  })

  it('reads a pass failure that says Unauthorized as a failed pass, not a bad trigger', async () => {
    runMock.mockRejectedValue(
      new Error('401 Unauthorized: https://rpc.example.test/key-123')
    )

    const response = await POST(request())

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'Indexer pass failed; see server logs.',
    })
  })

  it('reads a pass failure that names QSTASH_ as a failed pass, not configuration', async () => {
    runMock.mockRejectedValue(
      new Error('QSTASH_TOKEN rejected by https://qstash.example.test')
    )

    const response = await POST(request())

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'Indexer pass failed; see server logs.',
    })
  })
})
