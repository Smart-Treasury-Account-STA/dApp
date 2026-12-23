import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  closeRelayerSession,
  ensureRelayerSession,
  fetchRelayerSessionState,
  openWalletRelayerSession,
  probeRelayerSession,
} from '@/features/treasury/relayer-client'

vi.mock('@/lib/basePath', () => ({ apiUrl: (path: string) => path }))

const ADDRESS = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const OTHER_ADDRESS = 'GDU3LDGZOCJIB6MIKQWK5AICFFEWVC2FJ2BDEVXG37XXSKWIZ7OXVCAS'

function json(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response
}

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('openWalletRelayerSession', () => {
  it('signs the message the server issued, and sends it back with its MAC', async () => {
    const message = `example.test wants you to sign in to Smart Treasury with your Stellar account:\n${ADDRESS}`
    fetchMock
      .mockResolvedValueOnce(json({ challenge: message, mac: 'ab12' }))
      .mockResolvedValueOnce(json({ ok: true }))
    const sign = vi.fn(async () => 'c2lnbmF0dXJl')

    await openWalletRelayerSession(ADDRESS, sign)

    // Only the text the person is shown is signed; the MAC rides alongside.
    expect(sign).toHaveBeenCalledWith(message)
    const [, init] = fetchMock.mock.calls[1]
    expect(JSON.parse(init.body)).toEqual({
      challenge: message,
      mac: 'ab12',
      signedMessage: 'c2lnbmF0dXJl',
    })
  })

  it("refuses with the server's words when no session could be opened", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ challenge: 'sign me', mac: 'ab12' }))
      .mockResolvedValueOnce(
        json({ error: 'Could not open a session. Try again.' }, false)
      )

    await expect(
      openWalletRelayerSession(ADDRESS, async () => 'c2lnbmF0dXJl')
    ).rejects.toThrow(new Error('Could not open a session. Try again.'))
  })

  it('never asks the wallet to sign when the challenge was refused', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'nope' }, false))
    const sign = vi.fn()

    await expect(openWalletRelayerSession(ADDRESS, sign)).rejects.toThrow(
      /nope/
    )
    expect(sign).not.toHaveBeenCalled()
  })

  it("reports a rejected signature with the server's reason, not success", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ challenge: 'ch' }))
      .mockResolvedValueOnce(json({ error: 'Invalid credentials.' }, false))

    await expect(
      openWalletRelayerSession(ADDRESS, async () => 'sig')
    ).rejects.toThrow('Invalid credentials.')
  })

  it('falls back to a generic message when the rejection carries no body', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ challenge: 'ch' }))
      .mockResolvedValueOnce(
        new Response('', {
          status: 502,
          headers: { 'content-type': 'text/plain' },
        })
      )

    await expect(
      openWalletRelayerSession(ADDRESS, async () => 'sig')
    ).rejects.toThrow(/signature was not accepted/)
  })
})

describe('ensureRelayerSession', () => {
  it('does not prompt the wallet when its own session is already open', async () => {
    // A wallet returning inside its session must not be asked to sign again
    // on every queue.
    fetchMock.mockResolvedValueOnce(json({ active: true, subject: ADDRESS }))
    const sign = vi.fn()

    const state = await ensureRelayerSession(ADDRESS, sign)

    expect(sign).not.toHaveBeenCalled()
    expect(state.subject).toBe(ADDRESS)
  })

  it('prompts the wallet when the open session belongs to another address', async () => {
    // Seen on mainnet: the previous wallet's cookie was still live after the
    // connected wallet changed, and a queue went through under it without a
    // signature. A session is proof for one address only.
    fetchMock
      .mockResolvedValueOnce(json({ active: true, subject: OTHER_ADDRESS }))
      .mockResolvedValueOnce(json({ challenge: 'ch' }))
      .mockResolvedValueOnce(json({ ok: true }))
      .mockResolvedValueOnce(json({ active: true, subject: ADDRESS }))
    const sign = vi.fn(async () => 'sig')

    const state = await ensureRelayerSession(ADDRESS, sign)

    expect(sign).toHaveBeenCalledTimes(1)
    expect(sign).toHaveBeenCalledWith('ch')
    expect(state.subject).toBe(ADDRESS)
  })

  it('opens one, once, when there is no session', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ active: false, subject: null }))
      .mockResolvedValueOnce(json({ challenge: 'ch' }))
      .mockResolvedValueOnce(json({ ok: true }))
      .mockResolvedValueOnce(json({ active: true, subject: ADDRESS }))
    const sign = vi.fn(async () => 'sig')

    const state = await ensureRelayerSession(ADDRESS, sign)

    expect(sign).toHaveBeenCalledTimes(1)
    expect(state.subject).toBe(ADDRESS)
  })

  it('reports no session rather than throwing when the probe cannot reach the server', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    fetchMock.mockResolvedValueOnce(json({ error: 'x' }, false))

    await expect(
      ensureRelayerSession(ADDRESS, async () => 'sig')
    ).rejects.toThrow(/Could not start wallet authentication|x/)
  })
})

describe('closeRelayerSession', () => {
  it('asks the server to clear the session cookie', async () => {
    fetchMock.mockResolvedValueOnce(json({ ok: true }))

    await closeRelayerSession()

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/relayer/session')
    expect(init).toMatchObject({ method: 'DELETE', credentials: 'same-origin' })
  })

  it('resolves with nothing to tell once the session is revoked', async () => {
    fetchMock.mockResolvedValueOnce(json({ ok: true }))

    await expect(closeRelayerSession()).resolves.toBeNull()
  })

  it("resolves with the server's words when other copies stay valid", async () => {
    const message =
      'Signed out in this browser, but other copies of this session could not be revoked. Sign in and out again to retry.'
    fetchMock.mockResolvedValueOnce(json({ error: message }, false))

    await expect(closeRelayerSession()).resolves.toBe(message)
  })

  it('resolves with a warning when the server cannot be reached', async () => {
    // Disconnecting the wallet must never wait on, or fail with, sign-out;
    // but the session was not touched, so the person must know.
    fetchMock.mockRejectedValueOnce(new Error('offline'))

    await expect(closeRelayerSession()).resolves.toBe(
      'Could not reach the server: this session may still be active. Disconnect again to end it.'
    )
  })

  it('resolves with a warning when a refusal says nothing', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => {
        throw new SyntaxError('Unexpected token <')
      },
    } as unknown as Response)

    await expect(closeRelayerSession()).resolves.toBe(
      'Could not reach the server: this session may still be active. Disconnect again to end it.'
    )
  })
})

describe('probeRelayerSession', () => {
  it('reads available from the server', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ active: true, subject: ADDRESS, available: true })
    )
    expect(await probeRelayerSession()).toEqual({
      active: true,
      subject: ADDRESS,
      available: true,
    })
  })

  it('treats a missing available as false', async () => {
    fetchMock.mockResolvedValueOnce(json({ active: false, subject: null }))
    expect((await probeRelayerSession()).available).toBe(false)
  })

  it('gives available false on a failed response and on a network error', async () => {
    fetchMock.mockResolvedValueOnce(json({}, false))
    expect(await probeRelayerSession()).toEqual({
      active: false,
      subject: null,
      available: false,
    })
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    expect((await probeRelayerSession()).available).toBe(false)
  })
})

describe('fetchRelayerSessionState', () => {
  it('parses a 200 as the server states it', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ active: true, subject: ADDRESS, available: true })
    )
    expect(await fetchRelayerSessionState()).toEqual({
      active: true,
      subject: ADDRESS,
      available: true,
    })
    fetchMock.mockResolvedValueOnce(json({ active: false, available: false }))
    expect(await fetchRelayerSessionState()).toEqual({
      active: false,
      subject: null,
      available: false,
    })
  })

  it('throws on a non-ok response instead of answering "not available"', async () => {
    fetchMock.mockResolvedValueOnce(json({}, false))
    await expect(fetchRelayerSessionState()).rejects.toThrow(/sign-in/)
  })

  it('throws on a transport failure', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('network'))
    await expect(fetchRelayerSessionState()).rejects.toThrow(/network/)
  })
})
