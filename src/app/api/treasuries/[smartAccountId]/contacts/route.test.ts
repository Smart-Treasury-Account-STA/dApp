import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DELETE,
  PATCH,
} from '@/app/api/treasuries/[smartAccountId]/contacts/route'

const getTreasury = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/store', () => ({ getTreasury }))

const deleteContact = vi.hoisted(() => vi.fn())
const replaceGuardianContact = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/details', () => ({
  deleteContact,
  replaceGuardianContact,
}))

const readRelayerSessionSubject = vi.hoisted(() => vi.fn())
vi.mock('@/lib/relayer/auth', () => ({ readRelayerSessionSubject }))

const loadTreasurySigners = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth/treasuryAccess', () => ({ loadTreasurySigners }))

const resolveTreasuryContracts = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/resolveContracts', () => ({
  resolveTreasuryContracts,
}))

const ID = 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ'
const OWNER = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const SIGNER = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'
const STRANGER = 'GAHNF7XSFLFFYNGUYPPQM2WCVOEEIHZRQTCOT3CPSBYBGPTLUMTQ7AWR'
const GUARDIAN = 'GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37'

function del(query = `address=${GUARDIAN}&role=guardian`) {
  return DELETE(
    new Request(`https://app.test/api/treasuries/${ID}/contacts?${query}`, {
      method: 'DELETE',
    }),
    { params: Promise.resolve({ smartAccountId: ID }) }
  )
}

const NEW_GUARDIAN = 'GDXVIRLSBDKT7EZM2RM3FH26W3TPF77IJ7GZBA5IOA6ZJBTW26NNO3AV'

function patch(
  body: unknown = { address: NEW_GUARDIAN, name: ' Dan ' },
  query = `address=${GUARDIAN}&role=guardian`,
  raw?: string
) {
  return PATCH(
    new Request(`https://app.test/api/treasuries/${ID}/contacts?${query}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: raw ?? JSON.stringify(body),
    }),
    { params: Promise.resolve({ smartAccountId: ID }) }
  )
}

beforeEach(() => {
  replaceGuardianContact.mockReset()
  replaceGuardianContact.mockResolvedValue(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  deleteContact.mockReset()
  getTreasury.mockReset()
  readRelayerSessionSubject.mockReset()
  loadTreasurySigners.mockReset()
  resolveTreasuryContracts.mockReset()
  resolveTreasuryContracts.mockResolvedValue({})
  getTreasury.mockResolvedValue({ smartAccountId: ID, ownerAddress: OWNER })
  readRelayerSessionSubject.mockReturnValue(OWNER)
  loadTreasurySigners.mockResolvedValue(new Set([SIGNER]))
  deleteContact.mockResolvedValue(true)
})

describe('DELETE /contacts', () => {
  it('is 401 without a session', async () => {
    readRelayerSessionSubject.mockReturnValue(null)
    expect((await del()).status).toBe(401)
  })

  it('is 404 for an unknown id', async () => {
    getTreasury.mockResolvedValue(null)
    expect((await del()).status).toBe(404)
  })

  it('is 403 for a stranger and for a signer', async () => {
    readRelayerSessionSubject.mockReturnValue(STRANGER)
    expect((await del()).status).toBe(403)
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    expect((await del()).status).toBe(403)
    expect(deleteContact).not.toHaveBeenCalled()
  })

  it('refuses a stranger without any chain lookup, even with the RPC down', async () => {
    readRelayerSessionSubject.mockReturnValue(STRANGER)
    loadTreasurySigners.mockRejectedValue(new Error('rpc down'))
    expect((await del()).status).toBe(403)
    expect(resolveTreasuryContracts).not.toHaveBeenCalled()
    expect(loadTreasurySigners).not.toHaveBeenCalled()
  })

  it('deletes a guardian contact for the owner', async () => {
    const response = await del()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ deleted: true })
    expect(deleteContact).toHaveBeenCalledWith(ID, GUARDIAN, 'guardian')
  })

  it('reports deleted false when nothing was there', async () => {
    deleteContact.mockResolvedValue(false)
    expect(await (await del()).json()).toEqual({ deleted: false })
  })

  it('is 400 for a role other than guardian', async () => {
    expect((await del(`address=${GUARDIAN}&role=signer`)).status).toBe(400)
    expect((await del(`address=${GUARDIAN}`)).status).toBe(400)
  })

  it('is 400 for a missing or invalid address', async () => {
    expect((await del('role=guardian')).status).toBe(400)
    expect(
      (await del(`address=${GUARDIAN.toLowerCase()}&role=guardian`)).status
    ).toBe(400)
    expect(deleteContact).not.toHaveBeenCalled()
  })
})

describe('PATCH /contacts', () => {
  it('is 401 without a session', async () => {
    readRelayerSessionSubject.mockReturnValue(null)
    expect((await patch()).status).toBe(401)
  })

  it('is 403 for a stranger and for a signer', async () => {
    readRelayerSessionSubject.mockReturnValue(STRANGER)
    expect((await patch()).status).toBe(403)
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    expect((await patch()).status).toBe(403)
    expect(replaceGuardianContact).not.toHaveBeenCalled()
  })

  it('moves a guardian contact to the new address and trimmed name', async () => {
    const response = await patch()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(replaceGuardianContact).toHaveBeenCalledWith(ID, GUARDIAN, {
      address: NEW_GUARDIAN,
      name: 'Dan',
    })
  })

  it('is 409 when the store changed nothing', async () => {
    replaceGuardianContact.mockResolvedValue(false)
    const response = await patch()
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: 'The guardian names changed. Reload and try again.',
    })
  })

  it('is 400 for a role other than guardian', async () => {
    expect(
      (await patch(undefined, `address=${GUARDIAN}&role=signer`)).status
    ).toBe(400)
    expect(replaceGuardianContact).not.toHaveBeenCalled()
  })

  it('is 400 for an invalid old address', async () => {
    expect(
      (
        await patch(
          undefined,
          `address=${GUARDIAN.toLowerCase()}&role=guardian`
        )
      ).status
    ).toBe(400)
    expect(replaceGuardianContact).not.toHaveBeenCalled()
  })

  it('is 400 for an invalid new address', async () => {
    const response = await patch({
      address: NEW_GUARDIAN.toLowerCase(),
      name: 'Dan',
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'Address must be a Stellar account (G...) or contract (C...) id.',
    })
    expect(replaceGuardianContact).not.toHaveBeenCalled()
  })

  it('is 400 for a blank name', async () => {
    const response = await patch({ address: NEW_GUARDIAN, name: '  ' })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'Name must be 1 to 64 characters.',
    })
    expect(replaceGuardianContact).not.toHaveBeenCalled()
  })

  it('is 400 for malformed JSON', async () => {
    expect((await patch(undefined, undefined, '{')).status).toBe(400)
    expect(replaceGuardianContact).not.toHaveBeenCalled()
  })

  it('is 500 with a fixed message when the store throws', async () => {
    replaceGuardianContact.mockRejectedValue(new Error('pg: secret detail'))
    const response = await patch()
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'Could not replace the guardian name.',
    })
  })
})
