import { describe, expect, it, vi } from 'vitest'

import {
  LANDED_RETRY_DELAYS_MS,
  landedRecordRetryable,
  withLandedRetries,
} from '@/features/records/landed-retry'
import type { RecordResult } from '@/features/records/records-client'

const OK: RecordResult<string> = { ok: true, data: 'recorded' }

function refused(status: number): RecordResult<string> {
  return { ok: false, status, error: `refused ${status}` }
}

describe('landedRecordRetryable', () => {
  it('retries what a later try can fix: no answer, the transaction not seen yet, the server', () => {
    for (const status of [0, 404, 429, 500, 502, 503]) {
      expect(landedRecordRetryable(refused(status))).toBe(true)
    }
  })

  it('never retries a refusal of what was sent, nor a success', () => {
    for (const status of [400, 401, 403, 409, 422]) {
      expect(landedRecordRetryable(refused(status))).toBe(false)
    }
    expect(landedRecordRetryable(OK)).toBe(false)
  })
})

describe('withLandedRetries', () => {
  it('sends once when the record is taken', async () => {
    const send = vi.fn(async () => OK)
    const sleep = vi.fn(async () => undefined)

    await expect(withLandedRetries(send, { sleep })).resolves.toBe(OK)
    expect(send).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('sends again after each wait, longer each time, until it is taken', async () => {
    const send = vi
      .fn<() => Promise<RecordResult<string>>>()
      .mockResolvedValueOnce(refused(0))
      .mockResolvedValueOnce(refused(502))
      .mockResolvedValueOnce(OK)
    const sleep = vi.fn(async () => undefined)

    await expect(withLandedRetries(send, { sleep })).resolves.toBe(OK)
    expect(send).toHaveBeenCalledTimes(3)
    expect(sleep.mock.calls).toEqual([[1_000], [2_000]])
  })

  it('gives up after the last wait with the last refusal', async () => {
    const send = vi.fn(async () => refused(503))
    const sleep = vi.fn(async () => undefined)

    await expect(withLandedRetries(send, { sleep })).resolves.toEqual(
      refused(503)
    )
    expect(send).toHaveBeenCalledTimes(LANDED_RETRY_DELAYS_MS.length + 1)
    expect(sleep.mock.calls).toEqual(
      LANDED_RETRY_DELAYS_MS.map((delay) => [delay])
    )
  })

  it('stops at a refusal no retry can fix', async () => {
    const send = vi
      .fn<() => Promise<RecordResult<string>>>()
      .mockResolvedValueOnce(refused(0))
      .mockResolvedValueOnce(refused(400))
    const sleep = vi.fn(async () => undefined)

    await expect(withLandedRetries(send, { sleep })).resolves.toEqual(
      refused(400)
    )
    expect(send).toHaveBeenCalledTimes(2)
  })
})
