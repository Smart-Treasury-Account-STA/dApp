'use client'

import { useState } from 'react'
import type { ReactNode } from 'react'

import { useQueryClient } from '@tanstack/react-query'

import { PageHeading } from '@/components/shell/page-heading'
import { TokenLabel } from '@/components/shell/token-mark'
import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Button } from '@/components/ui/button'
import {
  formatWhen,
  guardianStatusLabel,
  thresholdChangeStatus,
} from '@/features/members/members-state'
import type { LedgerRead } from '@/features/members/members-state'
import { useGuardianEntries } from '@/features/members/queries'
import { postChanges } from '@/features/records/records-client'
import { FreezeDialog } from '@/features/security/emergency-dialog'
import { LimitDialog } from '@/features/security/limit-dialog'
import {
  canStageEnable,
  enablePaymentsLabels,
  paymentsState,
} from '@/features/security/payments-state'
import { ProtectionCard } from '@/features/security/protection-card'
import {
  securityKeys,
  useFreezeRead,
  usePausedSince,
  useRecoveryRequests,
  useRevocableSchedules,
} from '@/features/security/queries'
import { RecoveryCard } from '@/features/security/recovery-card'
import { RevokeDialog } from '@/features/security/revoke-dialog'
import {
  CancelRecoveryDialog,
  PauseDialog,
  StartRecoveryDialog,
} from '@/features/security/security-dialogs'
import {
  describeOpenRecoveryError,
  describeWriteError,
  emergencyState,
  freezeView,
  limitAccess,
  limitRowState,
  pausedSinceTag,
  protectionLine,
  recoveryEarliestLedger,
  recoveryView,
  revokeDescription,
  revokeView,
  showsPaymentLimits,
  viewerGuardianRole,
} from '@/features/security/security-state'
import type { EmergencyAction } from '@/features/security/security-state'
import { useStagedWrite } from '@/features/security/use-staged-write'
import type { StageRequest } from '@/features/security/use-staged-write'
import { WriteConfirmDialog } from '@/features/treasury/components/write-confirm-dialog'
import { showNoticeToast } from '@/features/treasury/notice-toast'
import {
  useAssetDecimals,
  useAssetRule,
  useContextRules,
  useLedgerClock,
  useOperationAllowed,
  useRecoveryState,
  useRelayerJobs,
  useTreasuryAuthority,
  useTreasurySnapshot,
} from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { walletApprovalsLabel } from '@/lib/display'
import type { ContractSet } from '@/lib/env'
import { errorMessage } from '@/lib/errorMessage'
import { estimateLedgerTime } from '@/lib/ledgerClock'
import { isAppShapedRecovery, recoveryRequestId } from '@/lib/recoveryRequests'
import type { ScheduledIntentRecord } from '@/lib/scheduledIntents'
import { loadRecoveryRequests } from '@/lib/securityReads'
import { treasuryHref } from '@/lib/shell'
import { simulationSourceAddress } from '@/lib/simulationSource'
import { getLatestLedger, simulateWriteOperation } from '@/lib/stellarClient'
import { supportedTokens } from '@/lib/tokens'
import type { Token } from '@/lib/tokens'
import {
  applyGuardianFreezeOperation,
  applyRecoveryOperation,
  approveRecoveryOperation,
  cancelRecoveryOperation,
  finalizeRecoveryOperation,
  freezeOperation,
  openRecoveryOperation,
  pauseOperation,
  requestGuardianFreezeOperation,
  setOperationAllowedOperation,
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
        <span className="flex flex-wrap items-center gap-2.5">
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

const reversibleTag = (
  <span className="text-success text-xs font-semibold">Reversible</span>
)
const irreversibleTag = (
  <span className="text-danger text-xs font-semibold">Irreversible</span>
)

function SinceTag({ text }: { text: string | null }) {
  if (!text) return null
  return (
    <span className="bg-warning-soft text-warning rounded-full px-2 py-0.5 text-xs font-semibold">
      {text}
    </span>
  )
}

/** Which freeze the Freeze window is about. */
type Freezing =
  | { kind: 'owner'; operation: WriteOperation }
  | { kind: 'guardian'; operation: WriteOperation }
  | { kind: 'apply'; operation: WriteOperation }

type Step = { index: number; total: number }

/** The confirm step's footer line: the approvals the write asks for, as
 * the mockups' "Owner approval", only counted. */
function confirmDescription(operation: WriteOperation, step: Step | null) {
  const approvals = walletApprovalsLabel([operation])
  return step ? `Step ${step.index} of ${step.total} · ${approvals}` : approvals
}

/**
 * Security, as the mockup's owner, signer and guardian boards: payment
 * limits, protection, recovery and the emergency controls, composed from
 * the connected wallet's roles as the chain reports them (plan dapp/0015).
 *
 * - The owner is the smart account's current owner (pause, resume, freeze).
 * - The recovery admin is read from the recovery manager (cancel recovery).
 * - A signer is a delegated signer of a context rule (revoke automations).
 * - A guardian is a `Guardian(wallet)` entry, active once its activation
 *   ledger is reached (freeze, start and approve a recovery).
 *
 * Finalizing, applying a recovery and applying a requested freeze are open
 * to anyone. Without a wallet the page still reads everything, and each
 * write button opens the wallet chooser instead of failing.
 */
export function SecurityPage() {
  const { contacts, contracts, record, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const connectWallet = useConnectWallet()
  const queryClient = useQueryClient()
  const source = simulationSourceAddress(wallet.address)
  const snapshotQuery = useTreasurySnapshot(source, contracts)
  // The smart account's current owner, which `pause`, `unpause` and
  // `freeze` check. A guardian recovery can change it, so it is read here
  // rather than taken from the registry.
  const authorityQuery = useTreasuryAuthority(source, contracts)
  const owner = authorityQuery.data?.owner
  const status = snapshotQuery.data?.status ?? null

  const rulesQuery = useContextRules(wallet.address, contracts)
  const viewerEntryQuery = useGuardianEntries(
    contracts.recoveryManager,
    wallet.address ? [wallet.address] : [],
    { enabled: wallet.address !== null }
  )
  // A pending or failed read is its own state, never "not a guardian":
  // that would tell a guardian its approval no longer counts.
  const guardian = viewerGuardianRole({
    walletAddress: wallet.address,
    read: viewerEntryQuery,
  })
  const recoveryQuery = useRecoveryState(contracts.recoveryManager)
  const requestsQuery = useRecoveryRequests(contracts)
  const freezeQuery = useFreezeRead(contracts)
  const recoveryAdmin = freezeQuery.data?.recoveryAdmin ?? null
  const pausedSinceQuery = usePausedSince(
    contracts.smartAccount,
    status?.paused === true && !status.frozen
  )
  const relayerJobsQuery = useRelayerJobs(smartAccountId)
  const clockQuery = useLedgerClock()

  const isOwner = wallet.address !== null && wallet.address === owner
  const isCreator = wallet.address === record.ownerAddress
  const isSigner =
    wallet.address !== null &&
    (rulesQuery.data ?? []).some((rule) =>
      rule.signerAddresses.includes(wallet.address as string)
    )
  const showLimits = showsPaymentLimits({
    isOwner,
    isCreator,
    isSigner,
    isGuardian: guardian.kind === 'active' || guardian.kind === 'activating',
  })

  // The guardians the creator named: their scheduled removals belong on the
  // creator's Protection line. Names are the creator's only.
  const namedGuardians = isCreator
    ? contacts
        .filter((contact) => contact.role === 'guardian')
        .map((contact) => contact.address)
    : []
  const namedEntriesQuery = useGuardianEntries(
    contracts.recoveryManager,
    namedGuardians,
    { enabled: namedGuardians.length > 0 }
  )
  const removalsScheduled = namedEntriesQuery.data
    ? Object.values(namedEntriesQuery.data.entries).filter(
        (entry) => entry.activatesAt !== null && entry.removalAt !== null
      ).length
    : 0

  const ledgerRead: LedgerRead | null = clockQuery.data
    ? {
        latestLedger: clockQuery.data.referenceLedger,
        readAt: clockQuery.data.referenceCloseTime * 1000,
      }
    : null
  const pendingThreshold = recoveryQuery.data?.pendingThreshold ?? null
  const viewerEntry = wallet.address
    ? viewerEntryQuery.data?.entries[wallet.address]
    : undefined
  const viewerRead: LedgerRead | null = viewerEntryQuery.data
    ? {
        latestLedger: viewerEntryQuery.data.latestLedger,
        readAt: viewerEntryQuery.data.readAt,
      }
    : null
  const whenAt = (ledger: number, read: LedgerRead | null) =>
    read
      ? formatWhen(
          estimateLedgerTime(ledger, {
            referenceLedger: read.latestLedger,
            referenceCloseTime: read.readAt / 1000,
          })
        )
      : null
  const activeFrom =
    guardian.kind === 'activating'
      ? whenAt(guardian.activatesAt, viewerRead)
      : null
  const guardianStatus =
    viewerEntry && viewerEntry.activatesAt !== null && viewerRead
      ? guardianStatusLabel(
          viewerEntry.removalAt !== null
            ? {
                kind: 'removing',
                at: estimateLedgerTime(viewerEntry.removalAt, {
                  referenceLedger: viewerRead.latestLedger,
                  referenceCloseTime: viewerRead.readAt / 1000,
                }),
                due: viewerRead.latestLedger >= viewerEntry.removalAt,
              }
            : guardian.kind === 'activating'
              ? {
                  kind: 'activating',
                  at: estimateLedgerTime(guardian.activatesAt, {
                    referenceLedger: viewerRead.latestLedger,
                    referenceCloseTime: viewerRead.readAt / 1000,
                  }),
                }
              : { kind: 'active' }
        )
      : null

  const protection = protectionLine({
    recovery: recoveryQuery,
    removalsScheduled: isCreator ? removalsScheduled : 0,
    pendingThresholdAt:
      pendingThreshold && ledgerRead
        ? formatWhen(thresholdChangeStatus(pendingThreshold, ledgerRead).at)
        : null,
    // A guardian that is also the owner, creator or a signer reads the
    // treasury's own line; a guardian only reads its own status.
    guardianStatus: showLimits ? null : guardianStatus,
  })

  const recoveryRead =
    recoveryQuery.status === 'error' || requestsQuery.status === 'error'
      ? ({ status: 'error', data: undefined } as const)
      : recoveryQuery.status === 'success' && requestsQuery.data
        ? ({ status: 'success', data: requestsQuery.data } as const)
        : ({ status: 'pending', data: undefined } as const)
  const recovery = recoveryView({
    read: recoveryRead,
    threshold: recoveryQuery.data?.threshold ?? null,
    walletAddress: wallet.address,
    guardian,
    recoveryAdmin,
  })
  // The owner gets no Start: a recovery replaces it (plan dapp/0015).
  const recoveryShown =
    (recovery.kind === 'idle' || recovery.kind === 'requests') && isOwner
      ? { ...recovery, start: null }
      : recovery

  const freeze = freezeView({
    frozen: status?.frozen ?? false,
    freeze: freezeQuery,
    guardian,
  })

  const relayerIntentIds = (relayerJobsQuery.data ?? []).map(
    (job) => job.intentId
  )
  const revocableEnabled =
    wallet.address !== null &&
    isSigner &&
    status !== null &&
    !status.paused &&
    !status.frozen &&
    relayerJobsQuery.status === 'success'
  const schedulesQuery = useRevocableSchedules({
    contracts,
    enabled: revocableEnabled,
    relayerIntentIds,
    source,
  })
  const revoke = revokeView({
    walletAddress: wallet.address,
    rules: rulesQuery,
    status,
    schedules:
      relayerJobsQuery.status === 'error'
        ? { status: 'error', data: undefined }
        : schedulesQuery,
  })

  const writes = useStagedWrite({
    contracts,
    currentVersion: snapshotQuery.data?.policyVersion ?? 1,
    wallet,
    record: (txHash) => postChanges(smartAccountId, txHash),
  })
  const [step, setStep] = useState<Step | null>(null)
  const [editing, setEditing] = useState<Token | null>(null)
  const [freezing, setFreezing] = useState<Freezing | null>(null)
  const [pausing, setPausing] = useState(false)
  const [cancelling, setCancelling] = useState<string | null>(null)
  const [startOpen, setStartOpen] = useState(false)
  const [starting, setStarting] = useState(false)
  // What the Revoke window lists, fixed when it opens: the list's own
  // refetches (each cancel refreshes it) never change its dates.
  const [revoking, setRevoking] = useState<{
    intents: ScheduledIntentRecord[]
    latestLedger: number
    retentionLedgers: number | undefined
    partial: boolean
    readAt: number
  } | null>(null)

  const access = limitAccess(wallet.address, record.ownerAddress)
  const emergency = emergencyState({
    walletAddress: wallet.address,
    status: { status: snapshotQuery.status, data: snapshotQuery.data?.status },
    owner: { status: authorityQuery.status, data: owner },
  })
  const busy = writes.staging || writes.submitting || starting
  const transferQuery = useOperationAllowed(contracts.policyEngine, 'transfer')
  const splitQuery = useOperationAllowed(contracts.policyEngine, 'split')
  const payments = paymentsState(transferQuery, splitQuery)
  const tokens = supportedTokens()

  function stageOne(request: StageRequest, onStaged?: () => void) {
    setStep(null)
    writes.stage(request, onStaged)
  }

  /** Two writes, the second staged only once the first is confirmed on
   * chain, each through its own confirm step. */
  function stageTwo(
    first: StageRequest,
    second: () => StageRequest,
    onStaged?: () => void
  ) {
    setStep({ index: 1, total: 2 })
    writes.stage(
      {
        ...first,
        onConfirmed: () => {
          setStep({ index: 2, total: 2 })
          writes.stage(second())
        },
      },
      onStaged
    )
  }

  /** The wallet that acts, or `null` after opening the wallet chooser. */
  function actingWallet(): string | null {
    if (wallet.address) return wallet.address
    void connectWallet()
    return null
  }

  function runAction(action: EmergencyAction) {
    if (emergency.kind === 'connect') {
      void connectWallet()
      return
    }
    if (emergency.kind !== 'owner' || !wallet.address) return
    if (action === 'freeze') {
      setFreezing({ kind: 'owner', operation: freezeOperation({ contracts }) })
      return
    }
    if (action === 'pause') {
      setPausing(true)
      return
    }
    stageOne({
      // `caller` must be the owner; in the 'owner' state it is this wallet.
      operation: unpauseOperation({ owner: wallet.address, contracts }),
      ownerAddress: owner ?? null,
      labels: {
        confirmedTitle: 'Treasury resumed',
        submittedTitle: 'Resume submitted',
      },
    })
  }

  function confirmFreeze() {
    if (!freezing) return
    const close = () => setFreezing(null)
    if (freezing.kind === 'owner') {
      stageOne(
        {
          operation: freezing.operation,
          ownerAddress: owner ?? null,
          labels: {
            confirmedTitle: 'Treasury frozen',
            submittedTitle: 'Freeze submitted',
          },
        },
        close
      )
      return
    }
    if (freezing.kind === 'apply') {
      stageOne(
        {
          operation: freezing.operation,
          ownerAddress: null,
          labels: {
            confirmedTitle: 'Treasury frozen',
            submittedTitle: 'Freeze submitted',
          },
        },
        close
      )
      return
    }
    stageTwo(
      {
        operation: freezing.operation,
        ownerAddress: null,
        labels: {
          confirmedTitle: 'Freeze requested',
          submittedTitle: 'Freeze request submitted',
        },
      },
      () => ({
        operation: applyGuardianFreezeOperation({ contracts }),
        ownerAddress: null,
        labels: {
          confirmedTitle: 'Treasury frozen',
          submittedTitle: 'Freeze submitted',
        },
      }),
      close
    )
  }

  function enablePayments() {
    if (payments.kind !== 'disabled') return
    if (access === 'connect') {
      void connectWallet()
      return
    }
    const next = enablePaymentsLabels(payments.missing)
    if (access !== 'creator' || !next) return
    stageOne({
      operation: setOperationAllowedOperation({
        operation: next.operation,
        allowed: true,
        contracts,
      }),
      // set_operation_allowed is checked against the policy engine's admin,
      // fixed at deployment to the treasury's creator.
      ownerAddress: record.ownerAddress,
      labels: next.labels,
    })
  }

  /**
   * Opens request `n` with a fresh `earliest_ledger`, `n` being the first
   * free derived index read just now. Another request landing on the same
   * id in between is refused in simulation (#4005), and the next index is
   * tried. Then the guardian's own approval follows.
   */
  async function startRecovery(newWallet: string) {
    const guardianAddress = wallet.address
    if (!guardianAddress) return
    setStarting(true)
    try {
      const fresh = await queryClient.fetchQuery({
        queryKey: securityKeys.recoveryRequests(
          contracts.smartAccount,
          contracts.recoveryManager
        ),
        queryFn: () =>
          loadRecoveryRequests({
            smartAccountId: contracts.smartAccount,
            recoveryManagerId: contracts.recoveryManager,
          }),
        staleTime: 0,
      })
      const earliestLedger = recoveryEarliestLedger(await getLatestLedger())
      let opened: { operation: WriteOperation; requestId: string } | null = null
      for (let index = fresh.nextIndex; index < fresh.nextIndex + 5; index++) {
        const requestId = recoveryRequestId(contracts.smartAccount, index)
        const operation = openRecoveryOperation({
          caller: guardianAddress,
          requestId,
          newWallet,
          earliestLedger,
          contracts,
        })
        try {
          await simulateWriteOperation(operation, guardianAddress)
          opened = { operation, requestId }
          break
        } catch (error) {
          if (!/Error\(Contract, #4005\)/.test(errorMessage(error))) throw error
        }
      }
      if (!opened) {
        throw new Error('Could not find a free recovery request id. Try again.')
      }
      const { operation, requestId } = opened
      stageTwo(
        {
          operation,
          ownerAddress: null,
          labels: {
            confirmedTitle: 'Recovery started',
            submittedTitle: 'Recovery submitted',
          },
          // Another request may still land on this id before submission.
          describeError: describeOpenRecoveryError,
        },
        () => ({
          operation: approveRecoveryOperation({
            requestId,
            guardian: guardianAddress,
            newOwner: newWallet,
            contracts,
          }),
          ownerAddress: null,
          labels: {
            confirmedTitle: 'Recovery approved',
            submittedTitle: 'Approval submitted',
          },
        }),
        () => setStartOpen(false)
      )
    } catch (error) {
      showNoticeToast({
        ok: false,
        title: 'Rejected before signing',
        detail: describeWriteError(error),
      })
    } finally {
      setStarting(false)
    }
  }

  /**
   * The new owner of a request the app may approve, finalize or apply, from
   * the last read: `null` (with a notice) for a request it did not shape,
   * which could install other signers or policies. The card offers no
   * button for one; this keeps a stale click from going through.
   */
  function shapedNewOwner(requestId: string): string | null {
    const listed = requestsQuery.data?.requests.find(
      ({ request }) => request.requestId === requestId
    )
    if (listed && isAppShapedRecovery(listed.request)) {
      return listed.request.replacementOwner
    }
    showNoticeToast({
      ok: false,
      title: 'Not sent',
      detail:
        'This request installs signers or policies other than the new wallet; review it outside the app.',
    })
    return null
  }

  const recoveryActions = {
    busy,
    activeFrom,
    when: (ledger: number) =>
      whenAt(
        ledger,
        requestsQuery.data
          ? {
              latestLedger: requestsQuery.data.latestLedger,
              readAt: requestsQuery.data.readAt,
            }
          : null
      ),
    onStart: () => setStartOpen(true),
    onApprove: (requestId: string) => {
      const guardianAddress = actingWallet()
      if (!guardianAddress) return
      const newOwner = shapedNewOwner(requestId)
      if (!newOwner) return
      stageOne({
        operation: approveRecoveryOperation({
          requestId,
          guardian: guardianAddress,
          newOwner,
          contracts,
        }),
        ownerAddress: null,
        labels: {
          confirmedTitle: 'Recovery approved',
          submittedTitle: 'Approval submitted',
        },
      })
    },
    onCancel: (requestId: string) => setCancelling(requestId),
    onFinalize: (requestId: string) => {
      if (!actingWallet()) return
      const newOwner = shapedNewOwner(requestId)
      if (!newOwner) return
      stageTwo(
        {
          operation: finalizeRecoveryOperation({
            requestId,
            newOwner,
            contracts,
          }),
          ownerAddress: null,
          labels: {
            confirmedTitle: 'Recovery finalized',
            submittedTitle: 'Finalize submitted',
          },
        },
        () => ({
          operation: applyRecoveryOperation({ requestId, newOwner, contracts }),
          ownerAddress: null,
          labels: {
            confirmedTitle: 'Recovery applied',
            submittedTitle: 'Apply submitted',
          },
        })
      )
    },
    onApply: (requestId: string) => {
      if (!actingWallet()) return
      const newOwner = shapedNewOwner(requestId)
      if (!newOwner) return
      stageOne({
        operation: applyRecoveryOperation({ requestId, newOwner, contracts }),
        ownerAddress: null,
        labels: {
          confirmedTitle: 'Recovery applied',
          submittedTitle: 'Apply submitted',
        },
      })
    },
  }

  const sinceTag =
    pausedSinceQuery.data && status?.paused
      ? pausedSinceTag(pausedSinceQuery.data)
      : null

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
        tag={reversibleTag}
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
          <>
            {reversibleTag}
            <SinceTag text={sinceTag} />
          </>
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
        tag={irreversibleTag}
        title="Freeze treasury"
      />
    ),
  }

  const guardianOnly = !showLimits

  const revokeRow =
    revoke.kind === 'hidden' ? null : (
      <EmergencyRow
        action={
          <Button
            disabled={busy || revoke.kind !== 'ready'}
            onClick={() =>
              revoke.kind === 'ready' &&
              setRevoking({
                intents: revoke.intents,
                latestLedger: revoke.latestLedger,
                retentionLedgers: revoke.retentionLedgers,
                partial: revoke.partial,
                readAt: schedulesQuery.dataUpdatedAt,
              })
            }
            variant="outline"
          >
            Revoke automations
          </Button>
        }
        description={
          revoke.kind === 'ready'
            ? revokeDescription(revoke.intents.length)
            : revoke.kind === 'none'
              ? revoke.partial
                ? 'No scheduled payments found. The list may be incomplete: not every recent event could be read.'
                : 'No scheduled payments.'
              : revoke.kind === 'paused'
                ? 'Resume payments first: a paused treasury refuses cancellations.'
                : revoke.kind === 'blocked'
                  ? 'Your signing rule needs other signers too, so this wallet cannot revoke alone.'
                  : revoke.kind === 'unreadable'
                    ? 'Could not list the scheduled payments.'
                    : revoke.kind === 'rules-unreadable'
                      ? 'Could not read whether this wallet can approve payments.'
                      : 'Listing the scheduled payments…'
        }
        key="revoke"
        title="Revoke all automations"
      />
    )

  return (
    <>
      <PageHeading
        subtitle={
          showLimits
            ? 'Payment limits, protection, recovery and emergency controls.'
            : 'Protection, recovery and emergency controls.'
        }
      >
        Security
      </PageHeading>

      {showLimits ? (
        <section aria-label="Payment limits" className={cn(card, 'gap-4')}>
          <h2 className="m-0 text-base font-semibold">Payment limits</h2>
          {payments.kind === 'disabled' ? (
            <div className="border-warning/40 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border px-4 py-3.5">
              <div className="flex flex-[1_1_280px] flex-col gap-1">
                <span className="text-sm font-semibold">
                  Payments are not enabled. No payment can leave this treasury
                  until they are.
                </span>
                {access === 'read-only' ? (
                  <span className="text-muted-foreground text-[13px]">
                    Only the treasury creator can enable payments.
                  </span>
                ) : null}
              </div>
              {access !== 'read-only' ? (
                <Button
                  disabled={
                    !canStageEnable({
                      staging: writes.staging,
                      submitting: writes.submitting,
                      fetching:
                        transferQuery.isFetching || splitQuery.isFetching,
                    })
                  }
                  onClick={enablePayments}
                >
                  {access === 'connect'
                    ? 'Connect wallet'
                    : `Enable payments (${walletApprovalsLabel(
                        payments.missing.map((operation) =>
                          setOperationAllowedOperation({
                            operation,
                            allowed: true,
                            contracts,
                          })
                        )
                      )})`}
                </Button>
              ) : null}
            </div>
          ) : payments.kind === 'unreadable' ? (
            <span className="text-warning text-sm font-medium">
              Could not read whether payments are enabled.
            </span>
          ) : null}
          <div className="border-muted flex flex-col rounded-xl border">
            {tokens.map((token, index) => (
              <LimitRowView
                contracts={contracts}
                disabled={busy}
                // Read only for anyone but the creator; without a wallet,
                // Edit opens the wallet chooser first.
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
      ) : null}

      <ProtectionCard
        className={card}
        line={protection}
        manageHref={isCreator ? treasuryHref(smartAccountId, 'members') : null}
      />

      <RecoveryCard
        actions={recoveryActions}
        className={cn(card, 'gap-4')}
        eventsTruncated={requestsQuery.data?.eventsTruncated ?? false}
        moreRequests={requestsQuery.data?.moreRequests ?? false}
        view={recoveryShown}
      />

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
          guardianOnly && !emergency.paused ? null : (
            <EmergencyRow
              description="Only the owner can pause, resume and freeze this treasury."
              tag={emergency.paused ? <SinceTag text={sinceTag} /> : null}
              title={emergency.paused ? 'Payments paused' : 'Payments active'}
            />
          )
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

        {freeze.pendingApply ? (
          <EmergencyRow
            action={
              <Button
                className="text-danger border-danger/40"
                disabled={busy}
                onClick={() =>
                  actingWallet() &&
                  setFreezing({
                    kind: 'apply',
                    operation: applyGuardianFreezeOperation({ contracts }),
                  })
                }
                variant="outline"
              >
                Apply freeze
              </Button>
            }
            description="A guardian asked to freeze this treasury. It is not frozen until the request is applied, which anyone can do."
            tag={irreversibleTag}
            title="Freeze requested, not applied yet"
          />
        ) : null}

        {freeze.guardianFreeze ? (
          <EmergencyRow
            action={
              <Button
                className="text-danger border-danger/40"
                disabled={busy || freeze.guardianFreeze !== 'can'}
                onClick={() =>
                  wallet.address &&
                  setFreezing({
                    kind: 'guardian',
                    operation: requestGuardianFreezeOperation({
                      guardian: wallet.address,
                      contracts,
                    }),
                  })
                }
                variant="outline"
              >
                Freeze
              </Button>
            }
            description={
              freeze.guardianFreeze === 'can'
                ? 'Stops all payments and scheduled payments, and only a guardian recovery can lift it. Deposits still arrive.'
                : freeze.guardianFreeze === 'unreadable'
                  ? 'Could not read your guardian status.'
                  : activeFrom
                    ? `Your guardian role is active from ${activeFrom}.`
                    : 'Your guardian role is active about 24 hours after it was added.'
            }
            key="guardian-freeze"
            tag={irreversibleTag}
            title="Freeze treasury"
          />
        ) : null}

        {revokeRow}
      </section>

      <LimitDialog
        contracts={contracts}
        onCancel={() => setEditing(null)}
        onContinue={(operation) =>
          stageOne(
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

      <PauseDialog
        onCancel={() => setPausing(false)}
        onConfirm={() =>
          wallet.address &&
          stageOne(
            {
              operation: pauseOperation({ owner: wallet.address, contracts }),
              ownerAddress: owner ?? null,
              labels: {
                confirmedTitle: 'Treasury paused',
                submittedTitle: 'Pause submitted',
              },
            },
            () => setPausing(false)
          )
        }
        open={pausing}
        staging={writes.staging}
      />

      <FreezeDialog
        approvals={freezing?.kind === 'guardian' ? 2 : 1}
        onCancel={() => setFreezing(null)}
        onConfirm={confirmFreeze}
        operation={freezing?.operation ?? null}
        staging={writes.staging}
      />

      <CancelRecoveryDialog
        onCancel={() => setCancelling(null)}
        onConfirm={() =>
          cancelling &&
          stageOne(
            {
              operation: cancelRecoveryOperation({
                requestId: cancelling,
                contracts,
              }),
              // cancel_recovery is checked against the recovery admin.
              ownerAddress: recoveryAdmin,
              labels: {
                confirmedTitle: 'Recovery cancelled',
                submittedTitle: 'Cancel submitted',
              },
            },
            () => setCancelling(null)
          )
        }
        open={cancelling !== null}
        staging={writes.staging}
      />

      <StartRecoveryDialog
        count={recoveryQuery.data?.count ?? null}
        onCancel={() => setStartOpen(false)}
        onContinue={(newWallet) => void startRecovery(newWallet)}
        open={startOpen}
        owner={owner ?? null}
        staging={starting || writes.staging}
        threshold={
          recoveryQuery.data ? (recoveryQuery.data.threshold ?? 1) : null
        }
        treasuryContracts={Object.values(contracts)}
      />

      <RevokeDialog
        contracts={contracts}
        intents={revoking?.intents ?? null}
        latestLedger={revoking?.latestLedger ?? 0}
        onClose={() => setRevoking(null)}
        partial={revoking?.partial ?? false}
        readAt={revoking?.readAt ?? 0}
        relayerJobs={relayerJobsQuery.data ?? []}
        retentionLedgers={revoking?.retentionLedgers}
        smartAccountId={smartAccountId}
        walletAddress={wallet.address}
        walletName={wallet.walletName}
      />

      <WriteConfirmDialog
        description={
          writes.pending
            ? confirmDescription(writes.pending.operation, step)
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
