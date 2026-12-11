'use client'

import { Copy, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { supportedTokens } from '@/lib/tokens'

/**
 * "Deposit funds", by the treasury's address only: anyone can send to it
 * from any wallet. Depositing from the connected wallet (a token transfer
 * this dApp would build) arrives in slice 2.
 */
export function DepositDialog({
  address,
  onOpenChange,
  open,
}: {
  address: string
  onOpenChange: (open: boolean) => void
  open: boolean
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
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-[480px] gap-5">
        <DialogHeader>
          <DialogTitle className="text-xl">Deposit funds</DialogTitle>
          <DialogDescription className="text-neutral leading-[1.55]">
            Send {symbols} to this address from any Stellar wallet.
          </DialogDescription>
        </DialogHeader>

        <div className="border-border bg-card-subtle flex flex-col gap-3 rounded-[10px] border p-3.5">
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
            Send only {symbols} on the Stellar network. Some exchanges
            can&apos;t send to contract addresses (C…) yet.
          </span>
        </div>

        <div className="border-muted flex justify-end border-t pt-4">
          <Button
            className="h-11 rounded-[10px] px-[22px]"
            onClick={() => onOpenChange(false)}
          >
            Done
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
