import { Asset, Networks, StrKey } from '@stellar/stellar-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { supportedTokens } from './tokens'

// Circle's USDC issuers, as each SAC's own `name()` reports them
// ("USDC:<issuer>", read-only simulation 2026-12-11).
const USDC_ISSUER = {
  mainnet: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  testnet: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('supportedTokens', () => {
  it('lists mainnet USDC then XLM', () => {
    expect(supportedTokens('mainnet')).toEqual([
      {
        symbol: 'USDC',
        name: 'USD Coin',
        contractId: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
      },
      {
        symbol: 'XLM',
        name: 'Stellar Lumens',
        contractId: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA',
      },
    ])
  })

  it('lists testnet USDC then XLM', () => {
    expect(
      supportedTokens('testnet').map(({ symbol, contractId }) => [
        symbol,
        contractId,
      ])
    ).toEqual([
      ['USDC', 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'],
      ['XLM', 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'],
    ])
  })

  it('pins each id to the asset it claims: native XLM and Circle USDC', () => {
    const passphrase = { mainnet: Networks.PUBLIC, testnet: Networks.TESTNET }
    for (const network of ['mainnet', 'testnet'] as const) {
      const ids = Object.fromEntries(
        supportedTokens(network).map((t) => [t.symbol, t.contractId])
      )
      expect(ids.XLM).toBe(Asset.native().contractId(passphrase[network]))
      expect(ids.USDC).toBe(
        new Asset('USDC', USDC_ISSUER[network]).contractId(passphrase[network])
      )
      for (const id of Object.values(ids)) {
        expect(StrKey.isValidContract(id)).toBe(true)
      }
    }
  })

  it("defaults to this deployment's network", () => {
    vi.stubEnv(
      'NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE',
      'Public Global Stellar Network ; September 2015'
    )
    expect(supportedTokens()).toEqual(supportedTokens('mainnet'))

    vi.stubEnv(
      'NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE',
      'Test SDF Network ; September 2015'
    )
    expect(supportedTokens()).toEqual(supportedTokens('testnet'))
  })

  it('hands out a fresh list, so a caller cannot edit the pinned one', () => {
    const list = supportedTokens('mainnet')
    list.pop()
    expect(supportedTokens('mainnet')).toHaveLength(2)
  })
})
