'use client'

import Image from 'next/image'

import {
  ArrowRight,
  CalendarDays,
  Lock,
  Shield,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import stellarWordmark from '@/assets/stellar-wordmark-white.png'
import { NetworkBadge } from '@/components/shell/network-badge'
import { SiteHomeLink } from '@/components/shell/site-home-link'
import { StaLogo } from '@/components/shell/sta-logo'
import { ThemeToggle } from '@/components/shell/theme-toggle'
import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Button } from '@/components/ui/button'
import { WALLET_LOGOS } from '@/features/access/walletLogos'
import { offeredWallets, offeredWalletsText } from '@/lib/shell'

const FEATURES: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: Lock,
    title: 'Non-custodial',
    text: 'Funds stay in your treasury contract. STA never holds them.',
  },
  {
    icon: SlidersHorizontal,
    title: 'Policy-controlled payments',
    text: 'Approved assets, recipients and limits are enforced before every payment.',
  },
  {
    icon: Shield,
    title: 'Guardian recovery',
    text: 'Pause, freeze and recover your treasury with guardians you trust.',
  },
  {
    icon: CalendarDays,
    title: 'Scheduled payments',
    text: 'Recurring payments with predefined amounts, recipients and dates.',
  },
]

/**
 * Sign in, as `SignIn.dc.html`: the product on the left, Connect wallet on
 * the right. The wallet list shows what the chooser actually offers
 * (`lib/wallet.ts`), which is not the mockup's list: Ledger and
 * WalletConnect are not installed.
 *
 * Two columns from 1024 px. The Connect panel fills the viewport's height
 * and stays there while the product column scrolls, its header floating so
 * the task sits at the true centre. Below 1024 px the columns stack with
 * Connect first, so the one thing to do is never below the fold.
 */
export function SignIn() {
  const connectWallet = useConnectWallet()

  return (
    <div className="bg-background text-foreground grid min-h-screen lg:grid-cols-2">
      <section className="bg-hero text-hero-foreground order-2 flex flex-col justify-between gap-12 px-16 py-14 max-sm:px-6 max-sm:py-10 lg:order-1 lg:min-h-screen">
        <SiteHomeLink className="flex items-center gap-3.5 self-start">
          <StaLogo height={38} tone="dark" />
          <div className="flex flex-col gap-[3px]">
            <span className="text-[22px] font-semibold tracking-[0.3em]">
              STA
            </span>
            <span className="text-hero-faint text-[10px] tracking-[0.18em] uppercase">
              Smart Treasury Account
            </span>
          </div>
        </SiteHomeLink>

        <div className="flex max-w-[520px] flex-col gap-8">
          {/* An h2: the page's one h1 is the task, "Connect your wallet". */}
          <h2 className="m-0 text-[44px] leading-[1.1] font-semibold tracking-[-0.01em] text-balance max-sm:text-[34px]">
            Programmable treasury on Stellar
          </h2>
          <p className="text-hero-muted m-0 text-[17px] leading-[1.6]">
            Automate payments, approvals and treasury workflows under predefined
            on-chain rules.
          </p>
          <div className="flex flex-col gap-5">
            {FEATURES.map(({ icon: Icon, text, title }) => (
              <div className="flex items-start gap-3.5" key={title}>
                <span className="bg-hero-chip flex size-9 shrink-0 items-center justify-center rounded-[10px]">
                  <Icon
                    aria-hidden
                    className="text-hero-icon"
                    size={18}
                    strokeWidth={1.8}
                  />
                </span>
                <span className="flex flex-col gap-1">
                  <strong className="text-[15px] font-semibold">{title}</strong>
                  <span className="text-hero-faint text-sm leading-normal">
                    {text}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* The corrected mockup's values, as is (SignIn.dc.html): the
            wordmark sits on the text's baseline, then both are nudged so
            the optical centres line up. */}
        <span className="text-hero-muted inline-flex items-baseline text-sm">
          <span className="relative -top-px">Built on</span>
          <Image
            alt="Stellar"
            className="relative top-[2.62px] ml-[4.6px] block h-[15.72px] w-auto"
            src={stellarWordmark}
          />
        </span>
      </section>

      <section className="relative order-1 flex min-h-svh items-center justify-center px-10 py-24 max-sm:px-4 lg:sticky lg:top-0 lg:order-2 lg:h-screen lg:min-h-0">
        <div className="absolute top-8 right-10 flex items-center gap-3 max-sm:right-4">
          <ThemeToggle />
          <NetworkBadge />
        </div>
        <div className="flex w-full max-w-[480px] flex-col items-center text-center">
          <div className="bg-primary-soft border-info/15 flex size-20 items-center justify-center rounded-[20px] border">
            <Wallet
              aria-hidden
              className="text-info"
              size={34}
              strokeWidth={1.7}
            />
          </div>
          <h1 className="mt-7 mb-2.5 text-[32px] leading-[1.15] font-semibold tracking-[-0.015em]">
            Connect your wallet
          </h1>
          <p className="text-neutral m-0 max-w-[440px] text-base leading-normal">
            Sign in with your Stellar wallet to manage your treasuries.
          </p>
          <Button
            className="mt-7 h-[50px] gap-2.5 rounded-xl px-6 text-[15px]"
            onClick={() => void connectWallet()}
          >
            <Wallet aria-hidden size={18} strokeWidth={2} />
            Connect wallet
            <ArrowRight aria-hidden size={16} strokeWidth={2} />
          </Button>
          <span className="text-muted-foreground mt-3 inline-flex items-center gap-1.5 text-[13px]">
            <Lock aria-hidden size={13} strokeWidth={2} />
            Your keys never leave your wallet.
          </span>
          <div className="mt-10 flex flex-col items-center gap-2.5">
            <span className="text-neutral text-[13px] font-medium">
              Compatible wallets
            </span>
            <WalletLogos />
            <span className="text-muted-foreground text-[13px]">
              {offeredWalletsText()}
            </span>
          </div>
        </div>
      </section>
    </div>
  )
}

/** The offered wallets' logos, overlapping as in the mockup. Decorative:
 * the sentence under them names the same wallets. */
function WalletLogos() {
  return (
    <span aria-hidden className="flex items-center">
      {offeredWallets().map(({ id, name }, index, wallets) => (
        <Image
          alt=""
          className="border-background relative -ml-2.5 size-8 rounded-full border-2 first:ml-0"
          key={id}
          src={WALLET_LOGOS[id]}
          style={{ zIndex: wallets.length - index }}
          title={name}
        />
      ))}
    </span>
  )
}
