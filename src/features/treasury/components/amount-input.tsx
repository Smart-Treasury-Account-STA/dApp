'use client'

import { useEffect, useId, useState } from 'react'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAssetUnit } from '@/features/treasury/queries'
import { assetUnitProblem, formatAmount, readAmountField } from '@/lib/amount'
import { formatExactTokenAmount } from '@/lib/display'
import { cn } from '@/lib/utils'

/**
 * An amount typed in the asset's own unit ("5.5" XLM), held in the draft as
 * base units ("55000000").
 *
 * The text is the source of truth and the draft follows it: on every
 * keystroke, when the asset's decimals arrive, and when the asset (and so its
 * decimals) changes, the same text is read again. The draft therefore always
 * holds exactly what the field shows, or nothing while the text does not
 * parse or the decimals are unknown -- never an earlier value.
 *
 * Keep one instance per draft amount for its lifetime: a list of these must
 * be keyed by row identity, not position, or a removal would hand one row's
 * text to another.
 */
export function AmountInput({
  assetId,
  defaultText = '',
  label,
  onChange,
  onError,
  value,
}: {
  assetId: string
  /** The starting text, in the asset's unit ("0.5"). */
  defaultText?: string
  label: string
  /** Receives base units, or '' when the field holds no usable amount. */
  onChange: (units: string) => void
  /**
   * Receives the error the field shows, or null. An optional amount needs
   * it: '' alone does not tell "left empty" from "typed but unreadable".
   * Pass a stable function.
   */
  onError?: (error: string | null) => void
  /** The draft's current base units. */
  value: string
}) {
  const inputId = useId()
  const hintId = useId()
  const [text, setText] = useState(defaultText)
  const unit = useAssetUnit(assetId)
  const decimals =
    unit.state.status === 'ready' ? unit.state.unit.decimals : null
  const field = readAmountField(text, decimals)

  useEffect(() => {
    if (field.units !== value) onChange(field.units)
  }, [field.units, onChange, value])

  // While the decimals are still loading the field says so quietly; any
  // other reason it cannot convert is shown as the error it is.
  const problem = text.trim() === '' ? null : assetUnitProblem(unit.state)
  const error =
    unit.state.status === 'loading' ? field.error : (problem ?? field.error)
  useEffect(() => {
    onError?.(error)
  }, [error, onError])

  // The amount read back exactly, grouped ("10,000.00 USDC"): never cut to
  // the cent, and no base units, which mean nothing to the operator.
  const hint =
    error ??
    problem ??
    (unit.state.status === 'ready' && field.units !== ''
      ? `${formatExactTokenAmount(BigInt(field.units), unit.state.unit.decimals)} ${unit.state.unit.symbol}`
      : null)

  return (
    <div className="grid gap-2">
      <Label htmlFor={inputId}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input
          aria-describedby={hintId}
          aria-invalid={error !== null}
          autoComplete="off"
          id={inputId}
          inputMode="decimal"
          onChange={(event) => {
            const next = event.target.value
            setText(next)
            const units = readAmountField(next, decimals).units
            if (units !== value) onChange(units)
          }}
          value={text}
        />
        {unit.label ? (
          <span className="text-muted-foreground shrink-0 text-sm font-semibold">
            {unit.label}
          </span>
        ) : null}
      </div>
      <small
        className={cn(
          'min-h-4 text-xs',
          error ? 'text-danger' : 'text-muted-foreground'
        )}
        id={hintId}
      >
        {hint}
      </small>
    </div>
  )
}

/**
 * Base units shown in the asset's unit ("5.5 XLM"), with the exact base units
 * on hover. Falls back to base units, labelled as such, while the decimals
 * are unknown.
 */
export function AssetAmount({
  assetId,
  units,
}: {
  assetId: string
  units: bigint
}) {
  const unit = useAssetUnit(assetId)
  if (unit.state.status !== 'ready') {
    return <span>{units.toString()} base units</span>
  }
  return (
    <span title={`${units} units`}>
      {formatAmount(units, unit.state.unit.decimals)} {unit.state.unit.symbol}
    </span>
  )
}
