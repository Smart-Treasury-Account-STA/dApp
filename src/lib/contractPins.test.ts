import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  EXPECTED_FACTORY,
  EXPECTED_WASM_HASHES,
  TREASURY_ROLES,
  currentNetwork,
} from '@/lib/contractPins'

const MAINNET = 'Public Global Stellar Network ; September 2015'
const TESTNET = 'Test SDF Network ; September 2015'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('currentNetwork', () => {
  it('reads mainnet from the public network passphrase', () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', MAINNET)
    expect(currentNetwork()).toBe('mainnet')
  })

  it('reads testnet from the test network passphrase', () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', TESTNET)
    expect(currentNetwork()).toBe('testnet')
  })

  it('never treats an unknown passphrase as mainnet', () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', 'Standalone Network')
    expect(currentNetwork()).toBe('testnet')
  })
})

describe('pinned hashes', () => {
  it('pins exactly the six published mainnet hashes (MAINNET_DEPLOYMENT.md §3)', () => {
    expect(EXPECTED_WASM_HASHES.mainnet).toEqual({
      smartAccount: [
        '886bcd312f3cf973a8a037479ebf9febe57139e63f109947acce20bd835f3a76',
      ],
      policyEngine: [
        'f05348d6cbe90796c2b89296697f340d2fba6a1b070f3830f17edf32c2cb8eb8',
      ],
      intentRegistry: [
        '43567e68bc87211cbdcd08a13e8a6de094ed978261b59b07d942a831ce527b70',
      ],
      recoveryManager: [
        '0eb4038ea129be586d5b324c62c672c8203547b61146f17452693e587a9f92d8',
      ],
      transferAdapter: [
        '785870924ad04930512a5494cbf442b159c912a1f233491d1b0f696fe19f4dae',
      ],
      splitAdapter: [
        'e32ad0c7bf83d265848adc2ee4874aa0b3d27fb9b97558c4f8753b40a0ba329b',
      ],
    })
  })

  it('pins the published mainnet factory (MAINNET_DEPLOYMENT.md §4)', () => {
    expect(EXPECTED_FACTORY.mainnet.id).toBe(
      'CCFIPN4TIF5XOJ7SZCQNET7YSXUXS7ERLJHX3JHNVZPTJTFI4HTKQAAV'
    )
  })

  it.each(['mainnet', 'testnet'] as const)(
    'stores every %s hash as 64 lowercase hex characters',
    (network) => {
      for (const role of TREASURY_ROLES) {
        for (const hash of EXPECTED_WASM_HASHES[network][role]) {
          expect(hash).toMatch(/^[0-9a-f]{64}$/)
        }
        expect(EXPECTED_FACTORY[network].wasmHashes[role]).toMatch(
          /^[0-9a-f]{64}$/
        )
      }
    }
  )

  it.each(['mainnet', 'testnet'] as const)(
    "accepts whatever the %s factory deploys, so a fresh deploy can't fail its own check",
    (network) => {
      for (const role of TREASURY_ROLES) {
        expect(EXPECTED_WASM_HASHES[network][role]).toContain(
          EXPECTED_FACTORY[network].wasmHashes[role]
        )
      }
    }
  )

  it('stays loadable by plain Node, which the read-only verification script relies on', () => {
    const modulePath = fileURLToPath(
      new URL('./contractPins.ts', import.meta.url)
    )
    const output = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const m = await import(${JSON.stringify(modulePath)}); console.log(m.EXPECTED_FACTORY.mainnet.id)`,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
    expect(output.trim()).toBe(EXPECTED_FACTORY.mainnet.id)
  })
})
