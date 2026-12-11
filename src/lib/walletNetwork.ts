import { describeNetwork } from '@/lib/network'

/**
 * What the connected wallet says about its network, against the one this
 * deployment signs for.
 *
 * Only a *reported* mismatch blocks. Five of the seven wallet-kit modules
 * throw on `getNetwork`, and those wallets must still be able to sign:
 * every signature is already bound to the configured passphrase (the kit is
 * built with it and each sign call passes it), so a wallet on another
 * network produces a signature the network rejects, not one it misuses.
 */
export type WalletNetworkStatus =
  | { kind: 'match' }
  | { kind: 'mismatch'; walletPassphrase: string }
  | { kind: 'unknown' }

/** Classifies a `getNetwork()` reply. A missing or blank passphrase is
 * unknown, never a mismatch. */
export function classifyWalletNetwork(
  reported: unknown,
  expected: string
): WalletNetworkStatus {
  const passphrase =
    reported && typeof reported === 'object' && 'networkPassphrase' in reported
      ? reported.networkPassphrase
      : undefined
  if (typeof passphrase !== 'string' || passphrase.trim() === '') {
    return { kind: 'unknown' }
  }
  return passphrase.trim() === expected.trim()
    ? { kind: 'match' }
    : { kind: 'mismatch', walletPassphrase: passphrase.trim() }
}

/** A network as the UI names it, quoting a passphrase it does not know so
 * the operator can still tell which one it is. */
function networkPhrase(passphrase: string) {
  const network = describeNetwork(passphrase)
  return network.id === 'custom'
    ? `a custom network ("${passphrase}")`
    : network.label
}

export function walletNetworkMismatchMessage(
  walletPassphrase: string,
  expected: string
): string {
  return `Your wallet is on ${networkPhrase(walletPassphrase)}. Switch it to ${networkPhrase(expected)} before signing.`
}

/** The banner shown on connect, or null when there is nothing to say. */
export function describeWalletNetwork(
  status: WalletNetworkStatus,
  expected: string
): { tone: 'block' | 'notice'; title: string; message: string } | null {
  switch (status.kind) {
    case 'match':
      return null
    case 'mismatch':
      return {
        tone: 'block',
        title: 'Wallet on the wrong network',
        message: `${walletNetworkMismatchMessage(status.walletPassphrase, expected)} Signing is blocked until it matches.`,
      }
    case 'unknown':
      return {
        tone: 'notice',
        title: 'Wallet network unknown',
        message: `This wallet does not report its network. Check that it is set to ${networkPhrase(expected)}: every signature here is bound to that network, so one made on another network is rejected instead of being used.`,
      }
  }
}
