'use client'

import { useId, useState } from 'react'

import { useQuery } from '@tanstack/react-query'
import { Copy, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'

import { TokenMark } from '@/components/shell/token-mark'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  depositGate,
  describeDepositError,
  walletHoldingNote,
  xlmSpendable,
} from '@/features/overview/deposit-state'
import type { WalletHolding } from '@/features/overview/deposit-state'
import { formatAmountInput } from '@/features/payments/amount-input'
import { SegmentedControl } from '@/features/payments/segmented-control'
import { postDeposit } from '@/features/records/records-client'
import { useStagedWrite } from '@/features/security/use-staged-write'
import { WriteConfirmDialog } from '@/features/treasury/components/write-confirm-dialog'
import { useAssetDecimals } from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { walletApprovalsLabel } from '@/lib/display'
import { loadAssetHolding, loadNativeAccount } from '@/lib/stellarClient'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import { depositOperation } from '@/lib/treasuryWrites'
import { cn } from '@/lib/utils'
import { useWallet } from '@/providers/wallet-provider'

type Method = 'wallet' | 'address'

const METHODS = [
  { value: 'wallet', label: 'From your wallet' },
  { value: 'address', label: 'Treasury address' },
] as const

/**
 * What the connected wallet holds of `token`. XLM is read from the
 * account entry, so the network's minimum balance can stay behind; any
 * other token from its contract, where #13 means no trustline. Keyed under
 * `['treasury']`, so a confirmed write refreshes it.
 */
function useWalletHolding(address: string | null, token: Token) {
  const native = token.symbol === 'XLM'
  const nativeQuery = useQuery({
    queryKey: ['treasury', 'walletNative', address],
    queryFn: () => loadNativeAccount(address as string),
    enabled: address !== null && native,
    staleTime: 15_000,
  })
  const tokenQuery = useQuery({
    queryKey: ['treasury', 'walletHolding', address, token.contractId],
    queryFn: () =>
      loadAssetHolding(address as string, address as string, token.contractId),
    enabled: address !== null && !native,
    staleTime: 15_000,
  })

  if (native) {
    if (nativeQuery.isError) return { kind: 'unreadable' } as const
    if (!nativeQuery.data) return { kind: 'loading' } as const
    return {
      kind: 'known',
      balance: nativeQuery.data.balance,
      spendable: xlmSpendable(nativeQuery.data),
    } satisfies WalletHolding
  }
  if (tokenQuery.isError) return { kind: 'unreadable' } as const
  if (!tokenQuery.data) return { kind: 'loading' } as const
  const { balance, missing } = tokenQuery.data
  if (balance === null) {
    return missing
      ? ({ kind: 'no-trustline' } as const)
      : ({ kind: 'unreadable' } as const)
  }
  return { kind: 'known', balance, spendable: balance } satisfies WalletHolding
}

function WalletForm({
  initialSymbol,
  onDeposit,
  onShowAddress,
  staging,
  walletAddress,
}: {
  initialSymbol: Token['symbol'] | null
  onDeposit: (token: Token, decimals: number, units: bigint) => void
  onShowAddress: () => void
  staging: boolean
  walletAddress: string | null
}) {
  const tokens = supportedTokens()
  const [symbol, setSymbol] = useState<Token['symbol']>(
    initialSymbol ?? tokens[0]?.symbol ?? 'USDC'
  )
  const token =
    tokens.find((candidate) => candidate.symbol === symbol) ?? tokens[0]
  const [text, setText] = useState('')
  const decimals = useAssetDecimals(token.contractId).data ?? null
  const holding = useWalletHolding(walletAddress, token)
  const unit = { symbol: token.symbol, decimals: decimals ?? 7 }
  const gate =
    decimals === null
      ? ({ ok: false, units: null, problem: null } as const)
      : depositGate({ holding, text, unit })
  const note = walletHoldingNote(holding, unit)

  if (!walletAddress) {
    return (
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-neutral m-0 leading-[1.55]">
          Connect your wallet to deposit from it. Anyone can also send to this
          treasury from any Stellar wallet.
        </p>
        <Button
          className="self-start"
          onClick={onShowAddress}
          variant="outline"
        >
          Show the treasury address
        </Button>
      </div>
    )
  }

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault()
        if (gate.ok && decimals !== null) onDeposit(token, decimals, gate.units)
      }}
    >
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="text-muted-foreground mb-2 p-0 text-xs font-medium">
          Token
        </legend>
        <div className="flex gap-2">
          {tokens.map((candidate) => (
            <button
              aria-pressed={candidate.symbol === symbol}
              className={cn(
                'focus-visible:ring-ring flex h-11 min-w-0 flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg border px-4 text-sm font-semibold outline-none focus-visible:ring-2',
                candidate.symbol === symbol
                  ? 'border-primary bg-primary-soft text-accent-foreground'
                  : 'border-border bg-card text-foreground'
              )}
              key={candidate.contractId}
              onClick={() => setSymbol(candidate.symbol)}
              type="button"
            >
              <TokenMark size={20} symbol={candidate.symbol} />
              {candidate.symbol}
            </button>
          ))}
        </div>
      </fieldset>

      <div className="flex flex-col gap-2">
        <label
          className="text-muted-foreground text-xs font-medium"
          htmlFor="deposit-amount"
        >
          Amount
        </label>
        <div className="relative">
          <Input
            aria-describedby="deposit-amount-help"
            aria-invalid={gate.problem ? true : undefined}
            autoComplete="off"
            className="border-field-border h-11 pr-16 pl-3 text-[15px] font-semibold tabular-nums"
            id="deposit-amount"
            inputMode="decimal"
            onBlur={() =>
              setText((value) => formatAmountInput(value, decimals))
            }
            onChange={(event) => setText(event.target.value)}
            placeholder="0.00"
            value={text}
          />
          <span className="text-muted-foreground pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[13px] font-normal">
            {token.symbol}
          </span>
        </div>
        <span
          className={cn(
            'text-xs leading-normal',
            gate.problem
              ? 'text-danger'
              : holding.kind === 'no-trustline' || holding.kind === 'unreadable'
                ? 'text-warning'
                : 'text-muted-foreground'
          )}
          id="deposit-amount-help"
        >
          {gate.problem ?? note}
        </span>
      </div>

      {/* The confirm step names the full destination. */}
      <div className="border-muted flex justify-end border-t pt-4">
        <Button
          className="h-11 rounded-[10px] px-[22px]"
          disabled={!gate.ok || staging}
          type="submit"
        >
          {staging ? 'Checking…' : 'Deposit'}
        </Button>
      </div>
    </form>
  )
}

function AddressPanel({
  address,
  onDone,
}: {
  address: string
  onDone: () => void
}) {
  const symbols = supportedTokens()
    .map((token) => token.symbol)
    .join(' or ')

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address)
      toast.success('Address copied')
    } catch {
      toast.error('Could not copy the address')
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-neutral m-0 text-sm leading-[1.55]">
        Send {symbols} to this address from any Stellar wallet.
      </p>
      <div className="border-border bg-card-highlight flex flex-col gap-3 rounded-[10px] border p-3.5">
        <span className="text-muted-foreground text-xs font-medium">
          Treasury address
        </span>
        <span className="font-mono text-sm leading-normal break-all">
          {address}
        </span>
        <Button
          className="self-start"
          onClick={() => void copyAddress()}
          variant="outline"
        >
          <Copy size={15} strokeWidth={1.8} />
          Copy address
        </Button>
      </div>

      <div className="bg-warning-soft text-warning flex gap-2.5 rounded-[10px] px-3.5 py-3 text-[13px] leading-normal">
        <TriangleAlert
          aria-hidden
          className="mt-0.5 shrink-0"
          size={16}
          strokeWidth={1.8}
        />
        <span>
          Send only {symbols} on the Stellar network. Some exchanges can&apos;t
          send to contract addresses (C…) yet.
        </span>
      </div>

      <div className="border-muted flex justify-end border-t pt-4">
        <Button className="h-11 rounded-[10px] px-[22px]" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  )
}

/**
 * "Deposit funds", as `OverviewDeposit.dc.html`: from the connected
 * wallet (the token's own transfer, confirmed before the wallet signs), or
 * by the treasury's address, which anyone can send to.
 *
 * `address` is the treasury the page shows, whose code the registry
 * verified; a deposit never goes to a typed address.
 */
export function DepositDialog({
  address,
  initialSymbol,
  onOpenChange,
  open,
}: {
  address: string
  /** The token to open on, from a low-balance banner's "Deposit USDC". */
  initialSymbol: Token['symbol'] | null
  onOpenChange: (open: boolean) => void
  open: boolean
}) {
  const { contracts } = useTreasuryContext()
  const { wallet } = useWallet()
  const [method, setMethod] = useState<Method>('wallet')
  const panelId = useId()
  const writes = useStagedWrite({
    contracts,
    // Only bump_version reads it; a deposit never does.
    currentVersion: 1,
    wallet,
    record: (txHash) => postDeposit(address, txHash),
  })
  const pending = writes.pending

  function deposit(token: Token, decimals: number, units: bigint) {
    if (!wallet.address) return
    writes.stage(
      {
        operation: depositOperation({
          token: { ...token, decimals },
          from: wallet.address,
          to: address,
          amount: units,
        }),
        ownerAddress: null,
        describeError: describeDepositError,
        labels: {
          confirmedTitle: 'Deposit confirmed',
          submittedTitle: 'Deposit submitted, not confirmed yet',
        },
      },
      () => onOpenChange(false)
    )
  }

  return (
    <>
      <Dialog
        onOpenChange={(next) => {
          if (!next) setMethod('wallet')
          onOpenChange(next)
        }}
        open={open}
      >
        <DialogContent className="max-w-[480px] gap-5">
          <DialogHeader>
            <DialogTitle className="text-xl">Deposit funds</DialogTitle>
            <DialogDescription className="sr-only">
              From your wallet, or by the treasury&apos;s address.
            </DialogDescription>
          </DialogHeader>

          <SegmentedControl
            label="Deposit method"
            onChange={setMethod}
            options={METHODS}
            panelId={panelId}
            value={method}
            variant="tabs"
          />

          <div
            aria-label={
              METHODS.find((option) => option.value === method)?.label
            }
            id={panelId}
            role="tabpanel"
          >
            {method === 'wallet' ? (
              <WalletForm
                initialSymbol={initialSymbol}
                onDeposit={deposit}
                onShowAddress={() => setMethod('address')}
                staging={writes.staging}
                walletAddress={wallet.address}
              />
            ) : (
              <AddressPanel
                address={address}
                onDone={() => onOpenChange(false)}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>

      <WriteConfirmDialog
        description={
          pending
            ? `${walletApprovalsLabel([pending.operation])}. Signed as the transaction source with this wallet: the treasury plays no part.`
            : null
        }
        onCancel={writes.cancel}
        onSubmit={writes.submit}
        pending={pending}
        submitting={writes.submitting}
      />
    </>
  )
}
