import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GET } from '@/app/api/relayer/session/route'

const readRelayerSessionSubject = vi.hoisted(() => vi.fn())
vi.mock('@/lib/relayer/auth', () => ({ readRelayerSessionSubject }))

function probe() {
  return GET(new Request('https://app.test/api/relayer/session'))
}

beforeEach(() => {
  readRelayerSessionSubject.mockReturnValue(null)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('GET /api/relayer/session available', () => {
  it('is true when the token and a sign-in host are configured', async () => {
    vi.stubEnv('RELAYER_ADMIN_TOKEN', 'secret')
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('AUTH_ALLOWED_HOSTS', 'app.test')
    expect(await (await probe()).json()).toEqual({
      active: false,
      subject: null,
      available: true,
    })
  })

  it('is false when RELAYER_ADMIN_TOKEN is unset', async () => {
    vi.stubEnv('RELAYER_ADMIN_TOKEN', '')
    vi.stubEnv('AUTH_ALLOWED_HOSTS', 'app.test')
    expect((await (await probe()).json()).available).toBe(false)
  })

  it('is false in production with no AUTH_ALLOWED_HOSTS', async () => {
    vi.stubEnv('RELAYER_ADMIN_TOKEN', 'secret')
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('AUTH_ALLOWED_HOSTS', '')
    expect((await (await probe()).json()).available).toBe(false)
  })
})
