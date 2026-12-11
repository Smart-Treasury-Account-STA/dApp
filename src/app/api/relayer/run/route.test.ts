import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '@/app/api/relayer/run/route'
import { runDueRelayerJobs } from '@/lib/relayer/executor'
import { RelayerConfigError } from '@/lib/relayer/limits'
import { requireRelayerTrigger } from '@/lib/relayer/qstash'

vi.mock('@/lib/relayer/executor', () => ({ runDueRelayerJobs: vi.fn() }))
vi.mock('@/lib/relayer/qstash', () => ({ requireRelayerTrigger: vi.fn() }))

const runMock = vi.mocked(runDueRelayerJobs)

function request() {
  return new Request('http://localhost/app/api/relayer/run', {
    method: 'POST',
    body: '',
  })
}

beforeEach(() => {
  vi.mocked(requireRelayerTrigger).mockResolvedValue('operator')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('POST /api/relayer/run', () => {
  it('answers 200 with the failures in the body when jobs failed', async () => {
    const result = {
      checked: 1,
      executed: 0,
      failed: 1,
      skipped: 0,
      expired: 0,
      stalled: 0,
      updated: [],
      errors: [{ smartAccountId: 'C1', intentId: 'a', message: 'boom' }],
      warnings: [],
    }
    runMock.mockResolvedValue(result)

    const response = await POST(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ trigger: 'operator', ...result })
  })

  it('answers a configuration error with a generic 503, not its text', async () => {
    runMock.mockRejectedValue(
      new RelayerConfigError(
        'RELAYER_ALERT_WEBHOOK_URL must be an http(s) URL.'
      )
    )

    const response = await POST(request())

    expect(response.status).toBe(503)
    const body = (await response.json()) as { error: string }
    expect(body.error).not.toMatch(/WEBHOOK/)
  })
})
