'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react'
import type { ReactNode } from 'react'

import { toast } from 'sonner'

import { closeRelayerSession } from '@/features/treasury/relayer-client'
import {
  connectWallet as connectWalletImpl,
  disconnectWallet as disconnectWalletImpl,
  getConnectedAddress,
  readWalletNetwork,
  restoreWallet,
} from '@/lib/wallet'
import type { WalletNetworkStatus } from '@/lib/walletNetwork'
import {
  browserWalletStorage,
  forgetConnectedWallet,
  readRestorableWallet,
  rememberConnectedWallet,
} from '@/lib/walletRestore'
import type { WalletState } from '@/types'

/** Neither Freighter nor the wallets kit emits an event on account switch,
 * so this is the only way to notice one happened without a manual
 * disconnect/reconnect -- see getConnectedAddress's own doc comment. Short
 * enough that switching accounts in the extension feels responsive; long
 * enough not to matter for a call this cheap (a local RPC-free read from
 * the extension itself, not a network round trip). */
const WALLET_ADDRESS_POLL_MS = 2000

const initialWallet: WalletState = {
  address: null,
  walletName: null,
  connected: false,
}

type WalletContextValue = {
  wallet: WalletState
  /** What the connected wallet reports about its network, for the banner.
   * Null while disconnected. Signing enforces it on its own
   * (`assertWalletNetwork`); this is only what the operator is shown. */
  network: WalletNetworkStatus | null
  /** True from the first render until the wallet of the last visit is
   * reconnected or given up on (`restoreWallet`). A page that would ask to
   * connect shows its loading state meanwhile, so a reload does not flash
   * "Connect wallet". Starts true on the server too, for hydration. */
  restoring: boolean
  connect: () => Promise<{
    wallet: WalletState
    network: WalletNetworkStatus
  }>
  disconnect: () => void
}

function sameNetworkStatus(a: WalletNetworkStatus, b: WalletNetworkStatus) {
  return (
    a.kind === b.kind &&
    (a.kind !== 'mismatch' ||
      (b.kind === 'mismatch' && a.walletPassphrase === b.walletPassphrase))
  )
}

const WalletContext = createContext<WalletContextValue | null>(null)

/**
 * Wallet connection state, lifted out of `treasury-console.tsx` (where it
 * used to live as local `useState`, prop-drilled to every section) so a
 * route that runs *before* any treasury is selected -- the "My Treasuries" /
 * deploy-wizard route -- has somewhere to read/connect the wallet from too.
 * Deliberately does not own notice/toast state: different routes want
 * different notice UX around connect/disconnect, so that stays local to
 * each consumer.
 */
export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallet, setWallet] = useState<WalletState>(initialWallet)
  const [network, setNetwork] = useState<WalletNetworkStatus | null>(null)
  const [restoring, setRestoring] = useState(true)
  /** Set by Connect and Disconnect: a restore that answers after either
   * leaves the wallet, and the remembered id, as the person set them. */
  const personActed = useRef(false)

  // Reconnects the wallet of the last visit, silently (see walletRestore.ts:
  // Freighter only). A failed restore forgets the wallet but does not call
  // `disconnect`, which would also revoke the session: a locked
  // extension must not cost a new signature once it is unlocked.
  useEffect(() => {
    let cancelled = false
    async function restore() {
      const storage = browserWalletStorage()
      const walletId = readRestorableWallet(storage)
      const restored = walletId ? await restoreWallet(walletId) : null
      const status = restored ? await readWalletNetwork() : null
      if (cancelled) return
      if (!personActed.current) {
        if (restored && status) {
          setWallet(restored)
          setNetwork(status)
        } else if (walletId) {
          forgetConnectedWallet(storage)
        }
      }
      setRestoring(false)
    }
    void restore()
    return () => {
      cancelled = true
    }
  }, [])

  const connect = useCallback(async () => {
    personActed.current = true
    const connected = await connectWalletImpl()
    const status = await readWalletNetwork()
    setWallet(connected)
    setNetwork(status)
    if (connected.connected && connected.walletName) {
      rememberConnectedWallet(browserWalletStorage(), connected.walletName)
    }
    return { wallet: connected, network: status }
  }, [])

  // Disconnecting also signs out of the relayer, which revokes the session
  // on the server (every copy of the cookie) and clears this browser's: it
  // would otherwise outlive the connection by up to seven days. Not awaited --
  // closeRelayerSession never rejects, and the wallet must drop at once
  // whether or not the server answers. When the sign-out is not known to
  // be complete (copies not revoked, or the server not reached), the
  // warning it resolves with is shown.
  const disconnect = useCallback(() => {
    personActed.current = true
    forgetConnectedWallet(browserWalletStorage())
    disconnectWalletImpl()
    setWallet(initialWallet)
    void closeRelayerSession().then((problem) => {
      if (problem) toast.warning(problem)
    })
    setNetwork(null)
  }, [])

  // Catches switching accounts in the Freighter extension itself, which
  // otherwise leaves every section reading a stale wallet.address until a
  // manual disconnect/reconnect or a reload (which reconnects Freighter with
  // its current account, and drops the other wallets).
  useEffect(() => {
    if (!wallet.connected) return

    const interval = setInterval(async () => {
      const current = await getConnectedAddress()
      if (current && current !== wallet.address) {
        setWallet((prev) => ({ ...prev, address: current }))
      }
      // Same reason as the address: switching networks in the extension
      // emits nothing, so the banner follows it by polling too.
      const status = await readWalletNetwork()
      setNetwork((prev) =>
        prev && sameNetworkStatus(prev, status) ? prev : status
      )
    }, WALLET_ADDRESS_POLL_MS)

    return () => clearInterval(interval)
  }, [wallet.connected, wallet.address])

  return (
    <WalletContext.Provider
      value={{ wallet, network, restoring, connect, disconnect }}
    >
      {children}
    </WalletContext.Provider>
  )
}

export function useWallet(): WalletContextValue {
  const context = useContext(WalletContext)
  if (!context) {
    throw new Error('useWallet must be used within a WalletProvider.')
  }
  return context
}
