import { describe, expect, it, vi } from 'vitest'

import { detailsRole } from '@/lib/auth/treasuryDetailsAccess'

const OWNER = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const OTHER = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'

describe('detailsRole', () => {
  it('says none-session when there is no subject', async () => {
    const isSigner = vi.fn()
    expect(
      await detailsRole({ subject: null, ownerAddress: OWNER, isSigner })
    ).toBe('none-session')
    expect(isSigner).not.toHaveBeenCalled()
  })

  it('says owner for the owner, without asking the chain', async () => {
    const isSigner = vi.fn()
    expect(
      await detailsRole({ subject: OWNER, ownerAddress: OWNER, isSigner })
    ).toBe('owner')
    expect(isSigner).not.toHaveBeenCalled()
  })

  it('says signer when the subject is a signer', async () => {
    const isSigner = vi.fn().mockResolvedValue(true)
    expect(
      await detailsRole({ subject: OTHER, ownerAddress: OWNER, isSigner })
    ).toBe('signer')
  })

  it('says forbidden when the subject is neither', async () => {
    const isSigner = vi.fn().mockResolvedValue(false)
    expect(
      await detailsRole({ subject: OTHER, ownerAddress: OWNER, isSigner })
    ).toBe('forbidden')
  })
})
