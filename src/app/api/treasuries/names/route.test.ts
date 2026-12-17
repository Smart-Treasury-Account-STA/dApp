import { beforeEach, describe, expect, it, vi } from 'vitest'

import { GET } from '@/app/api/treasuries/names/route'

const getTreasuryNamesByOwner = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/details', () => ({ getTreasuryNamesByOwner }))

const readRelayerSessionSubject = vi.hoisted(() => vi.fn())
vi.mock('@/lib/relayer/auth', () => ({ readRelayerSessionSubject }))

const OWNER = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'

beforeEach(() => {
  getTreasuryNamesByOwner.mockReset()
  readRelayerSessionSubject.mockReset()
})

describe('GET /api/treasuries/names', () => {
  it('is 401 without a session', async () => {
    readRelayerSessionSubject.mockReturnValue(null)
    const response = await GET(new Request('https://app.test/api/x'))
    expect(response.status).toBe(401)
    expect(getTreasuryNamesByOwner).not.toHaveBeenCalled()
  })

  it("names route lists only the subject's treasuries", async () => {
    readRelayerSessionSubject.mockReturnValue(OWNER)
    getTreasuryNamesByOwner.mockResolvedValue({ CABC: 'Ops' })

    const response = await GET(
      new Request('https://app.test/api/treasuries/names?owner=GSOMEONEELSE')
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ names: { CABC: 'Ops' } })
    expect(getTreasuryNamesByOwner).toHaveBeenCalledWith(OWNER)
  })
})
