'use client'

import { useId } from 'react'
import type { ReactNode } from 'react'

import Link from 'next/link'

import { ChevronDown } from 'lucide-react'

import { Menu, MenuRadioItem } from '@/components/shell/menu'
import { TokenMark } from '@/components/shell/token-mark'
import { tokenFacts } from '@/features/payments/payment-state'
import {
  useAssetDecimals,
  useAssetHolding,
  useAssetRule,
} from '@/features/treasury/queries'
import type { ContractSet } from '@/lib/env'
import type { Token } from '@/lib/tokens'
import { cn } from '@/lib/utils'

/** The look of a field box: an 8 px control, primary border on focus. */
export const fieldBoxClass =
  'has-disabled:opacity-60 border-input bg-card focus-within:border-primary focus-within:ring-primary/20 flex min-h-11 w-full items-center gap-2 rounded-lg border px-3 text-sm transition-colors focus-within:ring-3'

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
 */
export function AmountField({
  disabled = false,
  helper,
  label,
  onTextChange,
  problem,
  symbol,
  text,
}: {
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
    <div className="grid gap-1.5">
      <label className="text-sm font-medium" htmlFor={inputId}>
        {label}
      </label>
      <div className={cn(fieldBoxClass, problem && 'border-danger')}>
        <input
          aria-describedby={helperId}
          aria-invalid={problem !== null}
          autoComplete="off"
          className="text-foreground placeholder:text-faint min-w-0 flex-1 bg-transparent py-2 text-[15px] tabular-nums outline-none"
          disabled={disabled}
          id={inputId}
          inputMode="decimal"
          onChange={(event) => onTextChange(event.target.value)}
          placeholder="0.00"
          value={text}
        />
        <span className="text-muted-foreground shrink-0 text-sm font-semibold">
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
    <div className="grid gap-1.5">
      <span className="text-sm font-medium" id={labelId}>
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
              'focus-visible:border-primary focus-visible:ring-primary/20 cursor-pointer justify-between text-left focus-visible:ring-3 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60'
            )}
            disabled={disabled}
            onClick={toggle}
            type="button"
          >
            <span className="flex items-center gap-2.5" id={`${labelId}-value`}>
              <TokenMark size={20} symbol={value.symbol} />
              <span className="font-semibold">{value.symbol}</span>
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
