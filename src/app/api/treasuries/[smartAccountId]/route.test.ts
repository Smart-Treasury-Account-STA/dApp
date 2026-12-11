import { beforeEach, describe, expect, it, vi } from 'vitest'

import { GET } from '@/app/api/treasuries/[smartAccountId]/route'
import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'
import { TreasuryCodeError } from '@/lib/treasuryRegistry/verifyCode'

const getTreasury = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/store', () => ({ getTreasury }))

const verifyTreasuryCode = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/verifyCode', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/treasuryRegistry/verifyCode')
  >()),
  verifyTreasuryCode,
}))

const RECORD: TreasuryRecord = {
  smartAccountId: 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ',
  policyEngineId: 'CAIIKTUM6DD5LX2K37KNTOD6KFQPRCXJIPRJ4FWSAZW24QXAWMP72YVU',
  intentRegistryId: 'CDWTEKLQ26IPC6GCOIBPB5EIARFFXF5ZTU2VS4XR5K4WJGMFE4523IHR',
  recoveryManagerId: 'CBYCKENHGIAFYYXAEIJ5WW6TEMAXVIAO7BYHBZBUPKU3KOOD7KQXNEZW',
  transferAdapterId: 'CD62KR2YTQZ5OR7SEGC5PUKRCKAVI6MJNROJ4LT6MZBZAVEWQFMOWSYB',
  splitAdapterId: 'CAZHZWJT63VLJFMKJ3IBQFRTE623VQEOFT2QM2TBXPPPY232G2IHM7VW',
  ownerAddress: 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T',
  executorAddress: 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6',
  deployTxHash: 'a'.repeat(64),
  createdAt: '2026-09-10T00:00:00.000Z',
}

function open(smartAccountId = RECORD.smartAccountId) {
  return GET(new Request(`https://app.test/api/treasuries/${smartAccountId}`), {
    params: Promise.resolve({ smartAccountId }),
  })
}

beforeEach(() => {
  getTreasury.mockReset()
  verifyTreasuryCode.mockReset()
  getTreasury.mockResolvedValue(RECORD)
  verifyTreasuryCode.mockResolvedValue(undefined)
})

describe('GET /api/treasuries/[smartAccountId]', () => {
  it('returns 404 for an unregistered id without touching the chain', async () => {
    getTreasury.mockResolvedValue(null)

    const response = await open()

    expect(response.status).toBe(404)
    expect(verifyTreasuryCode).not.toHaveBeenCalled()
  })

  it('verifies the code of all six contracts before returning the treasury', async () => {
    const response = await open()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ treasury: RECORD })
    expect(verifyTreasuryCode).toHaveBeenCalledWith({
      smartAccount: RECORD.smartAccountId,
      policyEngine: RECORD.policyEngineId,
      intentRegistry: RECORD.intentRegistryId,
      recoveryManager: RECORD.recoveryManagerId,
      transferAdapter: RECORD.transferAdapterId,
      splitAdapter: RECORD.splitAdapterId,
    })
  })

  it('refuses with 409 and the reason when the code is not published', async () => {
    const failure = new TreasuryCodeError(
      ['smartAccount'],
      [],
      'smart account runs forged code'
    )
    verifyTreasuryCode.mockRejectedValue(failure)

    const response = await open()

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: failure.message })
  })

  it('fails closed, but not as a verdict, when the chain cannot be read', async () => {
    verifyTreasuryCode.mockRejectedValue(new Error('rpc down'))

    const response = await open()

    expect(response.status).toBe(502)
    const body = (await response.json()) as {
      error: string
      treasury?: unknown
    }
    expect(body.treasury).toBeUndefined()
    expect(body.error).toMatch(/rpc down/)
  })
})
