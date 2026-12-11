'use client'

import { useState } from 'react'
import type { ReactNode } from 'react'

import { PageHeading } from '@/components/shell/page-heading'
import { TokenLabel } from '@/components/shell/token-mark'
import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Button } from '@/components/ui/button'
import { FreezeDialog } from '@/features/security/emergency-dialog'
import { LimitDialog } from '@/features/security/limit-dialog'
import {
  emergencyState,
  limitAccess,
  limitRowState,
} from '@/features/security/security-state'
import type { EmergencyAction } from '@/features/security/security-state'
import { useStagedWrite } from '@/features/security/use-staged-write'
import { WriteConfirmDialog } from '@/features/treasury/components/write-confirm-dialog'
import {
  useAssetDecimals,
  useAssetRule,
  useTreasuryAuthority,
  useTreasurySnapshot,
} from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { walletApprovalsLabel } from '@/lib/display'
import type { ContractSet } from '@/lib/env'
import { simulationSourceAddress } from '@/lib/simulationSource'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import {
  freezeOperation,
  pauseOperation,
  unpauseOperation,
} from '@/lib/treasuryWrites'
import type { WriteOperation } from '@/lib/treasuryWrites'
import { cn } from '@/lib/utils'
import { useWallet } from '@/providers/wallet-provider'

const card =
  'border-border bg-card flex flex-col rounded-2xl border p-6 max-sm:p-4'

function LimitRowView({
  contracts,
  disabled,
  editable,
  last,
  onEdit,
  token,
}: {
  contracts: ContractSet
  disabled: boolean
  editable: boolean
  last: boolean
  onEdit: () => void
  token: Token
}) {
  const ruleQuery = useAssetRule(contracts.policyEngine, token.contractId)
  const decimalsQuery = useAssetDecimals(token.contractId)
  const row = limitRowState(ruleQuery, decimalsQuery)

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3.5',
        !last && 'border-muted border-b'
      )}
    >
      <span className="flex-[1_1_160px]">
        <TokenLabel name={token.name} symbol={token.symbol} />
      </span>
      <span className="flex flex-col items-end gap-0.5">
        <span className="text-muted-foreground text-xs">Limit per payment</span>
        {row.kind === 'limit' ? (
          <span className="text-[15px] font-semibold tabular-nums">
            {row.amount} {token.symbol}
          </span>
        ) : row.kind === 'not-enabled' ? (
          <span className="text-muted-foreground text-[15px] font-semibold">
            Not enabled
          </span>
        ) : row.kind === 'unreadable' ? (
          <span className="text-warning text-sm font-medium">
            Could not read this limit
          </span>
        ) : (
          <span className="text-faint text-[15px] font-semibold">…</span>
        )}
      </span>
      {editable ? (
        <Button
          disabled={disabled}
          onClick={onEdit}
          size="sm"
          variant="outline"
        >
          Edit
        </Button>
      ) : null}
    </div>
  )
}

function EmergencyRow({
  action,
  children,
  description,
  tag,
  title,
}: {
  action?: ReactNode
  children?: ReactNode
  description: ReactNode
  tag?: ReactNode
  title: ReactNode
}) {
  return (
    <div className="border-muted flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t py-3.5">
      <div className="flex flex-[1_1_320px] flex-col gap-1">
        <span className="flex items-center gap-2.5">
          <span className="text-sm font-semibold">{title}</span>
          {tag}
        </span>
        <span className="text-muted-foreground text-[13px] leading-normal">
          {description}
        </span>
        {children}
      </div>
      {action}
    </div>
  )
}

/**
 * Security, as `Security.dc.html` (owner) and `SecuritySigner.dc.html`
 * (anyone else): the per-token payment limits and the emergency controls.
 * Protection, recovery and "Revoke all automations" are not built yet
 * (slice 4, or awaiting a decision) and are not shown.
 *
 * Without a wallet the page still reads everything, and each write button
 * opens the wallet chooser instead of failing.
 */
export function SecurityPage() {
  const { contracts, record } = useTreasuryContext()
  const { wallet } = useWallet()
  const connectWallet = useConnectWallet()
  const source = simulationSourceAddress(wallet.address)
  const snapshotQuery = useTreasurySnapshot(source, contracts)
  // The smart account's current owner, which `pause`, `unpause` and
  // `freeze` check. A guardian recovery can change it, so it is read here
  // rather than taken from the registry.
  const authorityQuery = useTreasuryAuthority(source, contracts)
  const owner = authorityQuery.data?.owner

  const writes = useStagedWrite({
    contracts,
    currentVersion: snapshotQuery.data?.policyVersion ?? 1,
    wallet,
  })
  const [editing, setEditing] = useState<Token | null>(null)
  const [freezing, setFreezing] = useState<WriteOperation | null>(null)

  const access = limitAccess(wallet.address, record.ownerAddress)
  const emergency = emergencyState({
    walletAddress: wallet.address,
    status: { status: snapshotQuery.status, data: snapshotQuery.data?.status },
    owner: { status: authorityQuery.status, data: owner },
  })
  const busy = writes.staging || writes.submitting
  const tokens = supportedTokens()

  function runAction(action: EmergencyAction) {
    if (emergency.kind === 'connect') {
      void connectWallet()
      return
    }
    if (emergency.kind !== 'owner' || !wallet.address) return
    if (action === 'freeze') {
      setFreezing(freezeOperation({ contracts }))
      return
    }
    // `caller` must be the owner; in the 'owner' state it is this wallet.
    const operation =
      action === 'pause'
        ? pauseOperation({ owner: wallet.address, contracts })
        : unpauseOperation({ owner: wallet.address, contracts })
    writes.stage({
      operation,
      ownerAddress: owner ?? null,
      labels:
        action === 'pause'
          ? {
              confirmedTitle: 'Treasury paused',
              submittedTitle: 'Pause submitted',
            }
          : {
              confirmedTitle: 'Treasury resumed',
              submittedTitle: 'Resume submitted',
            },
    })
  }

  const actionRows: Record<EmergencyAction, ReactNode> = {
    pause: (
      <EmergencyRow
        action={
          <Button
            disabled={busy}
            onClick={() => runAction('pause')}
            variant="outline"
          >
            Pause
          </Button>
        }
        description="Stops all payments and scheduled payments until you resume. Deposits still arrive."
        key="pause"
        tag={
          <span className="text-success text-xs font-semibold">Reversible</span>
        }
        title="Pause payments"
      />
    ),
    resume: (
      <EmergencyRow
        action={
          <Button
            disabled={busy}
            onClick={() => runAction('resume')}
            variant="outline"
          >
            Resume
          </Button>
        }
        description="Payments and scheduled payments are stopped until you resume. Deposits still arrive."
        key="resume"
        tag={
          <span className="text-success text-xs font-semibold">Reversible</span>
        }
        title="Payments paused"
      />
    ),
    freeze: (
      <EmergencyRow
        action={
          <Button
            className="text-danger border-danger/40"
            disabled={busy}
            onClick={() => runAction('freeze')}
            variant="outline"
          >
            Freeze
          </Button>
        }
        description="Stops all payments and scheduled payments, like Pause, but only a guardian recovery can lift it. Deposits still arrive."
        key="freeze"
        tag={
          <span className="text-danger text-xs font-semibold">
            Irreversible
          </span>
        }
        title="Freeze treasury"
      />
    ),
  }

  return (
    <>
      <PageHeading subtitle="Payment limits and emergency controls.">
        Security
      </PageHeading>

      <section aria-label="Payment limits" className={cn(card, 'gap-4')}>
        <h2 className="m-0 text-base font-semibold">Payment limits</h2>
        <div className="border-muted flex flex-col rounded-xl border">
          {tokens.map((token, index) => (
            <LimitRowView
              contracts={contracts}
              disabled={busy}
              // Read only for anyone but the creator; without a wallet, Edit
              // opens the wallet chooser first.
              editable={access !== 'read-only'}
              key={token.contractId}
              last={index === tokens.length - 1}
              onEdit={
                access === 'connect'
                  ? () => void connectWallet()
                  : () => setEditing(token)
              }
              token={token}
            />
          ))}
        </div>
        <span className="text-muted-foreground text-xs leading-normal">
          The limit applies to each payment, and to each recipient of a split.
          It is not a daily or monthly limit. Only the treasury creator can
          change limits.
        </span>
      </section>

      <section aria-label="Emergency" className={cn(card, 'gap-1')}>
        <h2 className="m-0 mb-2 text-base font-semibold">Emergency controls</h2>
        {emergency.kind === 'owner' || emergency.kind === 'connect' ? (
          emergency.actions.map((action) => actionRows[action])
        ) : emergency.kind === 'frozen' ? (
          <EmergencyRow
            description="All payments and scheduled payments are stopped. Only a guardian recovery can lift the freeze."
            title="Treasury frozen"
          />
        ) : emergency.kind === 'not-owner' ? (
          <EmergencyRow
            description="Only the owner can pause, resume or freeze this treasury."
            title={emergency.paused ? 'Payments paused' : 'Payments active'}
          />
        ) : emergency.kind === 'owner-unknown' ? (
          <EmergencyRow
            description="Could not read this treasury's owner, so pause, resume and freeze are unavailable for now."
            title="Owner unknown"
          />
        ) : emergency.kind === 'unreadable' ? (
          <EmergencyRow
            description="Could not read whether this treasury is paused or frozen, so pause, resume and freeze are unavailable for now."
            title="Status unknown"
          />
        ) : (
          <EmergencyRow
            description="Reading this treasury's status…"
            title="Emergency controls"
          />
        )}
      </section>

      <LimitDialog
        contracts={contracts}
        onCancel={() => setEditing(null)}
        onContinue={(operation) =>
          writes.stage(
            {
              operation,
              // set_asset_rule is checked against the policy engine's admin,
              // fixed at deployment to the treasury's creator.
              ownerAddress: record.ownerAddress,
              labels: {
                confirmedTitle: 'Limit updated',
                submittedTitle: 'Limit update submitted',
              },
            },
            () => setEditing(null)
          )
        }
        staging={writes.staging}
        token={editing}
      />

      <FreezeDialog
        onCancel={() => setFreezing(null)}
        onConfirm={() =>
          freezing &&
          writes.stage(
            {
              operation: freezing,
              ownerAddress: owner ?? null,
              labels: {
                confirmedTitle: 'Treasury frozen',
                submittedTitle: 'Freeze submitted',
              },
            },
            () => setFreezing(null)
          )
        }
        operation={freezing}
        staging={writes.staging}
      />

      <WriteConfirmDialog
        description={
          writes.pending
            ? `${walletApprovalsLabel([writes.pending.operation])}. Signed as the transaction source with this wallet, not as a SmartAccount authorization entry.`
            : null
        }
        onCancel={writes.cancel}
        onSubmit={writes.submit}
        pending={writes.pending}
        submitting={writes.submitting}
      />
    </>
  )
}
