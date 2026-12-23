'use client'

import { useId } from 'react'
import type { ReactNode } from 'react'

import Link from 'next/link'

import { Calendar, ChevronDown } from 'lucide-react'

import { Menu, MenuRadioItem } from '@/components/shell/menu'
import { TokenMark } from '@/components/shell/token-mark'
import { formatAmountInput } from '@/features/payments/amount-input'
import { beneficiaryLabel } from '@/features/payments/beneficiary-options'
import type { Beneficiary } from '@/features/payments/beneficiary-options'
import { formatPlanDate } from '@/features/payments/pay-later-state'
import { tokenFacts } from '@/features/payments/payment-state'
import {
  REFERENCE_HELPER,
  referenceProblem,
} from '@/features/records/payment-records'
import {
  useAssetDecimals,
  useAssetHolding,
  useAssetRule,
} from '@/features/treasury/queries'
import { shortAddress } from '@/lib/display'
import type { ContractSet } from '@/lib/env'
import type { Token } from '@/lib/tokens'
import { cn } from '@/lib/utils'

/** The look of a field box, as the mockup: 48 px tall, 10 px corners, and
 * a 2 px primary border on focus (the side padding gives back the extra
 * pixel, so nothing moves). */
export const fieldBoxClass =
  'has-disabled:opacity-60 border-field-border bg-card focus-within:border-primary flex min-h-12 w-full items-center gap-2 rounded-[10px] border px-3.5 text-sm transition-colors focus-within:border-2 focus-within:px-[13px]'

/** A field's helper or its problem, under the control. */
export function FieldHelper({
  children,
  id,
  problem = false,
}: {
  children: ReactNode
  id?: string
  problem?: boolean
}) {
  return (
    <span
      className={cn(
        'min-h-4 text-xs leading-normal',
        problem ? 'text-danger' : 'text-muted-foreground'
      )}
      id={id}
    >
      {children}
    </span>
  )
}

/**
 * The amount, typed in the token's unit, with the symbol inside the box as
 * the mockup draws it. The text is the source of truth: the page converts
 * it with the token's decimals on every render, so a change of token
 * re-reads the same text, and nothing is converted on a guessed scale.
 * On blur the text is shown grouped ("1,200.00"), every digit kept.
 */
export function AmountField({
  decimals,
  disabled = false,
  helper,
  label,
  onTextChange,
  problem,
  symbol,
  text,
}: {
  /** The token's decimals, to show the amount grouped on blur. */
  decimals: number | null
  /** While a payment is being checked or signed. */
  disabled?: boolean
  helper: string
  label: string
  onTextChange: (text: string) => void
  /** Shown in place of the helper, in red. */
  problem: string | null
  symbol: string
  text: string
}) {
  const inputId = useId()
  const helperId = useId()
  return (
    <div className="grid gap-2">
      <label className="text-[13px] font-medium" htmlFor={inputId}>
        {label}
      </label>
      <div className={cn(fieldBoxClass, problem && 'border-danger')}>
        <input
          aria-describedby={helperId}
          aria-invalid={problem !== null}
          autoComplete="off"
          className="text-foreground placeholder:text-faint min-w-0 flex-1 bg-transparent py-2 text-base font-semibold tabular-nums outline-none placeholder:font-normal"
          disabled={disabled}
          id={inputId}
          inputMode="decimal"
          onBlur={() => {
            const shown = formatAmountInput(text, decimals)
            if (shown !== text) onTextChange(shown)
          }}
          onChange={(event) => onTextChange(event.target.value)}
          placeholder="0.00"
          value={text}
        />
        <span className="text-muted-foreground shrink-0 text-sm font-normal">
          {symbol}
        </span>
      </div>
      <FieldHelper id={helperId} problem={problem !== null}>
        {problem ?? helper}
      </FieldHelper>
    </div>
  )
}

/**
 * "Beneficiary": a button showing the chosen beneficiary's name over its
 * short address, opening the single-select dialog.
 */
export function BeneficiaryField({
  disabled = false,
  onPick,
  problem,
  value,
}: {
  disabled?: boolean
  onPick: () => void
  problem: string | null
  value: Beneficiary | null
}) {
  const labelId = useId()
  return (
    <div className="grid gap-2">
      <span className="text-[13px] font-medium" id={labelId}>
        Beneficiary
      </span>
      <button
        aria-haspopup="dialog"
        aria-labelledby={`${labelId} ${labelId}-value`}
        className={cn(
          fieldBoxClass,
          'min-h-14 cursor-pointer justify-between py-2 text-left focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60'
        )}
        disabled={disabled}
        onClick={onPick}
        type="button"
      >
        <span className="flex min-w-0 flex-col" id={`${labelId}-value`}>
          {value ? (
            <>
              <span
                className={cn(
                  'truncate font-medium',
                  value.name === null && 'font-mono'
                )}
              >
                {beneficiaryLabel(value)}
              </span>
              {value.name ? (
                <span className="text-muted-foreground font-mono text-xs">
                  {shortAddress(value.address)}
                </span>
              ) : null}
            </>
          ) : (
            <span className="text-faint">Select a beneficiary</span>
          )}
        </span>
        <ChevronDown
          aria-hidden
          className="text-muted-foreground shrink-0"
          size={16}
        />
      </button>
      {problem ? <FieldHelper problem>{problem}</FieldHelper> : null}
    </div>
  )
}

/**
 * A calendar date, as the mockup draws it: a box with a calendar icon,
 * the date ("Jan 1, 2027") and a chevron. The control is the browser's
 * own date input laid over the box, so the native picker, the keyboard
 * and screen readers all work, and no date library is added. The value
 * is `YYYY-MM-DD`, never turned into a local `Date`.
 */
export function DateField({
  disabled = false,
  helper,
  label,
  min,
  onChange,
  problem,
  value,
}: {
  disabled?: boolean
  helper: string | null
  label: string
  /** The earliest date that can be chosen, `YYYY-MM-DD`. */
  min: string
  onChange: (value: string) => void
  /** Shown in place of the helper, in red. */
  problem: string | null
  value: string
}) {
  const inputId = useId()
  const helperId = useId()
  const shown = helper !== null || problem !== null
  const display = value === '' ? null : formatPlanDate(value)
  return (
    <div className="grid gap-2">
      <label className="text-[13px] font-medium" htmlFor={inputId}>
        {label}
      </label>
      <div
        className={cn(
          fieldBoxClass,
          'relative cursor-pointer justify-between',
          problem && 'border-danger'
        )}
      >
        <span aria-hidden className="flex items-center gap-2.5">
          <Calendar
            className="text-muted-foreground"
            size={18}
            strokeWidth={1.8}
          />
          {display ? (
            <span className="font-medium tabular-nums">{display}</span>
          ) : (
            <span className="text-faint">Choose a date</span>
          )}
        </span>
        <ChevronDown
          aria-hidden
          className="text-muted-foreground shrink-0"
          size={16}
        />
        <input
          aria-describedby={shown ? helperId : undefined}
          aria-invalid={problem !== null}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          disabled={disabled}
          id={inputId}
          min={min}
          onChange={(event) => onChange(event.target.value)}
          onClick={(event) => {
            // Opens the picker wherever the box is clicked, not only on
            // the browser's own icon.
            try {
              event.currentTarget.showPicker()
            } catch {
              // Unsupported, or not allowed here: the input still works.
            }
          }}
          type="date"
          value={value}
        />
      </div>
      {shown ? (
        <FieldHelper id={helperId} problem={problem !== null}>
          {problem ?? helper}
        </FieldHelper>
      ) : null}
    </div>
  )
}

/**
 * "Internal reference (optional)": the creator's own words for a payment,
 * kept off chain. The page shows it to the creator only, and sends it with
 * the record (`referenceToSend`).
 */
export function ReferenceField({
  disabled = false,
  onChange,
  showHelper,
  value,
}: {
  disabled?: boolean
  onChange: (value: string) => void
  /** The several-beneficiaries board draws no helper. */
  showHelper: boolean
  value: string
}) {
  const inputId = useId()
  const helperId = useId()
  const problem = referenceProblem(value)
  return (
    <div className="grid gap-2">
      <label className="text-[13px] font-medium" htmlFor={inputId}>
        Internal reference{' '}
        <span className="text-muted-foreground font-normal">(optional)</span>
      </label>
      <div className={cn(fieldBoxClass, problem && 'border-danger')}>
        <input
          aria-describedby={showHelper || problem ? helperId : undefined}
          aria-invalid={problem !== null}
          autoComplete="off"
          className="text-foreground placeholder:text-faint min-w-0 flex-1 bg-transparent py-2 text-sm outline-none"
          disabled={disabled}
          id={inputId}
          onChange={(event) => onChange(event.target.value)}
          value={value}
        />
      </div>
      {showHelper || problem ? (
        <FieldHelper id={helperId} problem={problem !== null}>
          {problem ?? REFERENCE_HELPER}
        </FieldHelper>
      ) : null}
    </div>
  )
}

/**
 * The token, chosen in a menu of the supported tokens, each with its
 * balance and its limit. A token with no rule reads "Not enabled", and the
 * line under the field links to Security, where limits are set.
 */
export function TokenField({
  contracts,
  disabled = false,
  onChange,
  per,
  securityHref,
  source,
  tokens,
  value,
}: {
  contracts: ContractSet
  /** While a payment is being checked or signed. */
  disabled?: boolean
  onChange: (token: Token) => void
  per: 'payment' | 'beneficiary'
  securityHref: string
  /** The simulation source for the balance reads. */
  source: string
  tokens: readonly Token[]
  value: Token
}) {
  const labelId = useId()
  const helperId = useId()
  const facts = useTokenFacts(contracts, source, value, per)
  const notEnabled = facts.limit === 'Not enabled'

  return (
    <div className="grid gap-2">
      <span className="text-[13px] font-medium" id={labelId}>
        Token
      </span>
      <Menu
        panelClassName="w-[340px]"
        trigger={({ ariaProps, toggle }) => (
          <button
            {...ariaProps}
            aria-describedby={helperId}
            aria-labelledby={`${labelId} ${labelId}-value`}
            className={cn(
              fieldBoxClass,
              'cursor-pointer justify-between text-left focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60'
            )}
            disabled={disabled}
            onClick={toggle}
            type="button"
          >
            <span className="flex items-center gap-2.5" id={`${labelId}-value`}>
              <TokenMark size={24} symbol={value.symbol} />
              <span className="font-medium">{value.symbol}</span>
            </span>
            <ChevronDown
              aria-hidden
              className="text-muted-foreground shrink-0"
              size={16}
            />
          </button>
        )}
      >
        {(close) =>
          tokens.map((token) => (
            <TokenOption
              checked={token.contractId === value.contractId}
              contracts={contracts}
              key={token.contractId}
              onSelect={() => {
                onChange(token)
                close()
              }}
              per={per}
              source={source}
              token={token}
            />
          ))
        }
      </Menu>
      <FieldHelper id={helperId}>
        {facts.available} · {facts.limit}
        {notEnabled ? (
          <>
            {' · '}
            <Link className="text-info font-medium" href={securityHref}>
              Set a limit in Security
            </Link>
          </>
        ) : null}
      </FieldHelper>
    </div>
  )
}

function TokenOption({
  checked,
  contracts,
  onSelect,
  per,
  source,
  token,
}: {
  checked: boolean
  contracts: ContractSet
  onSelect: () => void
  per: 'payment' | 'beneficiary'
  source: string
  token: Token
}) {
  const facts = useTokenFacts(contracts, source, token, per)
  return (
    <MenuRadioItem checked={checked} onSelect={onSelect}>
      <TokenMark size={28} symbol={token.symbol} />
      <span className="flex min-w-0 flex-col">
        <span className="font-semibold">{token.symbol}</span>
        <span className="text-muted-foreground text-xs font-normal">
          {facts.available}
        </span>
        <span className="text-muted-foreground text-xs font-normal">
          {facts.limit}
        </span>
      </span>
    </MenuRadioItem>
  )
}

function useTokenFacts(
  contracts: ContractSet,
  source: string,
  token: Token,
  per: 'payment' | 'beneficiary'
) {
  return tokenFacts({
    holding: useAssetHolding(source, contracts, token.contractId),
    rule: useAssetRule(contracts.policyEngine, token.contractId),
    decimals: useAssetDecimals(token.contractId),
    per,
  })
}
