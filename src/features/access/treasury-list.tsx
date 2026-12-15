'use client'

import { useMemo } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  CalendarDays,
  ChevronRight,
  Plus,
  Shield,
  SlidersHorizontal,
  Vault,
  Wallet,
} from 'lucide-react'
import { toast } from 'sonner'

import { AccessHeader } from '@/components/shell/access-header'
import { PageHeading } from '@/components/shell/page-heading'
import { RoleBadge } from '@/components/shell/role-badge'
import { TreasuryStatusBadge } from '@/components/shell/status-badge'
import { TokenMark } from '@/components/shell/token-mark'
import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { WalletNetworkBanner } from '@/components/wallet-network-banner'
import { STELLAR_CONFIG } from '@/config'
import { balanceView } from '@/features/overview/overview-state'
import {
  useAssetDecimals,
  useAssetHolding,
  useMyTreasuries,
  useTreasurySnapshot,
} from '@/features/treasury/queries'
import {
  DeployedCodeMismatchError,
  registerTreasury,
} from '@/features/treasury/treasuryRegistryClient'
import { deployAccount } from '@/lib/deployAccount'
import { shortAddress } from '@/lib/display'
import type { ContractSet } from '@/lib/env'
import { errorMessage } from '@/lib/errorMessage'
import { truncateAddress } from '@/lib/format'
import { treasuryHref } from '@/lib/shell'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import { toContractSet } from '@/lib/treasuryRegistry/types'
import type {
  CreateTreasuryInput,
  TreasuryRecord,
} from '@/lib/treasuryRegistry/types'
import { walletSigner } from '@/lib/writeAuth'
import { useWallet } from '@/providers/wallet-provider'

const DEPLOY_NOT_CONFIGURED =
  !STELLAR_CONFIG.accountFactoryId || !STELLAR_CONFIG.relayerExecutorAddress

/**
 * Registration is a second, separate step after a real on-chain deploy --
 * if it fails (network hiccup, or a rejected TreasuryConflictError), the
 * treasury still genuinely exists on-chain; only the dApp's own registry
 * entry is missing. Distinguishing this from a deploy failure matters
 * because the fix is "retry registering this address," not "redeploy" --
 * redeploying would spend another six wallet signatures and testnet fees
 * to create a second, different treasury the user didn't need.
 */
class RegistrationFailedAfterDeployError extends Error {
  constructor(
    public readonly input: CreateTreasuryInput,
    cause: unknown
  ) {
    super(errorMessage(cause))
  }
}

const createButtonClass = 'h-11 rounded-[10px] px-[18px]'

function CardBalance({
  contracts,
  source,
  token,
}: {
  contracts: ContractSet
  source: string
  token: Token
}) {
  const holdingQuery = useAssetHolding(source, contracts, token.contractId)
  const decimalsQuery = useAssetDecimals(token.contractId)
  const view = balanceView(holdingQuery, decimalsQuery)
  return (
    <div className="flex items-center justify-between text-sm tabular-nums">
      {/* The mockup's card has no logo; added at the user's request
          (2026-12-15), at the mockup's inline size. */}
      <span className="text-muted-foreground flex items-center gap-2">
        <TokenMark size={20} symbol={token.symbol} />
        {token.symbol}
      </span>
      {view.kind === 'amount' ? (
        <span className="font-semibold">{view.amount}</span>
      ) : view.kind === 'unreadable' ? (
        <span className="text-warning">Could not read</span>
      ) : (
        <span className="text-faint">…</span>
      )}
    </div>
  )
}

/** One treasury, as a `Treasuries.dc.html` card. Names arrive in slice 2,
 * so the short address is the title. Listed because the registry has the
 * connected wallet as its owner. */
function TreasuryCard({
  record,
  source,
}: {
  record: TreasuryRecord
  source: string
}) {
  const contracts = useMemo(
    () => toContractSet(record, STELLAR_CONFIG.contracts.defaultAsset),
    [record]
  )
  const snapshotQuery = useTreasurySnapshot(source, contracts)

  return (
    <Link
      className="border-border bg-card text-foreground hover:border-border-strong flex flex-col gap-[18px] rounded-2xl border p-[22px] transition-colors"
      href={treasuryHref(record.smartAccountId, 'overview')}
    >
      <div className="flex items-start justify-between gap-3">
        <span className="font-mono text-[17px] font-semibold">
          {shortAddress(record.smartAccountId)}
        </span>
        <ChevronRight
          aria-hidden
          className="text-faint shrink-0"
          size={18}
          strokeWidth={2}
        />
      </div>
      <div className="flex flex-wrap gap-1.5">
        <RoleBadge role="Owner" size="md" />
      </div>
      <div className="border-muted flex flex-col gap-2 border-y py-3.5">
        {supportedTokens().map((token) => (
          <CardBalance
            contracts={contracts}
            key={token.contractId}
            source={source}
            token={token}
          />
        ))}
      </div>
      <div className="flex items-center gap-2">
        {snapshotQuery.isSuccess ? (
          <TreasuryStatusBadge status={snapshotQuery.data.status} />
        ) : snapshotQuery.isError ? (
          <Badge variant="neutral">Status unknown</Badge>
        ) : null}
      </div>
    </Link>
  )
}

const EMPTY_FEATURES = [
  {
    icon: SlidersHorizontal,
    title: 'Policy-controlled payments',
    text: 'Approved assets, recipients and limits.',
  },
  {
    icon: CalendarDays,
    title: 'Scheduled payments',
    text: 'One date, every week or every month.',
  },
  {
    icon: Shield,
    title: 'Guardian recovery',
    text: 'Pause, freeze and recover your treasury.',
  },
]

/**
 * My treasuries, as `Treasuries.dc.html` and `TreasuriesEmpty.dc.html`:
 * the treasuries the connected wallet owns, and Create treasury.
 *
 * Creating still runs the single-step deploy (six wallet approvals, then
 * registration, with a registration-only retry); the wizard is slice 2.
 */
export function TreasuryList() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const { wallet } = useWallet()
  const connectWallet = useConnectWallet()
  const treasuriesQuery = useMyTreasuries(wallet.address)

  const registerMutation = useMutation({
    mutationFn: (input: CreateTreasuryInput) => registerTreasury(input),
    onSuccess: (treasury) => {
      toast.success('Treasury registered', {
        description: `${truncateAddress(treasury.smartAccountId)} is ready to configure.`,
      })
      // Without this, "My Treasuries" keeps showing its 30s-stale list
      // (useMyTreasuries' staleTime) until a hard refresh, even though the
      // new treasury already exists in the registry.
      queryClient.invalidateQueries({
        queryKey: ['treasuries', 'mine', wallet.address],
      })
      router.push(`/treasuries/${treasury.smartAccountId}`)
    },
    onError: (error, input) => {
      if (error instanceof DeployedCodeMismatchError) {
        // Retrying cannot help: the code is what it is.
        toast.error('Do not fund this treasury', {
          description: error.message,
        })
        return
      }
      toast.error('Registration failed', {
        description: errorMessage(error),
        action: {
          label: 'Retry',
          onClick: () => registerMutation.mutate(input),
        },
      })
    },
  })

  const deployMutation = useMutation({
    mutationFn: async () => {
      if (!wallet.address) throw new Error('Connect a wallet first.')
      const { receipt, deployed } = await deployAccount(
        walletSigner(wallet.address)
      )
      const input: CreateTreasuryInput = {
        ...deployed,
        ownerAddress: wallet.address,
        executorAddress: STELLAR_CONFIG.relayerExecutorAddress as string,
        deployTxHash: receipt.hash,
      }
      try {
        return await registerTreasury(input)
      } catch (error) {
        // F4 post-deploy check: registration verifies the deployed code. A
        // mismatch is not a registration hiccup to retry.
        if (error instanceof DeployedCodeMismatchError) throw error
        throw new RegistrationFailedAfterDeployError(input, error)
      }
    },
    onMutate: () => {
      toast.info('Deploying treasury', {
        description:
          // One envelope signature: the wallet is the transaction's source,
          // so every require_auth() in deploy_account is covered by it
          // (measured on testnet, 2026-12-13: 0 auth entries, 1 envelope).
          'Approve the transaction in your wallet. It creates the treasury and its five contracts in one step.',
      })
    },
    onSuccess: (treasury) => {
      toast.success('Treasury deployed', {
        description: `${truncateAddress(treasury.smartAccountId)} is ready to configure.`,
      })
      queryClient.invalidateQueries({
        queryKey: ['treasuries', 'mine', wallet.address],
      })
      router.push(`/treasuries/${treasury.smartAccountId}`)
    },
    onError: (error) => {
      if (error instanceof DeployedCodeMismatchError) {
        toast.error('Do not fund this treasury', {
          description: error.message,
        })
        return
      }
      if (error instanceof RegistrationFailedAfterDeployError) {
        toast.error('Deployed, but registration failed', {
          description: `${truncateAddress(error.input.smartAccountId)} exists on-chain — retry registering it rather than deploying again.`,
          action: {
            label: 'Retry registration',
            onClick: () => registerMutation.mutate(error.input),
          },
        })
        return
      }
      toast.error('Deployment failed', {
        description: errorMessage(error),
      })
    },
  })

  const createButton = (className: string) => (
    <Button
      className={className}
      disabled={DEPLOY_NOT_CONFIGURED || deployMutation.isPending}
      onClick={() => deployMutation.mutate()}
    >
      <Plus size={16} strokeWidth={2.2} />
      {deployMutation.isPending ? 'Creating treasury…' : 'Create treasury'}
    </Button>
  )

  const treasuries = treasuriesQuery.data ?? []
  const hasTreasuries = wallet.address !== null && treasuries.length > 0

  return (
    <div className="bg-background text-foreground min-h-screen">
      <AccessHeader />
      <main className="mx-auto flex max-w-[1200px] flex-col gap-7 px-10 pt-10 pb-16 max-sm:px-4">
        <WalletNetworkBanner />

        <PageHeading
          actions={hasTreasuries ? createButton(createButtonClass) : undefined}
          // Signer and guardian roles are not listed until slice 4, so this
          // says "own" where the mockup says "own, sign for or protect".
          subtitle="Treasuries you own."
        >
          My treasuries
        </PageHeading>

        {!wallet.address ? (
          <section className="border-border bg-card flex flex-col items-center gap-5 rounded-[18px] border px-10 py-14 text-center max-sm:px-5">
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
        ) : treasuriesQuery.isPending ? (
          <p className="text-muted-foreground text-sm">Loading…</p>
        ) : treasuriesQuery.isError ? (
          <p className="text-warning text-sm">
            {treasuriesQuery.error instanceof Error
              ? treasuriesQuery.error.message
              : 'Could not load your treasuries.'}
          </p>
        ) : hasTreasuries ? (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-5">
            {treasuries.map((treasury) => (
              <TreasuryCard
                key={treasury.smartAccountId}
                record={treasury}
                source={wallet.address as string}
              />
            ))}
          </div>
        ) : (
          <section className="border-border bg-card flex flex-col items-center gap-7 rounded-[18px] border px-10 py-14 text-center max-sm:px-5">
            <span className="bg-primary-soft flex size-16 items-center justify-center rounded-[18px]">
              <Vault className="text-info" size={30} strokeWidth={1.6} />
            </span>
            <div className="flex max-w-[560px] flex-col gap-2.5">
              <h2 className="m-0 text-2xl font-semibold">
                You don&apos;t have a treasury yet
              </h2>
              <p className="text-neutral m-0 text-[15px] leading-relaxed">
                A treasury is a programmable account on Stellar that enforces
                your rules before every payment. Funds stay in your treasury
                contract, never with STA.
              </p>
            </div>
            {createButton('h-12 rounded-[10px] px-[22px] text-[15px]')}
            <div className="border-muted grid w-full max-w-[880px] grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-4 border-t pt-7 text-left">
              {EMPTY_FEATURES.map(({ icon: Icon, text, title }) => (
                <div className="flex flex-col gap-2" key={title}>
                  <Icon
                    aria-hidden
                    className="text-info"
                    size={22}
                    strokeWidth={1.8}
                  />
                  <strong className="text-sm font-semibold">{title}</strong>
                  <span className="text-muted-foreground text-[13px] leading-normal">
                    {text}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {wallet.address && DEPLOY_NOT_CONFIGURED ? (
          <p className="text-muted-foreground text-xs">
            Deployment is not configured on this environment
            (NEXT_PUBLIC_ACCOUNT_FACTORY_ID /
            NEXT_PUBLIC_RELAYER_EXECUTOR_ADDRESS are unset).
          </p>
        ) : null}
      </main>
    </div>
  )
}
