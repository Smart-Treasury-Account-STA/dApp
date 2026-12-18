'use client'

import { useCallback, useState } from 'react'

import { useWatch } from 'react-hook-form'

import { TokenLabel } from '@/components/shell/token-mark'
import { Button } from '@/components/ui/button'
import { AmountInput } from '@/features/treasury/components/amount-input'
import { useAssetUnit } from '@/features/treasury/queries'
import { assetUnitProblem, formatAmount } from '@/lib/amount'
import { type Token, supportedTokens } from '@/lib/tokens'

import { type CreateFormApi, limitProblem } from './form'
import { withLimit } from './wizard-state'

const SKIP_TOOLTIP =
  'Without a limit, this treasury cannot pay until you set limits on Security.'

/**
 * Step 3: the limit per payment of each supported token, all optional. A
 * token left empty gets no limit and stays not enabled; with no limit at all
 * the treasury is created with payments off. Skip keeps what was typed in
 * form state and goes on to Review without any limit.
 */
export function LimitsStep({
  form,
  onBack,
  onContinue,
  onSkip,
}: {
  form: CreateFormApi
  onBack: () => void
  onContinue: () => void
  onSkip: () => void
}) {
  const tokens = supportedTokens()
  const limits = useWatch({ control: form.control, name: 'limits' }) ?? []
  // Tokens whose field shows an error: text that is not an amount is not
  // "no limit", so Continue waits until it is fixed or cleared.
  const [unreadable, setUnreadable] = useState<ReadonlySet<string>>(new Set())

  const markUnreadable = useCallback((asset: string, bad: boolean) => {
    setUnreadable((current) => {
      if (current.has(asset) === bad) return current
      const next = new Set(current)
      if (bad) next.add(asset)
      else next.delete(asset)
      return next
    })
  }, [])

  function setLimit(asset: string, units: string) {
    form.setValue(
      'limits',
      withLimit(
        form.getValues('limits'),
        asset,
        units,
        tokens.map((token) => token.contractId)
      ),
      { shouldDirty: true }
    )
  }

  const blocked =
    unreadable.size > 0 ||
    limits.some((limit) => limitProblem(limit.maxSingleTransfer) !== null)

  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="m-0 flex items-center gap-2 text-xl font-semibold">
          Set payment limits
          <span className="text-muted-foreground text-sm font-normal">
            Optional
          </span>
        </h2>
        <p className="text-muted-foreground m-0 text-sm leading-relaxed">
          Set the maximum for a single payment in each token. The limit applies
          to each payment, and to each recipient of a split. It is not a daily
          or monthly limit.
        </p>
      </div>

      {tokens.map((token) => (
        <LimitRow
          key={token.contractId}
          onChange={setLimit}
          onUnreadable={markUnreadable}
          stored={
            limits.find((limit) => limit.asset === token.contractId)
              ?.maxSingleTransfer ?? ''
          }
          token={token}
        />
      ))}

      <div className="bg-card-subtle text-muted-foreground flex flex-col gap-1.5 rounded-xl p-4 text-sm">
        <span>
          A token left empty stays off. With no limit at all, payments stay off
          until you set limits on Security.
        </span>
        <span>
          To pay, a treasury also needs funds and at least one beneficiary
          (Members).
        </span>
      </div>

      <div className="flex flex-wrap justify-between gap-3">
        <Button onClick={onBack} type="button" variant="secondary">
          Back
        </Button>
        <div className="flex gap-3">
          <Button
            onClick={onSkip}
            title={SKIP_TOOLTIP}
            type="button"
            variant="ghost"
          >
            Skip for now
          </Button>
          <Button disabled={blocked} onClick={onContinue} type="button">
            Continue
          </Button>
        </div>
      </div>
    </section>
  )
}

function LimitRow({
  onChange,
  onUnreadable,
  stored,
  token,
}: {
  onChange: (asset: string, units: string) => void
  onUnreadable: (asset: string, bad: boolean) => void
  /** The limit in form state, in base units; '' when the token has none. */
  stored: string
  token: Token
}) {
  const unit = useAssetUnit(token.contractId)
  const asset = token.contractId
  const onError = useCallback(
    (error: string | null) => onUnreadable(asset, error !== null),
    [asset, onUnreadable]
  )
  const problem = stored === '' ? null : limitProblem(stored)

  return (
    <div className="border-border grid grid-cols-[1fr_minmax(0,260px)] items-start gap-4 rounded-xl border p-4 max-sm:grid-cols-1">
      <TokenLabel name={token.name} symbol={token.symbol} />
      {unit.state.status === 'ready' ? (
        <div className="flex flex-col gap-1">
          {/* Mounted only once the decimals are known, with the stored limit
           * as its text: an amount field that cannot convert yet reports ''
           * and would erase a limit restored from Back or from a draft. */}
          <AmountInput
            assetId={asset}
            defaultText={
              /^\d+$/.test(stored)
                ? formatAmount(BigInt(stored), unit.state.unit.decimals)
                : ''
            }
            label={`${token.symbol} limit per payment`}
            onChange={(units) => onChange(asset, units)}
            onError={onError}
            value={stored}
          />
          {problem ? (
            <span className="text-danger text-xs" role="alert">
              {problem}
            </span>
          ) : null}
        </div>
      ) : (
        <span className="text-muted-foreground text-sm">
          {assetUnitProblem(unit.state)}
        </span>
      )}
    </div>
  )
}
