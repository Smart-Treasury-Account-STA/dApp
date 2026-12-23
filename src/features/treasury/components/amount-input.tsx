'use client'

import { useEffect, useId, useState } from 'react'
import type { ReactNode } from 'react'

import { Label } from '@/components/ui/label'
import { useAssetUnit } from '@/features/treasury/queries'
import { assetUnitProblem, formatAmount, readAmountField } from '@/lib/amount'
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
  layout = 'stacked',
  onChange,
  onError,
  value,
}: {
  assetId: string
  /** The starting text, in the asset's unit ("0.5"). */
  defaultText?: string
  label: ReactNode
  /**
   * `stacked`: the label above a full-width box, for dialogs. `inline`: the
   * label beside a 180 px box, for a row of a list.
   */
  layout?: 'stacked' | 'inline'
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

  // Only what is wrong is said under the box: the value itself is the
  // readback, as the mockup's limit row.
  const message = error ?? problem

  const box = (
    <div
      className={cn(
        'bg-card focus-within:border-primary focus-within:ring-primary/20 flex items-center gap-2 rounded-lg border px-3 transition-colors focus-within:ring-3',
        error ? 'border-danger' : 'border-field-border',
        layout === 'inline' ? 'h-10 w-[180px]' : 'h-11 w-full'
      )}
    >
      <input
        aria-describedby={message ? hintId : undefined}
        aria-invalid={error !== null}
        autoComplete="off"
        className={cn(
          'text-foreground placeholder:text-faint min-w-0 flex-1 bg-transparent font-semibold tabular-nums outline-none',
          layout === 'inline' ? 'text-sm' : 'text-[15px]'
        )}
        id={inputId}
        inputMode="decimal"
        onChange={(event) => {
          const next = event.target.value
          setText(next)
          const units = readAmountField(next, decimals).units
          if (units !== value) onChange(units)
        }}
        placeholder="0.00"
        value={text}
      />
      {unit.label ? (
        <span className="text-muted-foreground shrink-0 text-xs">
          {unit.label}
        </span>
      ) : null}
    </div>
  )
  const hint = message ? (
    <small
      className={cn('text-xs', error ? 'text-danger' : 'text-muted-foreground')}
      id={hintId}
    >
      {message}
    </small>
  ) : null

  if (layout === 'inline') {
    return (
      <div className="grid justify-items-end gap-1.5">
        <div className="flex items-center gap-3">
          <Label className="font-normal" htmlFor={inputId}>
            {label}
          </Label>
          {box}
        </div>
        {hint}
      </div>
    )
  }

  return (
    <div className="grid gap-1.5">
      <Label htmlFor={inputId}>{label}</Label>
      {box}
      {hint}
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
