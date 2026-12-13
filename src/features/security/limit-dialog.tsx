'use client'

import { useState } from 'react'

import { Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AmountInput } from '@/features/treasury/components/amount-input'
import { useAssetRule, useAssetUnit } from '@/features/treasury/queries'
import { validateAssetRuleDraft } from '@/features/treasury/writeDrafts'
import { assetUnitProblem, formatAmount } from '@/lib/amount'
import { walletApprovalsLabel } from '@/lib/display'
import type { ContractSet } from '@/lib/env'
import { errorMessage } from '@/lib/errorMessage'
import type { Token } from '@/lib/tokens'
import { setAssetRuleOperation } from '@/lib/treasuryWrites'
import type { WriteOperation } from '@/lib/treasuryWrites'

/**
 * The limit field for one token. Builds `set_asset_rule` (enabled, with the
 * cap in base units converted with the token's own decimals) and hands it
 * to the Security page's write pipeline; it signs nothing itself.
 */
export function LimitDialog({
  contracts,
  onCancel,
  onContinue,
  staging,
  token,
}: {
  contracts: ContractSet
  onCancel: () => void
  onContinue: (operation: WriteOperation) => void
  staging: boolean
  token: Token | null
}) {
  return (
    <Dialog onOpenChange={(open) => !open && onCancel()} open={token !== null}>
      <DialogContent className="max-w-[480px] gap-5">
        {token ? (
          // Keyed by token: the field's text starts from that token's
          // current limit and never carries over to another.
          <LimitForm
            contracts={contracts}
            key={token.contractId}
            onContinue={onContinue}
            staging={staging}
            token={token}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function LimitForm({
  contracts,
  onContinue,
  staging,
  token,
}: {
  contracts: ContractSet
  onContinue: (operation: WriteOperation) => void
  staging: boolean
  token: Token
}) {
  const unit = useAssetUnit(token.contractId)
  const rule = useAssetRule(contracts.policyEngine, token.contractId).data
  const decimals =
    unit.state.status === 'ready' ? unit.state.unit.decimals : null
  const currentText =
    rule?.enabled && decimals !== null
      ? formatAmount(rule.maxSingleTransfer, decimals)
      : ''
  const [units, setUnits] = useState('')
  const [error, setError] = useState<string | null>(null)

  const problem = assetUnitProblem(unit.state)
  const operation =
    unit.state.status === 'ready' && units !== ''
      ? setAssetRuleOperation({
          asset: token.contractId,
          enabled: true,
          maxSingleTransfer: units,
          unit: unit.state.unit,
          contracts,
        })
      : null

  function onSubmit() {
    setError(null)
    try {
      validateAssetRuleDraft({
        asset: token.contractId,
        enabled: true,
        maxSingleTransfer: units,
      })
      if (!operation) throw new Error(problem ?? 'Enter a limit.')
      onContinue(operation)
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="text-xl">
          {token.symbol} limit per payment
        </DialogTitle>
        <DialogDescription className="leading-normal">
          The limit applies to each payment, and to each recipient of a split.
          It is not a daily or monthly limit.
        </DialogDescription>
      </DialogHeader>

      <AmountInput
        assetId={token.contractId}
        defaultText={currentText}
        label="Limit per payment"
        onChange={setUnits}
        value={units}
      />
      {error ? <p className="text-danger -mt-2 text-xs">{error}</p> : null}

      <div className="border-muted flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <span className="text-muted-foreground text-[13px]">
          {operation ? walletApprovalsLabel([operation]) : null}
        </span>
        <Button
          className="h-11 rounded-[10px] px-5"
          disabled={operation === null || staging}
          onClick={onSubmit}
        >
          {staging ? <Loader2 className="size-4 animate-spin" /> : null}
          {staging ? 'Checking…' : 'Continue'}
        </Button>
      </div>
    </>
  )
}
