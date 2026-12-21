import { beforeEach, describe, expect, it, vi } from 'vitest'

import { GET } from '@/app/api/treasuries/member/route'

const listTreasuriesByContact = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/details', () => ({ listTreasuriesByContact }))

const readRelayerSessionSubject = vi.hoisted(() => vi.fn())
vi.mock('@/lib/relayer/auth', () => ({ readRelayerSessionSubject }))

const MEMBER = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const RECORD = {
  smartAccountId: 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ',
}

beforeEach(() => {
  listTreasuriesByContact.mockReset()
  readRelayerSessionSubject.mockReset()
})

describe('GET /api/treasuries/member', () => {
  it('is 401 without a session, and reads nothing', async () => {
    readRelayerSessionSubject.mockReturnValue(null)

    const response = await GET(
      new Request(`https://app.test/api/treasuries/member?address=${MEMBER}`)
    )

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({
      error: 'Sign in with your wallet first.',
    })
    expect(listTreasuriesByContact).not.toHaveBeenCalled()
  })

  it("lists the session wallet's treasuries, never another address's", async () => {
    readRelayerSessionSubject.mockReturnValue(MEMBER)
    listTreasuriesByContact.mockResolvedValue([RECORD])

    const response = await GET(
      new Request('https://app.test/api/treasuries/member?address=GSOMEONEELSE')
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ treasuries: [RECORD] })
    expect(listTreasuriesByContact).toHaveBeenCalledWith(MEMBER)
  })

  it('is 500 with a fixed message when the store throws', async () => {
    readRelayerSessionSubject.mockReturnValue(MEMBER)
    listTreasuriesByContact.mockRejectedValue(
      new Error('relation "treasury_contacts" does not exist')
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await GET(
      new Request('https://app.test/api/treasuries/member')
    )

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'Could not load the treasuries you sign for or protect.',
    })
  })
})
