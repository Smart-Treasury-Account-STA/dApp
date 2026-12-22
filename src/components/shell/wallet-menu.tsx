'use client'

import { useRouter } from 'next/navigation'

import {
  ArrowLeftRight,
  ChevronDown,
  Copy,
  ExternalLink,
  LogOut,
  Wallet,
} from 'lucide-react'
import { toast } from 'sonner'

import {
  Menu,
  MenuButton,
  MenuLink,
  MenuSeparator,
} from '@/components/shell/menu'
import { Button } from '@/components/ui/button'
import { explorerUrl, shortAddress } from '@/lib/display'
import { errorMessage } from '@/lib/errorMessage'
import { walletDisplayName } from '@/lib/shell'
import { useWallet } from '@/providers/wallet-provider'

/**
 * Connects the wallet, raising a toast if the wallet refuses or fails. The
 * network banner (`WalletNetworkBanner`) reports a wallet on another
 * network, so this does not.
 */
export function useConnectWallet() {
  const { connect } = useWallet()
  return () =>
    connect().catch((error) => {
      toast.error('Connection failed', {
        description: errorMessage(error),
      })
    })
}

/** The header's wallet control: a Connect button while disconnected, then
 * the connected address with its menu. */
export function WalletMenu() {
  const router = useRouter()
  const { wallet, disconnect, restoring } = useWallet()
  const connectWallet = useConnectWallet()

  // Holds the button's place, inert, while the wallet of the last visit is
  // reconnected, rather than offering Connect for a moment.
  if (restoring) {
    return (
      <Button aria-busy disabled variant="outline">
        <Wallet size={16} />
        Connecting…
      </Button>
    )
  }

  if (!wallet.connected || !wallet.address) {
    return (
      <Button onClick={() => void connectWallet()} variant="outline">
        <Wallet size={16} />
        Connect wallet
      </Button>
    )
  }

  const address = wallet.address

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address)
      toast.success('Address copied')
    } catch {
      toast.error('Could not copy the address')
    }
  }

  return (
    <Menu
      align="right"
      trigger={({ ariaProps, toggle }) => (
        <button
          {...ariaProps}
          className="border-border bg-card flex h-10 cursor-pointer items-center gap-2.5 rounded-[10px] border pr-3 pl-1.5"
          onClick={toggle}
          type="button"
        >
          <span className="bg-primary-soft flex size-7 items-center justify-center rounded-lg">
            <Wallet className="text-info" size={15} strokeWidth={1.8} />
          </span>
          <span className="text-foreground font-mono text-[13px]">
            {shortAddress(address)}
          </span>
          <ChevronDown className="text-muted-foreground" size={14} />
        </button>
      )}
    >
      {(close) => (
        <>
          <div className="border-muted mb-1 flex flex-col gap-1.5 border-b px-2.5 pt-2.5 pb-3">
            <span className="text-muted-foreground text-xs">
              Connected with {walletDisplayName(wallet.walletName)}
            </span>
            {/* Shortened like the button (the user's call, 2026-12-15; the
                mockup prints it whole). Copy address and the explorer link
                still use the full address, and hovering shows it. */}
            <span
              className="text-foreground font-mono text-xs leading-normal"
              title={address}
            >
              {shortAddress(address)}
            </span>
          </div>
          <MenuButton
            onClick={() => {
              close()
              void copyAddress()
            }}
          >
            <Copy size={16} strokeWidth={1.9} />
            Copy address
          </MenuButton>
          <MenuLink
            external
            href={explorerUrl('account', address)}
            onSelect={close}
          >
            <ExternalLink size={16} strokeWidth={1.9} />
            View on Stellar Expert
          </MenuLink>
          <MenuSeparator />
          <MenuButton
            onClick={() => {
              close()
              // Disconnect first, so the chooser opens fresh and a refused
              // reconnect leaves no stale address behind.
              disconnect()
              void connectWallet()
            }}
          >
            <ArrowLeftRight size={16} strokeWidth={1.9} />
            Switch wallet
          </MenuButton>
          <MenuButton
            className="text-danger"
            onClick={() => {
              close()
              disconnect()
              router.push('/')
            }}
          >
            <LogOut size={16} strokeWidth={1.9} />
            Sign out
          </MenuButton>
        </>
      )}
    </Menu>
  )
}
