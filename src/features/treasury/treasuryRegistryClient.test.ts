import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DeployedCodeMismatchError,
  deleteContact,
  deleteGuardianContact,
  fetchMyTreasuryNames,
  fetchTreasury,
  fetchTreasuryDetails,
  registerTreasury,
  replaceGuardianContact,
  saveContact,
  saveTreasuryDetails,
} from '@/features/treasury/treasuryRegistryClient'
import type { CreateTreasuryInput } from '@/lib/treasuryRegistry/types'

const fetchMock = vi.fn()

function respond(status: number, body: unknown) {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  )
}

const INPUT = {
  smartAccountId: 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ',
} as CreateTreasuryInput

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('fetchTreasury', () => {
  it("carries the server's reason when opening is refused", async () => {
    respond(409, {
      error:
        'Treasury contract code could not be verified: smart account runs forged code.',
    })

    await expect(fetchTreasury(INPUT.smartAccountId)).rejects.toThrow(
      /smart account runs forged code/
    )
  })

  it('still says not found for an unregistered id', async () => {
    respond(404, { error: 'Treasury not found.' })

    await expect(fetchTreasury(INPUT.smartAccountId)).rejects.toThrow(
      'Treasury not found.'
    )
  })
})

describe('registerTreasury', () => {
  it('tells the user not to fund a treasury whose deployed code does not match', async () => {
    respond(403, {
      error: 'Treasury contract code could not be verified: forged.',
      codeMismatch: true,
    })

    const failure = registerTreasury(INPUT)

    await expect(failure).rejects.toBeInstanceOf(DeployedCodeMismatchError)
    await expect(failure).rejects.toThrow(
      'Deployed code does not match the published hashes — do not fund this treasury.'
    )
  })

  it('keeps any other refusal a plain, retryable error', async () => {
    respond(403, {
      error: 'Treasury registration could not be verified: owner differs.',
      codeMismatch: false,
    })

    const failure = registerTreasury(INPUT)

    await expect(failure).rejects.not.toBeInstanceOf(DeployedCodeMismatchError)
    await expect(failure).rejects.toThrow(/owner differs/)
  })
})

describe('treasury details client', () => {
  const ID = INPUT.smartAccountId
  const GUARDIAN = 'GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37'

  it('fetchTreasuryDetails sends the session cookie and returns the body', async () => {
    respond(200, { name: 'Ops', contacts: [] })

    expect(await fetchTreasuryDetails(ID)).toEqual({
      name: 'Ops',
      contacts: [],
    })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain(`/api/treasuries/${ID}/details`)
    expect(init).toMatchObject({ credentials: 'same-origin' })
  })

  it("fetchTreasuryDetails throws the server's error", async () => {
    respond(403, { error: 'You are not allowed to use this treasury.' })
    await expect(fetchTreasuryDetails(ID)).rejects.toThrow(/not allowed/)
  })

  it('saveTreasuryDetails PUTs the body as JSON', async () => {
    respond(200, { ok: true })
    const body = {
      name: 'Ops',
      guardians: [{ address: GUARDIAN, name: 'Ana' }],
    }

    await saveTreasuryDetails(ID, body)

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain(`/api/treasuries/${ID}/details`)
    expect(init).toMatchObject({
      method: 'PUT',
      credentials: 'same-origin',
      body: JSON.stringify(body),
    })
  })

  it("saveTreasuryDetails throws the server's error", async () => {
    respond(400, { error: 'Name must be 1 to 64 characters.' })
    await expect(saveTreasuryDetails(ID, { name: '' })).rejects.toThrow(
      'Name must be 1 to 64 characters.'
    )
  })

  it('deleteGuardianContact DELETEs with address and role, returning deleted', async () => {
    respond(200, { deleted: true })

    expect(await deleteGuardianContact(ID, GUARDIAN)).toBe(true)

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain(
      `/api/treasuries/${ID}/contacts?address=${GUARDIAN}&role=guardian`
    )
    expect(init).toMatchObject({
      method: 'DELETE',
      credentials: 'same-origin',
    })
  })

  it("deleteGuardianContact throws the server's error", async () => {
    respond(401, { error: 'Sign in with your wallet first.' })
    await expect(deleteGuardianContact(ID, GUARDIAN)).rejects.toThrow(/Sign in/)
  })

  it('saveContact PUTs one contact as JSON', async () => {
    respond(200, { ok: true })
    await saveContact(INPUT.smartAccountId, {
      address: 'GADDR',
      name: 'Acme',
      role: 'beneficiary',
    })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toMatch(
      new RegExp(`/api/treasuries/${INPUT.smartAccountId}/contacts$`)
    )
    expect(init.method).toBe('PUT')
    expect(init.credentials).toBe('same-origin')
    expect(JSON.parse(init.body)).toEqual({
      address: 'GADDR',
      name: 'Acme',
      role: 'beneficiary',
    })
  })

  it("saveContact throws the server's error", async () => {
    respond(400, { error: 'At most 100 beneficiaries.' })
    await expect(
      saveContact(INPUT.smartAccountId, {
        address: 'GADDR',
        name: 'Acme',
        role: 'beneficiary',
      })
    ).rejects.toThrow('At most 100 beneficiaries.')
  })

  it('deleteContact DELETEs with the address and the role given', async () => {
    respond(200, { deleted: true })
    expect(
      await deleteContact(INPUT.smartAccountId, 'GADDR', 'beneficiary')
    ).toBe(true)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain(
      `/api/treasuries/${INPUT.smartAccountId}/contacts?address=GADDR&role=beneficiary`
    )
    expect(init.method).toBe('DELETE')
  })

  it('replaceGuardianContact PATCHes the old contact with the new address and name', async () => {
    respond(200, { ok: true })

    await replaceGuardianContact(ID, GUARDIAN, { address: ID, name: 'Dan' })

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain(
      `/api/treasuries/${ID}/contacts?address=${GUARDIAN}&role=guardian`
    )
    expect(init).toMatchObject({
      method: 'PATCH',
      credentials: 'same-origin',
      body: JSON.stringify({ address: ID, name: 'Dan' }),
    })
  })

  it("replaceGuardianContact throws the server's error", async () => {
    respond(409, {
      error: 'The guardian names changed. Reload and try again.',
    })
    await expect(
      replaceGuardianContact(ID, GUARDIAN, { address: ID, name: 'Dan' })
    ).rejects.toThrow('The guardian names changed. Reload and try again.')
  })

  it('fetchMyTreasuryNames returns the names map', async () => {
    respond(200, { names: { [ID]: 'Ops' } })

    expect(await fetchMyTreasuryNames()).toEqual({ [ID]: 'Ops' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/api/treasuries/names')
    expect(init).toMatchObject({ credentials: 'same-origin' })
  })

  it("fetchMyTreasuryNames throws the server's error", async () => {
    respond(401, { error: 'Sign in with your wallet first.' })
    await expect(fetchMyTreasuryNames()).rejects.toThrow(/Sign in/)
  })
})
