import { describe, expect, it } from 'vitest'

import { supportedTokens } from '@/lib/tokens'

import { TOKEN_LOGOS } from './tokenLogos'

describe('TOKEN_LOGOS', () => {
  it('has a logo for every token shown, on both networks', () => {
    for (const network of ['mainnet', 'testnet'] as const) {
      for (const { symbol } of supportedTokens(network)) {
        expect(TOKEN_LOGOS[symbol], `${network} ${symbol}`).toBeTruthy()
      }
    }
  })
})
