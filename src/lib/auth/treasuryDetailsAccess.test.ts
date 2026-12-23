import { describe, expect, it, vi } from 'vitest'

import { detailsRole } from '@/lib/auth/treasuryDetailsAccess'

const OWNER = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const OTHER = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'

describe('detailsRole', () => {
  it('says none-session when there is no subject', async () => {
    const isSigner = vi.fn()
    const creatorHolds = vi.fn()
    expect(
      await detailsRole({
        subject: null,
        ownerAddress: OWNER,
        isSigner,
        creatorHolds,
      })
    ).toBe('none-session')
    expect(isSigner).not.toHaveBeenCalled()
    expect(creatorHolds).not.toHaveBeenCalled()
  })

  it('says owner for the creator who still holds the treasury on chain', async () => {
    const isSigner = vi.fn()
    const creatorHolds = vi.fn().mockResolvedValue(true)
    expect(
      await detailsRole({
        subject: OWNER,
        ownerAddress: OWNER,
        isSigner,
        creatorHolds,
      })
    ).toBe('owner')
    expect(isSigner).not.toHaveBeenCalled()
  })

  it('says forbidden for the creator a recovery replaced', async () => {
    const creatorHolds = vi.fn().mockResolvedValue(false)
    expect(
      await detailsRole({
        subject: OWNER,
        ownerAddress: OWNER,
        isSigner: vi.fn().mockResolvedValue(false),
        creatorHolds,
      })
    ).toBe('forbidden')
  })

  it('lets a failed chain read through, never as owner', async () => {
    await expect(
      detailsRole({
        subject: OWNER,
        ownerAddress: OWNER,
        isSigner: vi.fn(),
        creatorHolds: vi.fn().mockRejectedValue(new Error('rpc down')),
      })
    ).rejects.toThrow('rpc down')
  })

  it('says signer when the subject is a signer', async () => {
    const creatorHolds = vi.fn()
    expect(
      await detailsRole({
        subject: OTHER,
        ownerAddress: OWNER,
        isSigner: vi.fn().mockResolvedValue(true),
        creatorHolds,
      })
    ).toBe('signer')
    expect(creatorHolds).not.toHaveBeenCalled()
  })

  it('says forbidden when the subject is neither', async () => {
    expect(
      await detailsRole({
        subject: OTHER,
        ownerAddress: OWNER,
        isSigner: vi.fn().mockResolvedValue(false),
        creatorHolds: vi.fn(),
      })
    ).toBe('forbidden')
  })
})
