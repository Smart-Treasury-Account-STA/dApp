import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DeployedCodeMismatchError,
  fetchTreasury,
  registerTreasury,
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
