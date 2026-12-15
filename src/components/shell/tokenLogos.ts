import type { StaticImageData } from 'next/image'

import usdc from '@/assets/tokens/usdc.svg'
import xlm from '@/assets/tokens/xlm.png'
import type { Token } from '@/lib/tokens'

/**
 * The mockups' token logos, by symbol: Circle's USDC mark and the Stellar
 * mark for XLM. The XLM one is a black glyph on a transparent ground, so
 * `TokenMark` inverts it in the dark theme. Static imports, so the URLs
 * carry the `/app` base path.
 */
export const TOKEN_LOGOS: Readonly<Record<Token['symbol'], StaticImageData>> = {
  USDC: usdc,
  XLM: xlm,
}
