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

import { mayQueueForTreasury } from '@/lib/auth/treasuryAccess'
import type { Database } from '@/lib/db'
import { sessionEpochs } from '@/lib/db/schema'
import { createTestDatabase } from '@/lib/db/testing'
import {
  readRelayerSessionSubject,
  requireRelayerAdmin,
  requireTreasuryAccess,
  revokeRelayerSessions,
} from '@/lib/relayer/auth'
import {
  RELAYER_SESSION_COOKIE,
  RELAYER_SESSION_TTL_SECONDS,
  createSessionValue,
} from '@/lib/relayer/session'

vi.mock('@/lib/auth/treasuryAccess', () => ({
  mayQueueForTreasury: vi.fn(),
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

const adminToken = 'correct-horse-battery-staple'
const SMART = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const SIGNER = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'

function request(init: { cookie?: string; token?: string } = {}) {
  const headers = new Headers()
  if (init.cookie) headers.set('cookie', init.cookie)
  if (init.token) headers.set('x-relayer-token', init.token)
  return new Request('https://example.test/api/relayer/jobs', { headers })
}

function sessionCookie(subject = SIGNER, now?: number, epoch = 0) {
  return `${RELAYER_SESSION_COOKIE}=${createSessionValue(adminToken, subject, epoch, now)}`
}

beforeEach(async () => {
  process.env.RELAYER_ADMIN_TOKEN = adminToken
  vi.mocked(mayQueueForTreasury).mockReset()
  harness.unreachable = false
  await harness.db.delete(sessionEpochs)
})

afterEach(() => {
  delete process.env.RELAYER_ADMIN_TOKEN
  vi.useRealTimers()
})

describe('requireRelayerAdmin', () => {
  it('passes with a valid header token', () => {
    expect(() =>
      requireRelayerAdmin(request({ token: adminToken }))
    ).not.toThrow()
  })

  it('throws with a wrong header token', () => {
    expect(() =>
      requireRelayerAdmin(request({ token: 'wrong-token' }))
    ).toThrow('Unauthorized relayer request.')
  })

  it('does not accept a wallet session — the header is the only operator credential', () => {
    // Running the batch and listing every treasury's jobs are not scoped to
    // one treasury; a signer of one treasury must not reach into them.
    expect(() =>
      requireRelayerAdmin(request({ cookie: sessionCookie() }))
    ).toThrow('Unauthorized relayer request.')
  })

  it('throws when no header is present', () => {
    expect(() => requireRelayerAdmin(request())).toThrow(
      'Unauthorized relayer request.'
    )
  })

  it('throws when RELAYER_ADMIN_TOKEN is not configured', () => {
    delete process.env.RELAYER_ADMIN_TOKEN
    expect(() => requireRelayerAdmin(request({ token: adminToken }))).toThrow(
      'RELAYER_ADMIN_TOKEN must be configured before mutating relayer jobs.'
    )
  })
})

describe('readRelayerSessionSubject', () => {
  it('reports the address of a live session cookie', async () => {
    expect(
      await readRelayerSessionSubject(request({ cookie: sessionCookie() }))
    ).toBe(SIGNER)
  })

  it('parses the session cookie out from among other unrelated cookies', async () => {
    expect(
      await readRelayerSessionSubject(
        request({ cookie: `foo=bar; ${sessionCookie()}; baz=qux` })
      )
    ).toBe(SIGNER)
  })

  it('reports no session when the cookie is absent', async () => {
    expect(await readRelayerSessionSubject(request())).toBeNull()
  })

  it('accepts a cookie one second before its 7 days are up, and refuses it at exactly 7 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const minted = 1_800_000_000
    vi.setSystemTime(minted * 1000)
    const cookie = sessionCookie()
    vi.setSystemTime((minted + RELAYER_SESSION_TTL_SECONDS - 1) * 1000)
    expect(await readRelayerSessionSubject(request({ cookie }))).toBe(SIGNER)
    vi.setSystemTime((minted + RELAYER_SESSION_TTL_SECONDS) * 1000)
    expect(await readRelayerSessionSubject(request({ cookie }))).toBeNull()
  })

  it('ignores the header token — this answers about the browser session only', async () => {
    // The CLI's `x-relayer-token` authorizes a call but is not a session and
    // names no address; reporting it as one would make the console skip a
    // signature the server would then demand.
    expect(
      await readRelayerSessionSubject(request({ token: adminToken }))
    ).toBeNull()
  })

  it('reports no session when the server has no admin token configured', async () => {
    const cookie = sessionCookie()
    delete process.env.RELAYER_ADMIN_TOKEN
    expect(await readRelayerSessionSubject(request({ cookie }))).toBeNull()
  })

  it('reports no session when the session epoch cannot be read', async () => {
    const cookie = sessionCookie()
    harness.unreachable = true
    expect(await readRelayerSessionSubject(request({ cookie }))).toBeNull()
  })
})

describe('requireTreasuryAccess', () => {
  it('lets the operator through without consulting the chain', async () => {
    // The CLI is an operator action; it is not scoped to one treasury and
    // must not depend on a signer lookup.
    await expect(
      requireTreasuryAccess(request({ token: adminToken }), SMART)
    ).resolves.toBeUndefined()
    expect(mayQueueForTreasury).not.toHaveBeenCalled()
  })

  it('lets a wallet session through for a treasury it signs for', async () => {
    vi.mocked(mayQueueForTreasury).mockResolvedValue(true)

    await expect(
      requireTreasuryAccess(request({ cookie: sessionCookie() }), SMART)
    ).resolves.toBeUndefined()
    expect(mayQueueForTreasury).toHaveBeenCalledWith(SIGNER, SMART)
  })

  it('refuses a wallet session for a treasury it does not sign for', async () => {
    // The hole this closes: before, any holder of the shared token could act
    // on any treasury.
    vi.mocked(mayQueueForTreasury).mockResolvedValue(false)

    await expect(
      requireTreasuryAccess(request({ cookie: sessionCookie() }), SMART)
    ).rejects.toThrow(/Unauthorized/)
  })

  it('refuses a revoked wallet session without consulting the chain', async () => {
    const cookie = sessionCookie()
    await revokeRelayerSessions(request({ cookie }))
    vi.mocked(mayQueueForTreasury).mockResolvedValue(true)

    await expect(
      requireTreasuryAccess(request({ cookie }), SMART)
    ).rejects.toThrow('Unauthorized relayer request.')
    expect(mayQueueForTreasury).not.toHaveBeenCalled()
  })

  it('refuses a request with no credentials at all', async () => {
    await expect(requireTreasuryAccess(request(), SMART)).rejects.toThrow(
      /Unauthorized/
    )
  })
})

describe('revokeRelayerSessions', () => {
  it('ends every session of the address: a cookie minted before is refused after', async () => {
    const cookie = sessionCookie()
    const copy = sessionCookie()
    expect(await revokeRelayerSessions(request({ cookie }))).toBe(true)
    expect(await readRelayerSessionSubject(request({ cookie }))).toBeNull()
    // A copy taken from the browser before the sign-out, too.
    expect(
      await readRelayerSessionSubject(request({ cookie: copy }))
    ).toBeNull()
  })

  it('lets the address sign in again at the next epoch', async () => {
    await revokeRelayerSessions(request({ cookie: sessionCookie() }))
    const fresh = sessionCookie(SIGNER, undefined, 1)
    expect(await readRelayerSessionSubject(request({ cookie: fresh }))).toBe(
      SIGNER
    )
  })

  it('leaves the other addresses signed in', async () => {
    const other = 'GDU3LDGZOCJIB6MIKQWK5AICFFEWVC2FJ2BDEVXG37XXSKWIZ7OXVCAS'
    await revokeRelayerSessions(request({ cookie: sessionCookie() }))
    expect(
      await readRelayerSessionSubject(request({ cookie: sessionCookie(other) }))
    ).toBe(other)
  })

  it('does nothing with a revoked cookie: it cannot sign the address out again', async () => {
    const revoked = sessionCookie()
    await revokeRelayerSessions(request({ cookie: revoked }))
    const fresh = sessionCookie(SIGNER, undefined, 1)
    expect(await revokeRelayerSessions(request({ cookie: revoked }))).toBe(
      false
    )
    expect(await readRelayerSessionSubject(request({ cookie: fresh }))).toBe(
      SIGNER
    )
  })

  it('does nothing without a cookie this server minted', async () => {
    const forged = `${RELAYER_SESSION_COOKIE}=${SIGNER}.0.9999999999.${'ab'.repeat(32)}`
    expect(await revokeRelayerSessions(request({ cookie: forged }))).toBe(false)
    expect(await revokeRelayerSessions(request())).toBe(false)
    expect(await harness.db.select().from(sessionEpochs)).toEqual([])
  })

  it('throws when the epoch cannot be written, so the caller does not report a revocation', async () => {
    const cookie = sessionCookie()
    harness.unreachable = true
    await expect(revokeRelayerSessions(request({ cookie }))).rejects.toThrow(
      'connection reset'
    )
  })
})

describe('session epochs on a database without migration 0003', () => {
  let legacy: Database
  let closeLegacy: () => Promise<void>
  beforeAll(async () => {
    const { db, client } = await createTestDatabase({
      through: '0002_special_mentor',
    })
    legacy = db
    closeLegacy = () => client.close()
  })
  afterAll(async () => {
    await closeLegacy()
  })

  it('opens no session: a cookie that could not be revoked is not accepted', async () => {
    const cookie = sessionCookie()
    const current = harness.db
    harness.db = legacy
    try {
      expect(await readRelayerSessionSubject(request({ cookie }))).toBeNull()
    } finally {
      harness.db = current
    }
  })
})
