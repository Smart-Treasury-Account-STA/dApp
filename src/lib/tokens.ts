import { currentNetwork } from '@/lib/contractPins'
import type { PinnedNetwork } from '@/lib/contractPins'

export type Token = {
  symbol: 'XLM' | 'USDC'
  name: string
  contractId: string
}

/**
 * The Stellar Asset Contracts the new screens show, per network, USDC first.
 *
 * Each id was checked with a read-only simulation of `symbol()` and `name()`
 * on 2026-12-11 ("native" for XLM; "USDC" with Circle's issuer for USDC), and
 * equals the id derived from its asset (`Asset.contractId`), which
 * `tokens.test.ts` re-derives offline.
 */
const TOKENS: Record<PinnedNetwork, readonly Token[]> = {
  mainnet: [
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
  ],
  testnet: [
    {
      symbol: 'USDC',
      name: 'USD Coin',
      contractId: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
    },
    {
      symbol: 'XLM',
      name: 'Stellar Lumens',
      contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    },
  ],
}

export function supportedTokens(
  network: PinnedNetwork = currentNetwork()
): Token[] {
  return TOKENS[network].map((token) => ({ ...token }))
}
