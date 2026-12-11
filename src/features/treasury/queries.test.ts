import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ContractSet } from '@/lib/env'

const loadAssetHoldingMock = vi.hoisted(() => vi.fn())
const loadAssetDecimalsMock = vi.hoisted(() => vi.fn())
const loadAssetSymbolMock = vi.hoisted(() => vi.fn())
const loadAssetRuleMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/stellarClient', () => ({
  loadAssetHolding: loadAssetHoldingMock,
  loadAssetDecimals: loadAssetDecimalsMock,
  loadAssetSymbol: loadAssetSymbolMock,
  loadAssetRule: loadAssetRuleMock,
}))

const {
  assetDecimalsQuery,
  assetHoldingQuery,
  assetRuleQuery,
  assetSymbolQuery,
} = await import('@/features/treasury/queries')

const WALLET = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const SMART = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const DEFAULT_ASSET = 'CCOUVA654JH2V6B7LNTKHJP5DF3QA553RS2IIWXSGPDFH2N3QILIVU5L'
const OTHER_ASSET = 'CBRYGIR3ORDW5LE6J7AVPSKRNTMRUYHD6FVPHQMJGPQLQ5FQUZ2U6GFH'

const contracts = {
  smartAccount: SMART,
  defaultAsset: DEFAULT_ASSET,
} as ContractSet

beforeEach(() => {
  vi.clearAllMocks()
})

describe('assetHoldingQuery', () => {
  it("reads the treasury's holding of the asset it is given, not the default asset", async () => {
    const query = assetHoldingQuery(WALLET, contracts, OTHER_ASSET)

    await query.queryFn()

    expect(loadAssetHoldingMock).toHaveBeenCalledWith(
      WALLET,
      SMART,
      OTHER_ASSET
    )
  })

  it('keys the cache on the asset, so switching assets refetches', () => {
    expect(
      assetHoldingQuery(WALLET, contracts, OTHER_ASSET).queryKey
    ).toContain(OTHER_ASSET)
    expect(
      assetHoldingQuery(WALLET, contracts, DEFAULT_ASSET).queryKey
    ).not.toEqual(assetHoldingQuery(WALLET, contracts, OTHER_ASSET).queryKey)
  })

  it('stays disabled until the asset is a valid contract address', () => {
    // A half-typed asset field must not fire a read that can only fail, and
    // a failed read must not be shown as "no trustline for this asset".
    expect(assetHoldingQuery(WALLET, contracts, '').enabled).toBe(false)
    expect(assetHoldingQuery(WALLET, contracts, 'CBRYGIR3').enabled).toBe(false)
    expect(assetHoldingQuery(WALLET, contracts, WALLET).enabled).toBe(false)
    expect(assetHoldingQuery(WALLET, contracts, OTHER_ASSET).enabled).toBe(true)
  })

  it('stays disabled without a connected wallet', () => {
    expect(assetHoldingQuery(null, contracts, OTHER_ASSET).enabled).toBe(false)
  })
})

describe('assetDecimalsQuery', () => {
  it("reads the asset's own decimals()", async () => {
    loadAssetDecimalsMock.mockResolvedValue(7)

    await expect(assetDecimalsQuery(OTHER_ASSET).queryFn()).resolves.toBe(7)
    expect(loadAssetDecimalsMock).toHaveBeenCalledWith(OTHER_ASSET)
  })

  it('caches per asset for the life of the page: a token cannot change its decimals', () => {
    const query = assetDecimalsQuery(OTHER_ASSET)

    expect(query.queryKey).toContain(OTHER_ASSET)
    expect(query.queryKey).not.toEqual(
      assetDecimalsQuery(DEFAULT_ASSET).queryKey
    )
    expect(query.staleTime).toBe(Infinity)
  })

  it('stays disabled until the asset is a valid contract address', () => {
    expect(assetDecimalsQuery('').enabled).toBe(false)
    expect(assetDecimalsQuery(WALLET).enabled).toBe(false)
    expect(assetDecimalsQuery(OTHER_ASSET).enabled).toBe(true)
  })
})

describe('assetSymbolQuery', () => {
  it("reads the asset's own symbol()", async () => {
    loadAssetSymbolMock.mockResolvedValue('XLM')

    await expect(assetSymbolQuery(OTHER_ASSET).queryFn()).resolves.toBe('XLM')
    expect(loadAssetSymbolMock).toHaveBeenCalledWith(OTHER_ASSET)
  })

  it('stays disabled until the asset is a valid contract address', () => {
    expect(assetSymbolQuery('C').enabled).toBe(false)
    expect(assetSymbolQuery(OTHER_ASSET).enabled).toBe(true)
  })
})

describe('assetRuleQuery', () => {
  const POLICY_ENGINE =
    'CCOP7NRMST5K6TL7FBDMX25LDEPW3DSFBOGBIKVFIDNAAZY7GBMVP3M4'

  it("reads the policy engine's rule for the asset", async () => {
    loadAssetRuleMock.mockResolvedValue(null)

    await expect(
      assetRuleQuery(POLICY_ENGINE, OTHER_ASSET).queryFn()
    ).resolves.toBeNull()
    expect(loadAssetRuleMock).toHaveBeenCalledWith(POLICY_ENGINE, OTHER_ASSET)
  })

  it("sits under the 'treasury' prefix, so a write's blanket invalidation refetches it", () => {
    const key = assetRuleQuery(POLICY_ENGINE, OTHER_ASSET).queryKey
    expect(key[0]).toBe('treasury')
    expect(key).toContain(POLICY_ENGINE)
    expect(key).toContain(OTHER_ASSET)
    expect(key).not.toEqual(
      assetRuleQuery(POLICY_ENGINE, DEFAULT_ASSET).queryKey
    )
  })

  it('needs no wallet: the rule is public ledger state', () => {
    // A ledger read, not a simulation: nothing in it takes a source account,
    // so a visitor without a wallet still sees the limits.
    expect(assetRuleQuery(POLICY_ENGINE, OTHER_ASSET).enabled).toBe(true)
  })

  it('stays disabled until both ids are valid contract addresses', () => {
    expect(assetRuleQuery('', OTHER_ASSET).enabled).toBe(false)
    expect(assetRuleQuery(POLICY_ENGINE, '').enabled).toBe(false)
    expect(assetRuleQuery(POLICY_ENGINE, WALLET).enabled).toBe(false)
  })
})
