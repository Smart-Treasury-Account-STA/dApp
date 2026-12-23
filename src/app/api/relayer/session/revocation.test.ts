import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { DELETE, GET, POST } from '@/app/api/relayer/session/route'
import type { Database } from '@/lib/db'
import { sessionEpochs } from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import { RELAYER_SESSION_COOKIE } from '@/lib/relayer/session'

// The real session reader and epoch store, against a real Postgres: only
// the wallet's proof is stubbed, so a sign-in needs no key.
const ADDRESS = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
vi.mock('@/lib/auth/challenge', () => ({
  verifyChallenge: vi.fn(() => ({ ok: true, address: ADDRESS })),
}))
vi.mock('@/lib/auth/walletProof', () => ({
  verifyWalletSignature: vi.fn(() => true),
}))

const harness = vi.hoisted(() => ({
  db: null as unknown as Database,
  unreachable: false,
}))
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  getDb: () => {
    if (harness.unreachable) throw new Error('connection reset')
    return harness.db
  },
}))

let closeDatabase: () => Promise<void>
beforeAll(async () => {
  const { db, client } = await createTestDatabase()
  harness.db = db
  closeDatabase = () => client.close()
})
afterAll(async () => {
  await closeDatabase()
})

beforeEach(async () => {
  vi.stubEnv('RELAYER_ADMIN_TOKEN', 'secret')
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('AUTH_ALLOWED_HOSTS', 'app.test')
  harness.unreachable = false
  await harness.db.delete(sessionEpochs)
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const URL = 'https://app.test/api/relayer/session'

/** Signs in and returns the session cookie the response sets. */
async function signIn() {
  const response = await POST(
    new Request(URL, {
      method: 'POST',
      body: JSON.stringify({
        challenge: 'message',
        mac: 'mac',
        signedMessage: 'signed',
      }),
    })
  )
  expect(response.status).toBe(200)
  const cookie = response.cookies.get(RELAYER_SESSION_COOKIE)?.value
  if (!cookie) throw new Error('No session cookie was set.')
  return `${RELAYER_SESSION_COOKIE}=${cookie}`
}

const withCookie = (method: string, cookie: string) =>
  new Request(URL, { method, headers: { cookie } })

async function isActive(cookie: string) {
  return (await (await GET(withCookie('GET', cookie))).json()).active
}

describe('signing out revokes the session everywhere', () => {
  it('refuses a cookie minted before the sign-out, copies included', async () => {
    const cookie = await signIn()
    const copy = cookie
    expect(await isActive(cookie)).toBe(true)

    const response = await DELETE(withCookie('DELETE', cookie))

    expect(response.status).toBe(200)
    expect(response.cookies.get(RELAYER_SESSION_COOKIE)?.value).toBe('')
    expect(await isActive(copy)).toBe(false)
  })

  it('lets the wallet sign in again, at the next epoch', async () => {
    await DELETE(withCookie('DELETE', await signIn()))

    const fresh = await signIn()

    expect(await isActive(fresh)).toBe(true)
    expect(fresh.split('=')[1].split('.')[1]).toBe('1')
  })

  it('does not let a revoked cookie sign the wallet out of its new session', async () => {
    const revoked = await signIn()
    await DELETE(withCookie('DELETE', revoked))
    const fresh = await signIn()

    const response = await DELETE(withCookie('DELETE', revoked))

    expect(response.status).toBe(200)
    expect(await isActive(fresh)).toBe(true)
  })

  it('clears the cookie but says so when the revocation could not be written', async () => {
    const cookie = await signIn()
    harness.unreachable = true

    const response = await DELETE(withCookie('DELETE', cookie))

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error:
        'Signed out in this browser, but other copies of this session could not be revoked. Sign in and out again to retry.',
    })
    expect(response.cookies.get(RELAYER_SESSION_COOKIE)?.value).toBe('')
  })

  it('signs out without a cookie, revoking nothing', async () => {
    const response = await DELETE(new Request(URL, { method: 'DELETE' }))
    expect(response.status).toBe(200)
    expect(await harness.db.select().from(sessionEpochs)).toEqual([])
  })
})

describe('signing in', () => {
  it('opens no session when the epoch cannot be read', async () => {
    harness.unreachable = true
    const response = await POST(
      new Request(URL, {
        method: 'POST',
        body: JSON.stringify({
          challenge: 'message',
          mac: 'mac',
          signedMessage: 'signed',
        }),
      })
    )
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'Could not open a session. Try again.',
    })
    expect(response.cookies.get(RELAYER_SESSION_COOKIE)).toBeUndefined()
  })
})
