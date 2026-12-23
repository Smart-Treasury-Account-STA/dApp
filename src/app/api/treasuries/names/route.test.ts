import { beforeEach, describe, expect, it, vi } from 'vitest'

import { GET } from '@/app/api/treasuries/names/route'

const getTreasuryNamesByOwner = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/details', () => ({ getTreasuryNamesByOwner }))

const readRelayerSessionSubject = vi.hoisted(() => vi.fn())
vi.mock('@/lib/relayer/auth', () => ({ readRelayerSessionSubject }))

const listTreasuriesByOwner = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/store', () => ({ listTreasuriesByOwner }))
const loadTreasurySigners = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth/treasuryAccess', () => ({ loadTreasurySigners }))
const readOnChainOwner = vi.hoisted(() => vi.fn())
vi.mock('@/lib/payments/chain', () => ({ readOnChainOwner }))

const OWNER = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const REPLACEMENT = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'

function record(smartAccountId: string) {
  return {
    smartAccountId,
    policyEngineId: `${smartAccountId}-PE`,
    intentRegistryId: `${smartAccountId}-IR`,
    recoveryManagerId: `${smartAccountId}-RM`,
    transferAdapterId: `${smartAccountId}-TA`,
    splitAdapterId: `${smartAccountId}-SP`,
    ownerAddress: OWNER,
    executorAddress: OWNER,
    deployTxHash: '0'.repeat(64),
    createdAt: '2026-12-01T00:00:00.000Z',
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  listTreasuriesByOwner.mockResolvedValue([record('CABC'), record('CDEF')])
  loadTreasurySigners.mockResolvedValue(new Set([OWNER]))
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

  it('leaves out the name of a treasury a recovery took from its creator', async () => {
    readRelayerSessionSubject.mockReturnValue(OWNER)
    getTreasuryNamesByOwner.mockResolvedValue({ CABC: 'Ops', CDEF: 'Payroll' })
    loadTreasurySigners.mockImplementation(async ({ smartAccount }) =>
      smartAccount === 'CDEF' ? new Set([REPLACEMENT]) : new Set([OWNER])
    )
    readOnChainOwner.mockResolvedValue(REPLACEMENT)

    const response = await GET(new Request('https://app.test/api/x'))

    expect(await response.json()).toEqual({ names: { CABC: 'Ops' } })
  })

  it('leaves out a name the chain cannot vouch for, and logs why', async () => {
    readRelayerSessionSubject.mockReturnValue(OWNER)
    getTreasuryNamesByOwner.mockResolvedValue({ CABC: 'Ops', CDEF: 'Payroll' })
    const failure = new Error('rpc down')
    loadTreasurySigners.mockImplementation(async ({ smartAccount }) => {
      if (smartAccount === 'CDEF') throw failure
      return new Set([OWNER])
    })

    const response = await GET(new Request('https://app.test/api/x'))

    expect(await response.json()).toEqual({ names: { CABC: 'Ops' } })
    expect(console.error).toHaveBeenCalledWith(
      'Could not check that the creator still holds treasury CDEF.',
      failure
    )
  })
})
