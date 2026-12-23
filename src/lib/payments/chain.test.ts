import { Account, Address, Keypair, xdr } from '@stellar/stellar-sdk'
import { readScheduledIntent } from 'sta-sdk'
import type { ScheduledIntent } from 'sta-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ContractSet } from '@/lib/env'
import {
  intentLedgerKey,
  readIntent,
  readIntentsLiveUntil,
  sendIntentTtlExtension,
} from '@/lib/payments/chain'

vi.mock('sta-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('sta-sdk')>()),
  inclusionFee: vi.fn(async () => '100'),
  isNonceUsed: vi.fn(),
  readScheduledIntent: vi.fn(),
}))
const readScheduledIntentMock = vi.mocked(readScheduledIntent)

// The RPC server chain.ts builds, at its boundary.
const rpcServer = vi.hoisted(() => ({
  getAccount: vi.fn(),
  getLedgerEntries: vi.fn(),
  getTransaction: vi.fn(),
  prepareTransaction: vi.fn(),
  sendTransaction: vi.fn(),
}))
vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>()
  return {
    ...actual,
    rpc: {
      ...actual.rpc,
      Server: vi.fn(function () {
        return rpcServer
      }),
    },
  }
})

const CONTRACTS = {
  smartAccount: 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ',
  policyEngine: 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ',
  intentRegistry: 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ',
  recoveryManager: 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ',
  transferAdapter: 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ',
  splitAdapter: 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ',
  defaultAsset: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
} satisfies ContractSet
const SOURCE = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const INTENT = 'ab'.repeat(32)
const ON_CHAIN: ScheduledIntent = {
  intent_id: Buffer.from(INTENT, 'hex'),
  asset: CONTRACTS.defaultAsset,
  destination: SOURCE,
  amount: 10n,
  start_ledger: 1,
  end_ledger: 2,
  interval_ledgers: 0,
  max_executions: 1,
  execution_count: 0,
  policy_version: 1,
  adapter: CONTRACTS.transferAdapter,
  cancelled: false,
}

beforeEach(() => {
  readScheduledIntentMock.mockReset()
})

describe('readIntent', () => {
  it('reads the intent by its 32 bytes', async () => {
    readScheduledIntentMock.mockResolvedValue(ON_CHAIN)
    await expect(readIntent(CONTRACTS, SOURCE, INTENT)).resolves.toEqual({
      found: true,
      intent: ON_CHAIN,
    })
    expect(readScheduledIntentMock.mock.calls[0][2]).toEqual(
      Buffer.from(INTENT, 'hex')
    )
  })

  it("reads the registry's IntentNotFound as no such intent", async () => {
    // What a testnet read of an unknown id threw, 2026-12-21.
    readScheduledIntentMock.mockRejectedValue(
      new Error('HostError: Error(Contract, #3003)')
    )
    await expect(readIntent(CONTRACTS, SOURCE, INTENT)).resolves.toEqual({
      found: false,
    })
  })

  it('lets any other failure through: an RPC error is not "never created"', async () => {
    readScheduledIntentMock.mockRejectedValue(new Error('fetch failed'))
    await expect(readIntent(CONTRACTS, SOURCE, INTENT)).rejects.toThrow(
      'fetch failed'
    )
  })
})

describe('intentLedgerKey', () => {
  it("names the registry's persistent DataKey::Intent(intent_id) entry", () => {
    const data = intentLedgerKey(
      CONTRACTS.intentRegistry,
      INTENT
    ).contractData()
    expect(Address.fromScAddress(data.contract()).toString()).toBe(
      CONTRACTS.intentRegistry
    )
    expect(data.durability()).toBe(xdr.ContractDataDurability.persistent())
    expect(data.key().toXDR('base64')).toBe(
      xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Intent'),
        xdr.ScVal.scvBytes(Buffer.from(INTENT, 'hex')),
      ]).toXDR('base64')
    )
  })
})

describe('sendIntentTtlExtension', () => {
  const executor = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3))
  const HASH = 'c'.repeat(64)

  beforeEach(() => {
    for (const method of Object.values(rpcServer)) method.mockReset()
    rpcServer.getAccount.mockResolvedValue(
      new Account(executor.publicKey(), '10')
    )
    rpcServer.prepareTransaction.mockImplementation(async (tx) => tx)
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function send() {
    const outcome = sendIntentTtlExtension(CONTRACTS, INTENT, executor).then(
      (hash) => ({ hash }),
      (error: Error) => ({ error: error.message })
    )
    await vi.advanceTimersByTimeAsync(60_000)
    return outcome
  }

  it('returns once the extension is included, so the next one reads the new sequence', async () => {
    rpcServer.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: HASH,
    })
    rpcServer.getTransaction
      .mockResolvedValueOnce({ status: 'NOT_FOUND' })
      .mockResolvedValueOnce({ status: 'SUCCESS' })
    expect(await send()).toEqual({ hash: HASH })
    expect(rpcServer.getTransaction).toHaveBeenCalledTimes(2)
  })

  it.each(['TRY_AGAIN_LATER', 'DUPLICATE', 'ERROR'])(
    'does not count an extension the RPC answered %s',
    async (status) => {
      rpcServer.sendTransaction.mockResolvedValue({ status, hash: HASH })
      expect(await send()).toEqual({
        error: `The RPC did not take the TTL extension (${status}).`,
      })
      expect(rpcServer.getTransaction).not.toHaveBeenCalled()
    }
  )

  it('does not count an extension refused on chain', async () => {
    rpcServer.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: HASH,
    })
    rpcServer.getTransaction.mockResolvedValue({ status: 'FAILED' })
    expect(await send()).toEqual({
      error: 'The TTL extension failed on chain.',
    })
  })

  it('does not count an extension never included before it expired', async () => {
    rpcServer.sendTransaction.mockResolvedValue({
      status: 'PENDING',
      hash: HASH,
    })
    rpcServer.getTransaction.mockResolvedValue({ status: 'NOT_FOUND' })
    expect(await send()).toEqual({
      error: 'The TTL extension was not included before it expired.',
    })
  })
})

describe('readIntentsLiveUntil', () => {
  const OTHER = 'cd'.repeat(32)

  beforeEach(() => {
    rpcServer.getLedgerEntries.mockReset()
  })

  it('reads every key in one call and tells a missing entry from a live one', async () => {
    rpcServer.getLedgerEntries.mockImplementation(async (...keys) => ({
      // The RPC omits entries it does not have.
      entries: [{ key: keys[1], liveUntilLedgerSeq: 9_000 }],
      latestLedger: 100,
    }))
    const read = await readIntentsLiveUntil([
      { intentRegistryId: CONTRACTS.intentRegistry, intentId: INTENT },
      { intentRegistryId: CONTRACTS.intentRegistry, intentId: OTHER },
    ])
    expect(rpcServer.getLedgerEntries).toHaveBeenCalledTimes(1)
    expect(read).toEqual([null, 9_000])
  })

  it('splits more than 100 keys over several calls', async () => {
    rpcServer.getLedgerEntries.mockResolvedValue({
      entries: [],
      latestLedger: 1,
    })
    await readIntentsLiveUntil(
      Array.from({ length: 150 }, () => ({
        intentRegistryId: CONTRACTS.intentRegistry,
        intentId: INTENT,
      }))
    )
    expect(
      rpcServer.getLedgerEntries.mock.calls.map((call) => call.length)
    ).toEqual([100, 50])
  })
})
