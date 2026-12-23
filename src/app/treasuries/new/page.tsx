'use client'

import { useMemo } from 'react'

import Link from 'next/link'

import { ChevronLeft, Wallet } from 'lucide-react'

import { AccessHeader } from '@/components/shell/access-header'
import { PageHeading } from '@/components/shell/page-heading'
import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Button } from '@/components/ui/button'
import { WalletNetworkBanner } from '@/components/wallet-network-banner'
import { NETWORK } from '@/config'
import { CreateRunner } from '@/features/create/create-runner'
import { CreateWizard } from '@/features/create/create-wizard'
import { draftKey } from '@/features/create/draft'
import { useRelayerSessionProbe } from '@/features/create/queries'
import { loadDraft, pageState } from '@/features/create/wizard-state'
import {
  DEPLOY_NOT_CONFIGURED,
  DEPLOY_NOT_CONFIGURED_MESSAGE,
} from '@/lib/deployConfig'
import { walletDisplayName } from '@/lib/shell'
import { walletCanSignIn } from '@/lib/walletCapabilities'
import { useWallet } from '@/providers/wallet-provider'

const panelClass =
  'border-border bg-card flex flex-col items-center gap-5 rounded-[18px] border px-10 py-14 text-center max-sm:px-5'

export default function NewTreasuryPage() {
  const { disconnect, restoring, wallet } = useWallet()
  const connectWallet = useConnectWallet()
  const session = useRelayerSessionProbe()

  // An address exists only after the wallet connects on the client, so
  // storage is never read during the server render.
  const draft = useMemo(
    () =>
      wallet.address
        ? loadDraft(
            window.localStorage,
            draftKey(NETWORK.id, wallet.address),
            wallet.address,
            NETWORK.id
          )
        : null,
    [wallet.address]
  )

  const state = pageState({
    canSignIn: walletCanSignIn(wallet.walletName),
    connected: wallet.address !== null,
    deployNotConfigured: DEPLOY_NOT_CONFIGURED,
    draft,
    restoring,
    sessionAvailable: session.data ? session.data.available : undefined,
    sessionError: session.isError && !session.data,
  })

  async function switchWallet() {
    disconnect()
    await connectWallet()
  }

  return (
    <div className="bg-background text-foreground min-h-screen">
      <AccessHeader />
      <main className="mx-auto flex max-w-[1120px] flex-col gap-6 px-10 pt-8 pb-16 max-sm:px-4">
        <WalletNetworkBanner />

        <nav
          aria-label="Breadcrumb"
          className="text-muted-foreground flex items-center gap-1.5 text-[13px]"
        >
          <Link
            className="hover:text-foreground inline-flex items-center gap-1"
            href="/treasuries"
          >
            <ChevronLeft aria-hidden size={14} />
            My treasuries
          </Link>
          <span aria-hidden className="text-faint">
            /
          </span>
          <span aria-current="page" className="text-foreground font-medium">
            Create treasury
          </span>
        </nav>

        {/* The wizard titles each step inside its card, as the mockup. */}
        {state.kind === 'wizard' ? null : (
          <PageHeading>Create treasury</PageHeading>
        )}

        {state.kind === 'connect' ? (
          <section className={panelClass}>
            <span className="bg-primary-soft flex size-16 items-center justify-center rounded-[18px]">
              <Wallet className="text-info" size={30} strokeWidth={1.6} />
            </span>
            <div className="flex max-w-[560px] flex-col gap-2.5">
              <h2 className="m-0 text-2xl font-semibold">
                Connect your wallet
              </h2>
              <p className="text-neutral m-0 text-[15px] leading-relaxed">
                Connect a wallet to see the treasuries it owns, or create a new
                one.
              </p>
            </div>
            <Button
              className="h-12 rounded-[10px] px-[22px] text-[15px]"
              onClick={() => void connectWallet()}
            >
              <Wallet size={16} />
              Connect wallet
            </Button>
          </section>
        ) : state.kind === 'refuse' ? (
          <section className={panelClass}>
            <div className="flex max-w-[560px] flex-col gap-2.5">
              <h2 className="m-0 text-2xl font-semibold">
                This wallet can&apos;t create a treasury
              </h2>
              <p className="text-neutral m-0 text-[15px] leading-relaxed">
                {walletDisplayName(wallet.walletName)} can&apos;t sign in to STA
                or approve treasury payments. Connect Freighter, Hana or Klever
                to create a treasury.
              </p>
            </div>
            <Button
              className="h-12 rounded-[10px] px-[22px] text-[15px]"
              onClick={() => void switchWallet()}
            >
              Switch wallet
            </Button>
          </section>
        ) : state.kind === 'unconfigured' ? (
          <section className={panelClass}>
            <div className="text-muted-foreground flex max-w-[560px] flex-col gap-2 text-sm">
              {state.deploy ? (
                <p className="m-0">{DEPLOY_NOT_CONFIGURED_MESSAGE}</p>
              ) : null}
              {state.signIn ? (
                <p className="m-0">
                  Sign-in is not configured on this environment.
                </p>
              ) : null}
            </div>
            <Button asChild variant="secondary">
              <Link href="/treasuries">Back to My treasuries</Link>
            </Button>
          </section>
        ) : state.kind === 'session-error' ? (
          <section className={panelClass}>
            <p className="text-muted-foreground m-0 text-sm">
              Could not check sign-in.
            </p>
            <Button onClick={() => void session.refetch()} variant="secondary">
              Retry
            </Button>
          </section>
        ) : state.kind === 'loading' ? (
          <p className="text-muted-foreground text-sm">Loading…</p>
        ) : state.kind === 'resume' ? (
          <CreateRunner draft={state.draft} />
        ) : (
          <CreateWizard initialForm={state.initialForm} key={wallet.address} />
        )}
      </main>
    </div>
  )
}
