/**
 * Wallet ids that cannot sign a message, so they cannot open a relayer
 * session. Tied to `@creit.tech/stellar-wallets-kit` 1.9.5, whose Albedo,
 * LOBSTR and Rabet modules throw code -3 on `signMessage`. Re-check this list
 * when the kit is upgraded.
 */
const CANNOT_SIGN_IN: ReadonlySet<string> = new Set([
  'albedo',
  'lobstr',
  'rabet',
])

/** False when the wallet cannot sign in; true for the rest and for no wallet. */
export function walletCanSignIn(walletId: string | null): boolean {
  return walletId === null || !CANNOT_SIGN_IN.has(walletId)
}
