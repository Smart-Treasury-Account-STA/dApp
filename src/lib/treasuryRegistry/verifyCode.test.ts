import { Address, xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TreasuryRole } from '@/lib/contractPins'
import {
  TreasuryCodeError,
  readExecutableHashes,
  verifyTreasuryCode,
} from '@/lib/treasuryRegistry/verifyCode'

const getLedgerEntries = vi.hoisted(() => vi.fn())
vi.mock('@/lib/stellarClient', () => ({
  getServer: () => ({ getLedgerEntries }),
}))

const MAINNET = 'Public Global Stellar Network ; September 2015'
const TESTNET = 'Test SDF Network ; September 2015'

/** The mainnet example treasury, as the survey read it on 2026-12-01. */
const LINKS: Record<TreasuryRole, string> = {
  smartAccount: 'CDTE6DBMGFPTLBLPS7O32FMZGEKUM6KAW7GPACSI6RPY73DDFJIBVL7W',
  policyEngine: 'CAMM3LIYYW57HU2YF3FEQS5ARYN7ZILF4ETFHTBYHUBNU4SF6MHIOORM',
  intentRegistry: 'CDCTQSJEGOVTD63M34VSUYKIX6KMZL53P646G4QCER75Q4V4EKWRL3F6',
  recoveryManager: 'CB6SOTBREWNAYNUYKIXTNTAYDKBOBIH4MUDRU36X326NVYQDBCMIKIBP',
  transferAdapter: 'CAJYFE76XIRQVEUPI6O3JMH2LZCS3VXHYEF3VO3L5FID4ACNPBK4HVOC',
  splitAdapter: 'CDZMKHLBRLEHES62KSQE6UJBHV4H2VHJ6K2D6I6K66NJBMROSRLPOLC7',
}

const PUBLISHED: Record<TreasuryRole, string> = {
  smartAccount:
    '886bcd312f3cf973a8a037479ebf9febe57139e63f109947acce20bd835f3a76',
  policyEngine:
    'f05348d6cbe90796c2b89296697f340d2fba6a1b070f3830f17edf32c2cb8eb8',
  intentRegistry:
    '43567e68bc87211cbdcd08a13e8a6de094ed978261b59b07d942a831ce527b70',
  recoveryManager:
    '0eb4038ea129be586d5b324c62c672c8203547b61146f17452693e587a9f92d8',
  transferAdapter:
    '785870924ad04930512a5494cbf442b159c912a1f233491d1b0f696fe19f4dae',
  splitAdapter:
    'e32ad0c7bf83d265848adc2ee4874aa0b3d27fb9b97558c4f8753b40a0ba329b',
}

/** Pre-§13.1 testnet smart_account (TESTNET_FACTORY_DEPLOYMENT.md §2),
 * still live at CDD2WLAD... on testnet. */
const TESTNET_LEGACY_SMART_ACCOUNT =
  'd39eb5bdb86b78dfcfd23682f50740615555b042c0c6f34a19fb2e830c5fb03c'

const LATEST_LEDGER = 65_772_000

type Executable = { wasm: string } | 'stellar-asset'

/** A contract instance ledger entry exactly as `getLedgerEntries` parses
 * one: real XDR, so the decoding under test is the production decoding. */
function instanceEntry(
  contractId: string,
  executable: Executable,
  liveUntilLedgerSeq = LATEST_LEDGER + 500_000
) {
  const contractExecutable =
    executable === 'stellar-asset'
      ? xdr.ContractExecutable.contractExecutableStellarAsset()
      : xdr.ContractExecutable.contractExecutableWasm(
          Buffer.from(executable.wasm, 'hex')
        )
  const val = xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: contractExecutable,
          storage: [],
        })
      ),
    })
  )
  return { key: undefined, val, liveUntilLedgerSeq, lastModifiedLedgerSeq: 1 }
}

/** Answers `getLedgerEntries` with one instance per role, overridable. */
function chainWith(
  overrides: Partial<Record<TreasuryRole, Executable | null>> = {}
) {
  const entries = (Object.keys(LINKS) as TreasuryRole[]).flatMap((role) => {
    const executable =
      role in overrides ? overrides[role] : { wasm: PUBLISHED[role] }
    return executable ? [instanceEntry(LINKS[role], executable)] : []
  })
  getLedgerEntries.mockResolvedValue({ entries, latestLedger: LATEST_LEDGER })
}

beforeEach(() => {
  getLedgerEntries.mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('readExecutableHashes', () => {
  it('reads every instance in a single getLedgerEntries call', async () => {
    chainWith()

    const hashes = await readExecutableHashes(Object.values(LINKS))

    expect(getLedgerEntries).toHaveBeenCalledTimes(1)
    expect(getLedgerEntries.mock.calls[0]).toHaveLength(6)
    expect(hashes.get(LINKS.smartAccount)).toBe(PUBLISHED.smartAccount)
    expect(hashes.get(LINKS.splitAdapter)).toBe(PUBLISHED.splitAdapter)
  })

  it('maps an id with no instance on chain to null', async () => {
    chainWith({ recoveryManager: null })

    const hashes = await readExecutableHashes(Object.values(LINKS))

    expect(hashes.get(LINKS.recoveryManager)).toBeNull()
  })

  // What the RPC actually returned for every testnet treasury instance on
  // 2026-12-01: the full entry, with `liveUntilLedgerSeq: 0`. The code at a
  // contract id cannot change, so its hash is still the truth; an expired
  // TTL must not turn a genuine treasury into a "missing" one.
  it.each([
    ['no TTL reported (0)', 0],
    ['a TTL already behind the ledger', LATEST_LEDGER - 1],
  ])(
    'still reads the hash of an instance with %s',
    async (_label, liveUntilLedgerSeq) => {
      getLedgerEntries.mockResolvedValue({
        entries: [
          instanceEntry(
            LINKS.smartAccount,
            { wasm: PUBLISHED.smartAccount },
            liveUntilLedgerSeq
          ),
        ],
        latestLedger: LATEST_LEDGER,
      })

      const hashes = await readExecutableHashes([LINKS.smartAccount])

      expect(hashes.get(LINKS.smartAccount)).toBe(PUBLISHED.smartAccount)
    }
  )

  it('reports a non-WASM executable as something no pin can equal', async () => {
    chainWith({ policyEngine: 'stellar-asset' })

    const hashes = await readExecutableHashes(Object.values(LINKS))

    expect(hashes.get(LINKS.policyEngine)).not.toBeNull()
    expect(hashes.get(LINKS.policyEngine)).not.toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('verifyTreasuryCode', () => {
  it('accepts the six published mainnet hashes', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', MAINNET)
    chainWith()

    await expect(verifyTreasuryCode(LINKS)).resolves.toBeUndefined()
  })

  it('rejects one swapped hash and names the role', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', MAINNET)
    chainWith({ policyEngine: { wasm: 'ab'.repeat(32) } })

    const failure = verifyTreasuryCode(LINKS)

    await expect(failure).rejects.toBeInstanceOf(TreasuryCodeError)
    await expect(failure).rejects.toThrow(/policy engine/i)
    await expect(failure).rejects.toMatchObject({
      mismatched: ['policyEngine'],
      missing: [],
    })
  })

  it('rejects a fake smart_account even when every linked contract is genuine', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', MAINNET)
    chainWith({ smartAccount: { wasm: 'cd'.repeat(32) } })

    await expect(verifyTreasuryCode(LINKS)).rejects.toMatchObject({
      mismatched: ['smartAccount'],
    })
  })

  it('rejects a missing instance, reported apart from a mismatch', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', MAINNET)
    chainWith({ transferAdapter: null })

    const failure = verifyTreasuryCode(LINKS)

    await expect(failure).rejects.toMatchObject({
      mismatched: [],
      missing: ['transferAdapter'],
    })
    await expect(failure).rejects.toThrow(/transfer adapter/i)
  })

  it('rejects a non-WASM executable as a mismatch', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', MAINNET)
    chainWith({ splitAdapter: 'stellar-asset' })

    await expect(verifyTreasuryCode(LINKS)).rejects.toMatchObject({
      mismatched: ['splitAdapter'],
    })
  })

  it('testnet accepts any hash in its list', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', TESTNET)
    chainWith({ smartAccount: { wasm: TESTNET_LEGACY_SMART_ACCOUNT } })

    await expect(verifyTreasuryCode(LINKS)).resolves.toBeUndefined()
  })

  it('mainnet does not accept a testnet-only hash', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', MAINNET)
    chainWith({ smartAccount: { wasm: TESTNET_LEGACY_SMART_ACCOUNT } })

    await expect(verifyTreasuryCode(LINKS)).rejects.toMatchObject({
      mismatched: ['smartAccount'],
    })
  })

  it('lets an RPC failure through as-is, not as a code verdict', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE', MAINNET)
    getLedgerEntries.mockRejectedValue(new Error('rpc down'))

    const failure = verifyTreasuryCode(LINKS)

    await expect(failure).rejects.toThrow('rpc down')
    await expect(failure).rejects.not.toBeInstanceOf(TreasuryCodeError)
  })
})
