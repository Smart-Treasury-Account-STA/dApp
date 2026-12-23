import { beforeEach, describe, expect, it, vi } from 'vitest'

import { GET, PUT } from '@/app/api/treasuries/[smartAccountId]/details/route'

const getTreasury = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/store', () => ({ getTreasury }))

const details = vi.hoisted(() => ({
  setTreasuryName: vi.fn(),
  getTreasuryName: vi.fn(),
  upsertContacts: vi.fn(),
  listContacts: vi.fn(),
}))
vi.mock('@/lib/treasuryRegistry/details', () => details)

const readRelayerSessionSubject = vi.hoisted(() => vi.fn())
vi.mock('@/lib/relayer/auth', () => ({ readRelayerSessionSubject }))

const loadTreasurySigners = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth/treasuryAccess', () => ({ loadTreasurySigners }))

const resolveTreasuryContracts = vi.hoisted(() => vi.fn())
vi.mock('@/lib/treasuryRegistry/resolveContracts', () => ({
  resolveTreasuryContracts,
}))

const readOnChainOwner = vi.hoisted(() => vi.fn())
vi.mock('@/lib/payments/chain', () => ({ readOnChainOwner }))

const ID = 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ'
const OWNER = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const SIGNER = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'
const STRANGER = 'GAHNF7XSFLFFYNGUYPPQM2WCVOEEIHZRQTCOT3CPSBYBGPTLUMTQ7AWR'
const GUARDIAN = 'GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37'

const contacts = [{ address: GUARDIAN, role: 'guardian', name: 'Ana' }]

function get() {
  return GET(new Request(`https://app.test/api/treasuries/${ID}/details`), {
    params: Promise.resolve({ smartAccountId: ID }),
  })
}

function put(body: unknown, raw?: string) {
  return PUT(
    new Request(`https://app.test/api/treasuries/${ID}/details`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: raw ?? JSON.stringify(body),
    }),
    { params: Promise.resolve({ smartAccountId: ID }) }
  )
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  getTreasury.mockResolvedValue({ smartAccountId: ID, ownerAddress: OWNER })
  readRelayerSessionSubject.mockReturnValue(OWNER)
  resolveTreasuryContracts.mockResolvedValue({ smartAccount: ID })
  loadTreasurySigners.mockResolvedValue(new Set([OWNER, SIGNER]))
  details.getTreasuryName.mockResolvedValue('Ops')
  details.listContacts.mockResolvedValue(contacts)
  details.upsertContacts.mockResolvedValue('stored')
})

describe('GET /details', () => {
  it('is 401 without a session', async () => {
    readRelayerSessionSubject.mockReturnValue(null)
    expect((await get()).status).toBe(401)
  })

  it('is 404 for an unknown id', async () => {
    getTreasury.mockResolvedValue(null)
    expect((await get()).status).toBe(404)
  })

  it('is 403 for a stranger', async () => {
    readRelayerSessionSubject.mockReturnValue(STRANGER)
    expect((await get()).status).toBe(403)
  })

  it('returns name and contacts to the creator who still signs on chain', async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ name: 'Ops', contacts })
    expect(loadTreasurySigners).toHaveBeenCalledWith({ smartAccount: ID })
  })

  it('returns neither name nor contacts to the creator a recovery replaced', async () => {
    loadTreasurySigners.mockResolvedValue(new Set([SIGNER]))
    readOnChainOwner.mockResolvedValue(SIGNER)
    const response = await get()
    expect(response.status).toBe(403)
    expect(details.listContacts).not.toHaveBeenCalled()
    expect(details.getTreasuryName).not.toHaveBeenCalled()
  })

  it('signer session reads name but no contacts', async () => {
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    const response = await get()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ name: 'Ops', contacts: [] })
    expect(details.listContacts).not.toHaveBeenCalled()
  })

  it('is 502 when the signer lookup fails, never a silent grant or denial', async () => {
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    loadTreasurySigners.mockRejectedValue(new Error('rpc down'))
    const response = await get()
    expect(response.status).toBe(502)
    const text = JSON.stringify(await response.json())
    expect(text).toContain(
      'Could not check access to this treasury. Try again.'
    )
    expect(text).not.toContain('rpc down')
  })

  it('returns a null name when none is set', async () => {
    details.getTreasuryName.mockResolvedValue(null)
    expect(await (await get()).json()).toEqual({ name: null, contacts })
  })
})

describe('PUT /details', () => {
  it('is 401 without a session', async () => {
    readRelayerSessionSubject.mockReturnValue(null)
    expect((await put({ name: 'x' })).status).toBe(401)
  })

  it('is 404 for an unknown id', async () => {
    getTreasury.mockResolvedValue(null)
    expect((await put({ name: 'x' })).status).toBe(404)
  })

  it('is 403 for a stranger', async () => {
    readRelayerSessionSubject.mockReturnValue(STRANGER)
    expect((await put({ name: 'x' })).status).toBe(403)
  })

  it('PUT by signer is 403', async () => {
    readRelayerSessionSubject.mockReturnValue(SIGNER)
    const response = await put({ name: 'x' })
    expect(response.status).toBe(403)
    expect(details.setTreasuryName).not.toHaveBeenCalled()
  })

  it('stores the name and guardians for the owner', async () => {
    const response = await put({
      name: 'Ops',
      guardians: [{ address: GUARDIAN, name: 'Ana' }],
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(details.setTreasuryName).toHaveBeenCalledWith(ID, 'Ops')
    expect(details.upsertContacts).toHaveBeenCalledWith(ID, [
      { address: GUARDIAN, role: 'guardian', name: 'Ana' },
    ])
  })

  it('accepts guardians alone', async () => {
    const response = await put({
      guardians: [{ address: GUARDIAN, name: 'Ana' }],
    })
    expect(response.status).toBe(200)
    expect(details.setTreasuryName).not.toHaveBeenCalled()
  })

  it('is 400 when the store refuses the guardians, leaving the name alone', async () => {
    details.upsertContacts.mockResolvedValue('limit')
    const response = await put({
      name: 'Ops',
      guardians: [{ address: GUARDIAN, name: 'Ana' }],
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'At most 3 guardians.' })
    expect(details.setTreasuryName).not.toHaveBeenCalled()
  })

  it('PUT with 4 guardians is 400', async () => {
    const guardians = Array.from({ length: 4 }, (_, i) => ({
      address: GUARDIAN,
      name: `G${i}`,
    }))
    const response = await put({ guardians })
    expect(response.status).toBe(400)
    expect(details.upsertContacts).not.toHaveBeenCalled()
  })

  it('PUT with a lower-case address is 400', async () => {
    const response = await put({
      guardians: [{ address: GUARDIAN.toLowerCase(), name: 'Ana' }],
    })
    expect(response.status).toBe(400)
    expect(details.upsertContacts).not.toHaveBeenCalled()
  })

  it('is 400 for a body with neither name nor guardians', async () => {
    expect((await put({})).status).toBe(400)
  })

  it('is 400 for malformed JSON', async () => {
    const response = await put(null, '{nope')
    expect(response.status).toBe(400)
    expect(typeof (await response.json()).error).toBe('string')
  })

  it('is 400 for a non-string name', async () => {
    expect((await put({ name: 5 })).status).toBe(400)
  })

  it('is 500 with a fixed message when the store throws', async () => {
    details.setTreasuryName.mockRejectedValue(
      new Error('connection to db.secret.host refused')
    )
    const response = await put({ name: 'Ops' })
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'Could not save the treasury details.',
    })
  })

  it('validates every field before writing anything', async () => {
    const response = await put({
      name: 'Ops',
      guardians: [{ address: GUARDIAN, name: 'x'.repeat(65) }],
    })
    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatch(/1 to 64/)
    expect(details.setTreasuryName).not.toHaveBeenCalled()
    expect(details.upsertContacts).not.toHaveBeenCalled()
  })

  it('is 400 for a blank treasury name without touching the store', async () => {
    expect((await put({ name: '  ' })).status).toBe(400)
    expect(details.setTreasuryName).not.toHaveBeenCalled()
  })

  it('refuses a stranger without any chain lookup', async () => {
    readRelayerSessionSubject.mockReturnValue(STRANGER)
    loadTreasurySigners.mockRejectedValue(new Error('rpc down'))
    expect((await put({ name: 'x' })).status).toBe(403)
    expect(resolveTreasuryContracts).not.toHaveBeenCalled()
    expect(loadTreasurySigners).not.toHaveBeenCalled()
  })
})
