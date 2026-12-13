import type { StaticImageData } from 'next/image'

import albedo from '@/assets/wallets/albedo.png'
import freighter from '@/assets/wallets/freighter.png'
import hana from '@/assets/wallets/hana.png'
import klever from '@/assets/wallets/klever.png'
import lobstr from '@/assets/wallets/lobstr.png'
import rabet from '@/assets/wallets/rabet.png'
import xbull from '@/assets/wallets/xbull.png'

/**
 * Logos for the wallets the chooser offers, by kit id (`offeredWallets()`
 * in `lib/shell.ts`). Freighter, xBull and Albedo are the mockup's; LOBSTR,
 * Rabet, Hana and Klever are the wallet kit's own icons, kept here rather
 * than loaded from the kit's host. Rabet's is flattened onto white, as the
 * original is transparent. Static imports, so the URLs carry the `/app`
 * base path.
 */
export const WALLET_LOGOS: Readonly<Record<string, StaticImageData>> = {
  freighter,
  xbull,
  albedo,
  lobstr,
  rabet,
  hana,
  klever,
}
