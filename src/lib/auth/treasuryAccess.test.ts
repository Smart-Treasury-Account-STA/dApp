import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ContextRule } from '@/types'

const SMART = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const ADAPTER = 'CBRYGIR3ORDW5LE6J7AVPSKRNTMRUYHD6FVPHQMJGPQLQ5FQUZ2U6GFH'
const OWNER = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const CO_SIGNER = 'GDU3LDGZOCJIB6MIKQWK5AICFFEWVC2FJ2BDEVXG37XXSKWIZ7OXVCAS'
const STRANGER = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'

const loadContextRulesMock = vi.hoisted(() => vi.fn())
const getLatestLedgerMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/stellarClient', () => ({
  loadContextRules: loadContextRulesMock,
  getLatestLedger: getLatestLedgerMock,
}))
vi.mock('@/config', () => ({
  STELLAR_CONFIG: {
    defaultDestination: STRANGER,
    contracts: { smartAccount: SMART },
  },
}))

const { loadTreasurySigners } = await import('@/lib/auth/treasuryAccess')

function rule(overrides: Partial<ContextRule>): ContextRule {
  const signerAddresses = overrides.signerAddresses ?? [OWNER]
  return {
    id: 0,
    name: 'root',
    contextType: 'Default',
    signerCount: 1,
    signerAddresses,
    signers: signerAddresses.map((address) => ({
      kind: 'delegated' as const,
      address,
    })),
    policyCount: 0,
    ...overrides,
  }
}

const contracts = { smartAccount: SMART } as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe('loadTreasurySigners', () => {
  it('collects the signers of a Default rule', async () => {
    loadContextRulesMock.mockResolvedValue([
      rule({ signerAddresses: [OWNER, CO_SIGNER] }),
    ])
    const signers = await loadTreasurySigners(contracts)
    expect([...signers].sort()).toEqual([OWNER, CO_SIGNER].sort())
  })

  it('counts a rule scoped to this smart_account', async () => {
    loadContextRulesMock.mockResolvedValue([
      rule({
        id: 1,
        contextType: `CallContract,${SMART}`,
        signerAddresses: [CO_SIGNER],
      }),
    ])
    expect((await loadTreasurySigners(contracts)).has(CO_SIGNER)).toBe(true)
  })

  it('skips a rule scoped to some other contract', async () => {
    // A signer on the transfer adapter's rule cannot authorize
    // create_scheduled_payment, so they cannot queue one either.
    loadContextRulesMock.mockResolvedValue([
      rule({
        id: 1,
        contextType: `CallContract,${ADAPTER}`,
        signerAddresses: [STRANGER],
      }),
    ])
    expect((await loadTreasurySigners(contracts)).has(STRANGER)).toBe(false)
  })

  it('skips an expired rule', async () => {
    loadContextRulesMock.mockResolvedValue([
      rule({ signerAddresses: [CO_SIGNER], validUntil: 1_000 }),
    ])
    expect((await loadTreasurySigners(contracts, 2_000)).size).toBe(0)
  })

  it('keeps a rule that has not expired yet', async () => {
    loadContextRulesMock.mockResolvedValue([
      rule({ signerAddresses: [CO_SIGNER], validUntil: 5_000 }),
    ])
    expect((await loadTreasurySigners(contracts, 2_000)).has(CO_SIGNER)).toBe(
      true
    )
  })

  // `valid_until` is a ledger sequence (OZ stellar-accounts storage.rs), and
  // get_validated_context_by_id rejects a rule only once
  // `valid_until < ledger.sequence()`. Mainnet ledgers are around 65 million;
  // Unix seconds are around 1.7 billion, so comparing against the clock read
  // every live rule as long expired.
  const LEDGER = 65_000_000

  it('compares valid_until with the current ledger read from the network', async () => {
    getLatestLedgerMock.mockResolvedValue(LEDGER)
    loadContextRulesMock.mockResolvedValue([
      rule({ signerAddresses: [CO_SIGNER], validUntil: LEDGER + 100 }),
    ])
    expect((await loadTreasurySigners(contracts)).has(CO_SIGNER)).toBe(true)
  })

  it('drops a rule whose last valid ledger is already behind', async () => {
    getLatestLedgerMock.mockResolvedValue(LEDGER)
    loadContextRulesMock.mockResolvedValue([
      rule({ signerAddresses: [CO_SIGNER], validUntil: LEDGER - 1 }),
    ])
    expect((await loadTreasurySigners(contracts)).size).toBe(0)
  })

  it('keeps a rule on its last valid ledger, as the contract does', async () => {
    getLatestLedgerMock.mockResolvedValue(LEDGER)
    loadContextRulesMock.mockResolvedValue([
      rule({ signerAddresses: [CO_SIGNER], validUntil: LEDGER }),
    ])
    expect((await loadTreasurySigners(contracts)).has(CO_SIGNER)).toBe(true)
  })

  it('does not read the ledger when no rule carries an expiry', async () => {
    loadContextRulesMock.mockResolvedValue([rule({})])
    await loadTreasurySigners(contracts)
    expect(getLatestLedgerMock).not.toHaveBeenCalled()
  })

  it('returns an empty set rather than everyone when there are no rules', async () => {
    loadContextRulesMock.mockResolvedValue([])
    expect((await loadTreasurySigners(contracts)).size).toBe(0)
  })
})
