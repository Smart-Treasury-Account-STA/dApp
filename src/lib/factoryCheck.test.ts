import { Buffer } from 'buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EXPECTED_FACTORY, TREASURY_ROLES } from '@/lib/contractPins'
import type { TreasuryRole } from '@/lib/contractPins'
import { assertFactoryUnchanged } from '@/lib/factoryCheck'

const readFactoryWasmHashes = vi.hoisted(() => vi.fn())
vi.mock('sta-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('sta-sdk')>()),
  readFactoryWasmHashes,
}))

const MAINNET = 'Public Global Stellar Network ; September 2015'
const WALLET = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const STOPPED = 'Factory code changed since publication — deployment stopped.'

const SNAKE: Record<TreasuryRole, string> = {
  smartAccount: 'smart_account',
  policyEngine: 'policy_engine',
  intentRegistry: 'intent_registry',
  recoveryManager: 'recovery_manager',
  transferAdapter: 'transfer_adapter',
  splitAdapter: 'split_adapter',
}

/** `get_wasm_hashes` as the SDK decodes it: snake_case fields of Buffers. */
function factoryHashes(
  network: 'mainnet' | 'testnet',
  overrides: Partial<Record<TreasuryRole, string>> = {}
) {
  return Object.fromEntries(
    TREASURY_ROLES.map((role) => [
      SNAKE[role],
      Buffer.from(
        overrides[role] ?? EXPECTED_FACTORY[network].wasmHashes[role],
        'hex'
      ),
    ])
  )
}

beforeEach(() => {
  readFactoryWasmHashes.mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('assertFactoryUnchanged', () => {
  it('passes for the pinned factory still handing out the pinned hashes', async () => {
    readFactoryWasmHashes.mockResolvedValue(factoryHashes('testnet'))

    await expect(
      assertFactoryUnchanged(EXPECTED_FACTORY.testnet.id, WALLET)
    ).resolves.toBeUndefined()

    const [net, source] = readFactoryWasmHashes.mock.calls[0]
    expect(net.contracts.accountFactory).toBe(EXPECTED_FACTORY.testnet.id)
    expect(source).toBe(WALLET)
  })

  it('stops a deploy through any factory other than the pinned one, before reading it', async () => {
    const elsewhere = 'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS'

    await expect(assertFactoryUnchanged(elsewhere, WALLET)).rejects.toThrow(
      STOPPED
    )
    expect(readFactoryWasmHashes).not.toHaveBeenCalled()
  })

  it('stops a deploy when the factory was repointed at other code, naming the role', async () => {
    readFactoryWasmHashes.mockResolvedValue(
      factoryHashes('testnet', { smartAccount: 'ee'.repeat(32) })
    )

    const failure = assertFactoryUnchanged(EXPECTED_FACTORY.testnet.id, WALLET)

    await expect(failure).rejects.toThrow(STOPPED)
    await expect(failure).rejects.toThrow(/smart_account/)
  })

  it('holds mainnet to the mainnet factory id', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', MAINNET)
    readFactoryWasmHashes.mockResolvedValue(factoryHashes('mainnet'))

    await expect(
      assertFactoryUnchanged(EXPECTED_FACTORY.testnet.id, WALLET)
    ).rejects.toThrow(STOPPED)
    await expect(
      assertFactoryUnchanged(EXPECTED_FACTORY.mainnet.id, WALLET)
    ).resolves.toBeUndefined()
  })
})
