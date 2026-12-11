import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from '@/app/api/treasuries/route'
import type { CreateTreasuryInput } from '@/lib/treasuryRegistry/types'
import { TreasuryCodeError } from '@/lib/treasuryRegistry/verifyCode'

const store = vi.hoisted(() => ({
  TreasuryConflictError: class TreasuryConflictError extends Error {},
  createTreasury: vi.fn(),
  listTreasuriesByOwner: vi.fn(),
  validateCreateTreasuryInput: vi.fn(),
}))
vi.mock('@/lib/treasuryRegistry/store', () => store)

const verifyTreasuryRegistration = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/verify', () => ({
  verifyTreasuryRegistration,
}))

const INPUT: CreateTreasuryInput = {
  smartAccountId: 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ',
  policyEngineId: 'CAIIKTUM6DD5LX2K37KNTOD6KFQPRCXJIPRJ4FWSAZW24QXAWMP72YVU',
  intentRegistryId: 'CDWTEKLQ26IPC6GCOIBPB5EIARFFXF5ZTU2VS4XR5K4WJGMFE4523IHR',
  recoveryManagerId: 'CBYCKENHGIAFYYXAEIJ5WW6TEMAXVIAO7BYHBZBUPKU3KOOD7KQXNEZW',
  transferAdapterId: 'CD62KR2YTQZ5OR7SEGC5PUKRCKAVI6MJNROJ4LT6MZBZAVEWQFMOWSYB',
  splitAdapterId: 'CAZHZWJT63VLJFMKJ3IBQFRTE623VQEOFT2QM2TBXPPPY232G2IHM7VW',
  ownerAddress: 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T',
  executorAddress: 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6',
  deployTxHash: 'a'.repeat(64),
}

function register() {
  return POST(
    new Request('https://app.test/api/treasuries', {
      method: 'POST',
      body: JSON.stringify(INPUT),
    })
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  store.createTreasury.mockImplementation(async (input) => input)
})

describe('POST /api/treasuries', () => {
  it('refuses a treasury running unpublished code with 403, flagged as a code mismatch', async () => {
    verifyTreasuryRegistration.mockRejectedValue(
      new TreasuryCodeError(['smartAccount'], [], 'forged smart account')
    )

    const response = await register()

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ codeMismatch: true })
    expect(store.createTreasury).not.toHaveBeenCalled()
  })

  it('does not flag a missing instance as a code mismatch', async () => {
    verifyTreasuryRegistration.mockRejectedValue(
      new TreasuryCodeError([], ['transferAdapter'], 'no instance')
    )

    const response = await register()

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ codeMismatch: false })
  })

  it('still registers a treasury that verifies', async () => {
    verifyTreasuryRegistration.mockResolvedValue(undefined)

    const response = await register()

    expect(response.status).toBe(200)
    expect(store.createTreasury).toHaveBeenCalledWith(INPUT)
  })
})
