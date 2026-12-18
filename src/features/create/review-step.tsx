'use client'

import type { ReactNode } from 'react'

import { useQueries } from '@tanstack/react-query'
import { BadgeCheck, ShieldAlert } from 'lucide-react'

import { RoleBadge } from '@/components/shell/role-badge'
import { Badge } from '@/components/ui/badge'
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

function Row({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="border-muted grid grid-cols-[160px_1fr] gap-4 border-b py-4 last:border-b-0 max-sm:grid-cols-1 max-sm:gap-1.5">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="m-0 flex flex-col gap-1.5 text-sm">{children}</dd>
    </div>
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
      <div className="flex flex-col gap-2">
        <h2 className="m-0 text-xl font-semibold">Review and create</h2>
        <p className="text-muted-foreground m-0 text-sm">
          Check these details before you approve in your wallet.
        </p>
      </div>

      <dl className="border-border m-0 rounded-xl border px-5">
        <Row label="Treasury name">
          <span className="font-semibold">{form.name}</span>
        </Row>
        <Row label="Your wallet">
          <span className="font-mono">{shortAddress(owner)}</span>
          <span className="flex flex-wrap gap-1.5">
            <RoleBadge role="Owner" size="md" />
            <RoleBadge role="Signer" size="md" />
            <Badge variant="info">Rules admin · permanent</Badge>
            <Badge variant="info">Recovery admin · permanent</Badge>
          </span>
        </Row>
        <Row label="Guardians">
          {count === 0 ? (
            <>
              <span className="font-semibold">None</span>
              <span className="text-muted-foreground">
                No one can recover this treasury if your wallet is lost
              </span>
            </>
          ) : (
            <>
              {form.guardians.map((guardian) => (
                <span className="flex flex-col" key={guardian.address}>
                  <span className="font-semibold">{guardian.name}</span>
                  <code className="text-xs break-all">{guardian.address}</code>
                </span>
              ))}
              <span className="text-muted-foreground">
                Active about 24 hours after creation
              </span>
              <span className="text-muted-foreground">
                Recovery will need {guardianThreshold(count)} of {count}
              </span>
            </>
          )}
        </Row>
        <Row label="Payment limits">
          {form.limits.length === 0 ? (
            <>
              <span className="font-semibold">None</span>
              <span className="text-muted-foreground">
                Payments stay off until you set limits on Security.
              </span>
            </>
          ) : (
            <>
              {form.limits.map((limit) => {
                const unit = units[limit.asset]
                return (
                  <span className="font-semibold" key={limit.asset}>
                    {unit
                      ? `${formatAmount(BigInt(limit.maxSingleTransfer), unit.decimals)} ${unit.symbol} per payment`
                      : 'Reading this token…'}
                  </span>
                )
              })}
              <span className="text-muted-foreground">
                Applies to each payment, and to each recipient of a split
              </span>
              {tokensWithoutLimit.length > 0 ? (
                <span className="text-muted-foreground">
                  No limit for{' '}
                  {tokensWithoutLimit.map((token) => token.symbol).join(', ')}:
                  off until you set one on Security
                </span>
              ) : null}
            </>
          )}
        </Row>
      </dl>

      <div className="bg-hero text-hero-foreground flex items-start gap-3 rounded-xl p-4 text-sm">
        <ShieldAlert aria-hidden className="mt-0.5 shrink-0" size={18} />
        <span>This wallet will manage rules and guardians permanently.</span>
      </div>

      <WriteWarningList warnings={warnings} />

      <div className="flex flex-col gap-2 text-sm">
        <span>{approvalsSentence(steps)}</span>
        {factory.isSuccess ? (
          <span className="bg-success-soft text-success inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-[3px] text-xs font-medium">
            <BadgeCheck aria-hidden size={14} />
            Code verified
          </span>
        ) : factory.isError ? (
          <span className="text-danger" role="alert">
            {errorMessage(factory.error)}
          </span>
        ) : (
          <span className="text-muted-foreground text-xs">
            Verifying the treasury code…
          </span>
        )}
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

      <div className="flex justify-between gap-3">
        <Button onClick={onBack} type="button" variant="secondary">
          Back
        </Button>
        <Button disabled={blocked} onClick={onCreate} type="button">
          Create treasury
        </Button>
      </div>
    </section>
  )
}
