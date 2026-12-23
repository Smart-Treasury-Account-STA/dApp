import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '@/app/api/relayer/jobs/route'
import { requireTreasuryAccess } from '@/lib/relayer/auth'
import { enqueueRelayerJob } from '@/lib/relayer/executor'
import { RelayerConfigError } from '@/lib/relayer/limits'
import { queueRefusal } from '@/lib/relayer/queueRefusal'

vi.mock('@/lib/relayer/executor', () => ({ enqueueRelayerJob: vi.fn() }))
vi.mock('@/lib/relayer/auth', () => ({
  requireRelayerAdmin: vi.fn(),
  requireTreasuryAccess: vi.fn(),
}))
vi.mock('@/lib/relayer/store', () => ({
  listRelayerJobs: vi.fn(),
  listRelayerJobsForTreasury: vi.fn(),
}))

const enqueueMock = vi.mocked(enqueueRelayerJob)

function request() {
  return new Request('http://localhost/app/api/relayer/jobs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      smartAccountId:
        'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ',
      intentId: 'a'.repeat(64),
      startLedger: 100,
      endLedger: 200,
      maxExecutions: 1,
    }),
  })
}

beforeEach(() => {
  vi.mocked(requireTreasuryAccess).mockResolvedValue(undefined as never)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('POST /api/relayer/jobs', () => {
  it("answers a refusal with its own message (the user's to act on)", async () => {
    enqueueMock.mockRejectedValue(
      queueRefusal('This treasury already has 10 active relayer jobs.')
    )

    const response = await POST(request())

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'This treasury already has 10 active relayer jobs.',
    })
  })

  it('answers any other failure with a generic 502, its text logged only', async () => {
    const failure = new Error(
      'connect ECONNREFUSED https://rpc.example/?key=secret'
    )
    enqueueMock.mockRejectedValue(failure)

    const response = await POST(request())

    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({
      error: 'Could not queue the schedule. Try again.',
    })
    expect(console.error).toHaveBeenCalledWith(
      'Could not queue the schedule.',
      failure
    )
  })

  it("keeps an RPC failure's text out even when it says Unauthorized", async () => {
    const failure = new Error(
      '401 Unauthorized: https://rpc.example/?key=secret'
    )
    vi.mocked(requireTreasuryAccess).mockRejectedValue(failure)

    const response = await POST(request())

    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({
      error: 'Could not queue the schedule. Try again.',
    })
  })

  it('answers 401 with the access check its own refusal', async () => {
    vi.mocked(requireTreasuryAccess).mockRejectedValue(
      new Error('Unauthorized relayer request.')
    )

    const response = await POST(request())

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({
      error: 'Unauthorized relayer request.',
    })
  })

  it('answers a configuration error with a generic 503, not its text', async () => {
    enqueueMock.mockRejectedValue(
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
