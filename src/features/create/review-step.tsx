'use client'

import type { ReactNode } from 'react'

import { useQueries } from '@tanstack/react-query'
import { Check, Lock, PenLine } from 'lucide-react'

import { RoleBadge } from '@/components/shell/role-badge'
import { Button } from '@/components/ui/button'
import { WriteWarningList } from '@/features/treasury/components/write-confirm-dialog'
import { assetDecimalsQuery } from '@/features/treasury/queries'
import { type AssetUnit, formatAmount } from '@/lib/amount'
import { DEPLOY_NOT_CONFIGURED } from '@/lib/deployConfig'
import { shortAddress } from '@/lib/display'
import { errorMessage } from '@/lib/errorMessage'
import { guardianThreshold } from '@/lib/guardians'
import { supportedTokens } from '@/lib/tokens'

import { approvalSteps, approvalsSentence } from './approvals'
import type { CreateTreasuryForm } from './form'
import { useFactoryCheck, useRelayerSessionProbe } from './queries'
import { reviewWarnings, reviewWrites } from './review-writes'
import {
  StepHeading,
  WizardFooter,
  wizardPrimaryClass,
  wizardTextButtonClass,
} from './wizard-chrome'

function Row({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="border-muted flex flex-wrap gap-x-4 gap-y-1.5 border-b p-4 last:border-b-0">
      <dt className="text-muted-foreground flex-[0_0_180px] text-[13px]">
        {label}
      </dt>
      <dd className="m-0 flex flex-[1_1_260px] flex-col gap-1.5 text-sm font-medium">
        {children}
      </dd>
    </div>
  )
}

/** A permanent admin role: grey, with a lock. */
function PermanentPill({ children }: { children: ReactNode }) {
  return (
    <span className="bg-segment-track text-neutral inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium">
      <Lock aria-hidden size={12} />
      {children}
    </span>
  )
}

/** Step 4: what will be signed, with full guardian addresses, each payment
 * limit as an exact amount, the factory check and the write warnings. This
 * screen is the confirm step for the guardian, payment and limit writes.
 * `form` is the effective form (no guardians or no limits when skipped). */
export function ReviewStep({
  createError,
  form,
  onBack,
  onCreate,
  owner,
}: {
  createError: string | null
  form: CreateTreasuryForm
  onBack: () => void
  onCreate: () => void
  owner: string
}) {
  const session = useRelayerSessionProbe()
  const factory = useFactoryCheck(owner)

  const needsSession = !(
    session.data?.active === true && session.data.subject === owner
  )
  const steps = approvalSteps({
    needsSession,
    guardianCount: form.guardians.length,
    limitCount: form.limits.length,
  })

  // A limit is confirmed as an amount in its token's unit, so each token's
  // decimals are read again here; the symbol is the app's own.
  const tokens = supportedTokens()
  const decimals = useQueries({
    queries: form.limits.map((limit) => assetDecimalsQuery(limit.asset)),
  })
  const units: Record<string, AssetUnit | undefined> = {}
  form.limits.forEach((limit, index) => {
    const read = decimals[index]?.data
    if (read === undefined) return
    units[limit.asset] = {
      decimals: read,
      symbol:
        tokens.find((token) => token.contractId === limit.asset)?.symbol ??
        limit.asset,
    }
  })
  const unitsUnreadable = decimals.some(
    (query) => query.isError && query.data === undefined
  )
  const tokensWithoutLimit = tokens.filter(
    (token) => !form.limits.some((limit) => limit.asset === token.contractId)
  )

  const writes = reviewWrites(form, units)
  const warnings = writes ? reviewWarnings(writes, owner, owner) : []

  const blocked =
    DEPLOY_NOT_CONFIGURED ||
    session.data?.available === false ||
    !factory.isSuccess ||
    writes === null
  const count = form.guardians.length

  return (
    <section className="flex flex-col gap-6">
      <StepHeading title="Review and create">
        <p className="text-muted-foreground m-0 text-sm leading-normal">
          Check these details before you approve in your wallet.
        </p>
      </StepHeading>

      <dl className="border-muted m-0 rounded-xl border">
        <Row label="Treasury name">
          <span>{form.name}</span>
        </Row>
        <Row label="Your wallet">
          <span className="font-mono text-[13px] font-normal">
            {shortAddress(owner)}
          </span>
          <span className="flex flex-wrap gap-1.5">
            <RoleBadge role="Owner" size="md" />
            <RoleBadge role="Signer" size="md" />
          </span>
          <PermanentPill>Rules admin · permanent</PermanentPill>
          <PermanentPill>Recovery admin · permanent</PermanentPill>
        </Row>
        <Row label="Guardians">
          {count === 0 ? (
            <>
              <span>None</span>
              <span className="text-muted-foreground text-[13px] font-normal">
                No one can recover this treasury if your wallet is lost
              </span>
            </>
          ) : (
            <>
              {form.guardians.map((guardian) => (
                <span
                  className="flex flex-wrap gap-x-3 gap-y-0.5"
                  key={guardian.address}
                >
                  <span className="w-[140px]">{guardian.name}</span>
                  <code className="text-muted-foreground min-w-0 flex-1 text-[13px] font-normal break-all">
                    {guardian.address}
                  </code>
                </span>
              ))}
              <span className="text-muted-foreground text-[13px] font-normal">
                Active about 24 hours after creation
              </span>
              <span className="text-muted-foreground text-[13px] font-normal">
                Recovery will need {guardianThreshold(count)} of {count}
              </span>
            </>
          )}
        </Row>
        <Row label="Payment limits">
          {form.limits.length === 0 ? (
            <>
              <span>None</span>
              <span className="text-muted-foreground text-[13px] font-normal">
                Payments stay off until you set limits on Security.
              </span>
            </>
          ) : (
            <>
              {form.limits.map((limit) => {
                const unit = units[limit.asset]
                return (
                  <span className="tabular-nums" key={limit.asset}>
                    {unit
                      ? `${formatAmount(BigInt(limit.maxSingleTransfer), unit.decimals)} ${unit.symbol} per payment`
                      : 'Reading this token…'}
                  </span>
                )
              })}
              <span className="text-muted-foreground text-[13px] font-normal">
                Applies to each payment, and to each recipient of a split
              </span>
              {tokensWithoutLimit.length > 0 ? (
                <span className="text-muted-foreground text-[13px] font-normal">
                  No limit for{' '}
                  {tokensWithoutLimit.map((token) => token.symbol).join(', ')}:
                  off until you set one on Security
                </span>
              ) : null}
            </>
          )}
        </Row>
      </dl>

      <div className="bg-hero text-hero-foreground flex items-start gap-3 rounded-xl p-4 text-sm leading-[1.55]">
        <Lock aria-hidden className="text-hero-icon shrink-0" size={20} />
        <span>This wallet will manage rules and guardians permanently.</span>
      </div>

      <WriteWarningList warnings={warnings} />

      <div className="flex flex-col gap-2 text-[13px]">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <span className="text-neutral flex items-center gap-2">
            <PenLine aria-hidden className="shrink-0" size={15} />
            {approvalsSentence(steps)}
          </span>
          {factory.isSuccess ? (
            <span className="text-success inline-flex items-center gap-1.5 font-medium">
              <Check aria-hidden size={15} strokeWidth={2.4} />
              Code verified
            </span>
          ) : factory.isError ? null : (
            <span className="text-muted-foreground">
              Verifying the treasury code…
            </span>
          )}
        </div>
        {factory.isError ? (
          <span className="text-danger" role="alert">
            {errorMessage(factory.error)}
          </span>
        ) : null}
        {unitsUnreadable ? (
          <span className="text-danger" role="alert">
            Could not read a token&apos;s decimals, so its limit cannot be
            confirmed. Go back and open this step again.
          </span>
        ) : null}
        {createError ? (
          <span className="text-danger" role="alert">
            {createError}
          </span>
        ) : null}
      </div>

      <WizardFooter
        start={
          <button
            className={wizardTextButtonClass}
            onClick={onBack}
            type="button"
          >
            Back
          </button>
        }
      >
        <Button
          className={wizardPrimaryClass}
          disabled={blocked}
          onClick={onCreate}
          type="button"
        >
          <PenLine aria-hidden size={17} />
          Create treasury
        </Button>
      </WizardFooter>
    </section>
  )
}
