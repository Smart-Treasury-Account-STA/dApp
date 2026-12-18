'use client'

import { useState } from 'react'

import { useQueryClient } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { toast } from 'sonner'

import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  AddMemberDialog,
  InfoNote,
  RemoveMemberDialog,
} from '@/features/members/member-dialogs'
import {
  MemberCard,
  MemberNote,
  MemberRow,
  MemberTable,
  RemoveButton,
} from '@/features/members/member-list'
import {
  addGuardianPlan,
  applyThresholdBlock,
  canForgetGuardian,
  finishRemovalBlock,
  formatWhen,
  guardianPlanApprovals,
  guardianPlanOperations,
  guardianRows,
  guardianStatusLabel,
  recoveryLine,
  removeGuardianPlan,
  thresholdChangeStatus,
  thresholdSuggestion,
  thresholdText,
  validateMemberDraft,
} from '@/features/members/members-state'
import type {
  GuardianPlan,
  GuardianRow,
  GuardianStatus,
} from '@/features/members/members-state'
import { memberKeys, useGuardianEntries } from '@/features/members/queries'
import { limitAccess } from '@/features/security/security-state'
import type { StageRequest } from '@/features/security/use-staged-write'
import type { useStagedWrite } from '@/features/security/use-staged-write'
import { useRecoveryState } from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import {
  deleteContact,
  saveContact,
} from '@/features/treasury/treasuryRegistryClient'
import { useSessionFor } from '@/features/treasury/use-treasury-names'
import { walletApprovalCountLabel } from '@/lib/display'
import { errorMessage } from '@/lib/errorMessage'
import { loadGuardianEntries } from '@/lib/stellarClient'
import {
  addGuardianOperation,
  applyGuardianRemovalOperation,
  applyThresholdChangeOperation,
  cancelGuardianRemovalOperation,
  cancelThresholdChangeOperation,
  proposeRemoveGuardianOperation,
  proposeThresholdChangeOperation,
} from '@/lib/treasuryWrites'
import type { WriteOperation } from '@/lib/treasuryWrites'
import { useWallet } from '@/providers/wallet-provider'

type Labels = StageRequest['labels']

const THRESHOLD_LABELS: Labels = {
  confirmedTitle: 'Change proposed',
  submittedTitle: 'Change submitted',
}

const STATUS_TONE: Record<
  GuardianStatus['kind'],
  'success' | 'warning' | 'info' | 'neutral'
> = {
  active: 'success',
  activating: 'info',
  removing: 'warning',
  planned: 'neutral',
  unknown: 'neutral',
}

/**
 * Guardians, as `Members.dc.html`: who can approve a recovery, how many
 * approvals it takes, and the changes that are waiting out their delay.
 *
 * The contract keeps no list of guardians, only one entry per address. The
 * rows are therefore the guardian names the creator saved, each read on
 * chain, and only the creator, signed in, sees them. Everyone sees the
 * threshold and a pending change to it, which are on chain.
 */
export function GuardiansCard({
  writes,
}: {
  writes: ReturnType<typeof useStagedWrite>
}) {
  const { contacts, contracts, record, smartAccountId } = useTreasuryContext()
  const { wallet } = useWallet()
  const connectWallet = useConnectWallet()
  const queryClient = useQueryClient()
  const session = useSessionFor(wallet.address)
  const access = limitAccess(wallet.address, record.ownerAddress)
  const canManage = access === 'creator' && session.active

  const recoveryQuery = useRecoveryState(contracts.recoveryManager)
  const guardianContacts = contacts.filter(
    (contact) => contact.role === 'guardian'
  )
  const addresses = guardianContacts.map((contact) => contact.address)
  // Read even with no name to check: it also returns the ledger the pending
  // threshold change is dated from.
  const entriesQuery = useGuardianEntries(contracts.recoveryManager, addresses)

  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<GuardianRow | null>(null)
  const [working, setWorking] = useState(false)
  const busy = working || writes.staging || writes.submitting

  const read = entriesQuery.data
  const rows = guardianRows(
    contacts,
    read?.entries ?? {},
    read ?? { latestLedger: 0, readAt: 0 }
  )
  const recovery = recoveryQuery.data
  const pendingRemovals = rows.filter(
    (row) => row.status.kind === 'removing'
  ).length
  const planned = rows.filter((row) => row.status.kind === 'planned').length
  const onChain = rows.filter(
    (row) =>
      row.status.kind === 'active' ||
      row.status.kind === 'activating' ||
      row.status.kind === 'removing'
  ).length
  // Plans need both reads: with either missing, no action is offered.
  const counts =
    recovery && read
      ? {
          count: recovery.count,
          threshold: recovery.threshold,
          pendingThreshold: recovery.pendingThreshold,
          pendingRemovals,
        }
      : null
  const addPlan = counts
    ? addGuardianPlan({ ...counts, listed: rows.length })
    : null
  // A planned guardian already has its name: the limit was checked then.
  const finishPlan = counts ? addGuardianPlan({ ...counts, listed: 0 }) : null
  const removePlan = counts ? removeGuardianPlan(counts) : null
  const suggestion = counts ? thresholdSuggestion({ ...counts, planned }) : null
  const unlisted = recovery && read ? Math.max(0, recovery.count - onChain) : 0
  const line = recovery ? recoveryLine(recovery) : null
  const pendingThreshold = recovery?.pendingThreshold ?? null
  const thresholdStatus =
    pendingThreshold && read
      ? thresholdChangeStatus(pendingThreshold, read)
      : null

  function refreshNames() {
    return queryClient.invalidateQueries({ queryKey: ['names'] })
  }

  /**
   * Stages `action`, then the threshold proposal of `plan` once the network
   * has confirmed it: the contract refuses a threshold above the guardians
   * on chain, so the two cannot go in the other order. If the second step
   * is cancelled or refused, the card keeps offering it.
   */
  function stage(
    action: WriteOperation,
    labels: Labels,
    plan: GuardianPlan | null,
    options: { onStaged?: () => void; onConfirmed?: () => void } = {}
  ) {
    const [first, second] = plan
      ? guardianPlanOperations(plan, action, contracts)
      : [action]
    writes.stage(
      {
        operation: first,
        // The recovery manager's admin, fixed at deployment to the creator.
        ownerAddress: record.ownerAddress,
        labels,
        onConfirmed: () => {
          options.onConfirmed?.()
          if (second) {
            writes.stage({
              operation: second,
              ownerAddress: record.ownerAddress,
              labels: THRESHOLD_LABELS,
            })
          }
        },
      },
      options.onStaged
    )
  }

  function stageAdd(
    address: string,
    plan: GuardianPlan,
    onStaged?: () => void
  ) {
    stage(
      addGuardianOperation({ guardian: address, contracts }),
      {
        confirmedTitle: 'Guardian added',
        submittedTitle: 'Guardian submitted',
      },
      plan,
      { onStaged }
    )
  }

  async function continueAdd(value: { name: string; address: string }) {
    if (!addPlan || addPlan.blocked) return
    setWorking(true)
    try {
      // The name first: a guardian added without one could never be listed.
      await saveContact(smartAccountId, { ...value, role: 'guardian' })
      await refreshNames()
    } catch (error) {
      toast.error(errorMessage(error))
      setWorking(false)
      return
    }
    setWorking(false)
    stageAdd(value.address, addPlan, () => setAdding(false))
  }

  /** Deletes a planned guardian's name, after a fresh read confirms the
   * address is still not a guardian. */
  async function forget(address: string) {
    setWorking(true)
    try {
      const fresh = await queryClient.fetchQuery({
        queryKey: memberKeys.guardianEntries(contracts.recoveryManager, [
          address,
        ]),
        queryFn: () =>
          loadGuardianEntries(contracts.recoveryManager, [address]),
        staleTime: 0,
      })
      if (!canForgetGuardian(fresh.entries[address])) {
        toast.error('This address is a guardian now. Nothing was deleted.')
        void queryClient.invalidateQueries({ queryKey: ['treasury'] })
        return
      }
      await deleteContact(smartAccountId, address, 'guardian')
      await refreshNames()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setWorking(false)
    }
  }

  function finishRemoval(row: GuardianRow) {
    stage(
      applyGuardianRemovalOperation({ guardian: row.address, contracts }),
      {
        confirmedTitle: 'Guardian removed',
        submittedTitle: 'Removal submitted',
      },
      null,
      {
        onConfirmed: () => {
          deleteContact(smartAccountId, row.address, 'guardian')
            .then(refreshNames)
            .catch(() =>
              toast.error(
                `${row.name} was removed, but the name could not be deleted.`
              )
            )
        },
      }
    )
  }

  function rowActions(row: GuardianRow) {
    if (!canManage) return null
    const { status } = row
    if (status.kind === 'planned') {
      return (
        <>
          <Button
            disabled={busy || !finishPlan || finishPlan.blocked !== null}
            onClick={() => finishPlan && stageAdd(row.address, finishPlan)}
            size="sm"
            variant="outline"
          >
            Finish adding
          </Button>
          <RemoveButton
            disabled={busy}
            label={`Forget ${row.name}`}
            onClick={() => void forget(row.address)}
          />
        </>
      )
    }
    if (status.kind === 'removing') {
      const block = status.due
        ? finishRemovalBlock({
            count: recovery?.count ?? 0,
            threshold: recovery?.threshold ?? null,
          })
        : null
      return (
        <>
          {status.due ? (
            <Button
              disabled={busy || block !== null}
              onClick={() => finishRemoval(row)}
              size="sm"
            >
              Finish removal
            </Button>
          ) : null}
          <Button
            disabled={busy}
            onClick={() =>
              stage(
                cancelGuardianRemovalOperation({
                  guardian: row.address,
                  contracts,
                }),
                {
                  confirmedTitle: 'Removal cancelled',
                  submittedTitle: 'Cancellation submitted',
                },
                null
              )
            }
            size="sm"
            variant="outline"
          >
            Cancel removal
          </Button>
        </>
      )
    }
    if (status.kind === 'unknown') return null
    return (
      <RemoveButton
        disabled={busy || !removePlan || removePlan.blocked !== null}
        label={`Remove ${row.name}`}
        onClick={() => setRemoving(row)}
        title={removePlan?.blocked ?? undefined}
      />
    )
  }

  function rowNote(row: GuardianRow): string | null {
    if (!canManage) return null
    if (row.status.kind === 'planned') {
      return (
        finishPlan?.blocked ??
        'Named here, but not added to the treasury: this address cannot approve a recovery.'
      )
    }
    if (row.status.kind === 'removing' && row.status.due) {
      return finishRemovalBlock({
        count: recovery?.count ?? 0,
        threshold: recovery?.threshold ?? null,
      })
    }
    return null
  }

  const addButton =
    access === 'connect' ? (
      <Button onClick={() => void connectWallet()} variant="outline">
        Connect wallet
      </Button>
    ) : access === 'creator' && !session.active ? (
      session.available ? (
        <Button onClick={() => void session.open()} variant="outline">
          Show guardians (sign in)
        </Button>
      ) : null
    ) : canManage ? (
      <span title={addPlan?.blocked ?? undefined}>
        <Button
          disabled={busy || !addPlan || addPlan.blocked !== null}
          onClick={() => setAdding(true)}
          variant="outline"
        >
          Add
        </Button>
      </span>
    ) : null

  return (
    <MemberCard
      action={addButton}
      footnote="Guardians can never move funds. Adding or removing a guardian takes effect after about 24 hours. Only the treasury creator can add or remove guardians."
      intro={
        recoveryQuery.isError ? (
          'Could not read the recovery settings.'
        ) : line ? (
          <span className="inline-flex items-center gap-1.5">
            {line}
            <span
              aria-label="How many guardians a recovery needs"
              role="img"
              title="With 1 guardian: 1. With 2: both. With 3: any 2."
            >
              <Info aria-hidden size={14} strokeWidth={1.8} />
            </span>
          </span>
        ) : null
      }
      title="Guardians"
    >
      {pendingThreshold ? (
        <div className="border-muted flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border px-4 py-3">
          <span className="flex-[1_1_260px] text-[13px] leading-normal">
            {thresholdStatus?.due
              ? `A change to ${approvals(pendingThreshold.newThreshold)} per recovery is ready to apply.`
              : `A change to ${approvals(pendingThreshold.newThreshold)} per recovery is proposed${
                  thresholdStatus?.at
                    ? `. It can be applied from ${formatWhen(thresholdStatus.at)}.`
                    : ', and can be applied after about 24 hours.'
                }`}
            {thresholdStatus?.due && recovery
              ? blockText(
                  applyThresholdBlock({
                    count: recovery.count,
                    newThreshold: pendingThreshold.newThreshold,
                  })
                )
              : null}
          </span>
          {access === 'creator' ? (
            <span className="flex items-center gap-2">
              {thresholdStatus?.due ? (
                <Button
                  disabled={
                    busy ||
                    !recovery ||
                    applyThresholdBlock({
                      count: recovery.count,
                      newThreshold: pendingThreshold.newThreshold,
                    }) !== null
                  }
                  onClick={() =>
                    stage(
                      applyThresholdChangeOperation({ contracts }),
                      {
                        confirmedTitle: 'Change applied',
                        submittedTitle: 'Change submitted',
                      },
                      null
                    )
                  }
                  size="sm"
                >
                  Apply
                </Button>
              ) : null}
              <Button
                disabled={busy}
                onClick={() =>
                  stage(
                    cancelThresholdChangeOperation({ contracts }),
                    {
                      confirmedTitle: 'Change cancelled',
                      submittedTitle: 'Cancellation submitted',
                    },
                    null
                  )
                }
                size="sm"
                variant="outline"
              >
                Cancel
              </Button>
            </span>
          ) : null}
        </div>
      ) : null}

      {canManage && suggestion !== null && counts ? (
        <div className="border-warning/40 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border px-4 py-3">
          <span className="flex-[1_1_260px] text-[13px] leading-normal">
            {`With ${counts.count - counts.pendingRemovals} guardian${
              counts.count - counts.pendingRemovals === 1 ? '' : 's'
            }, a recovery should need ${approvals(suggestion)}. It needs ${approvals(
              counts.pendingThreshold?.newThreshold ?? counts.threshold ?? 0
            )}${counts.pendingThreshold ? ' once the proposed change is applied' : ''}.`}
          </span>
          <Button
            disabled={busy}
            onClick={() =>
              stage(
                proposeThresholdChangeOperation({
                  newThreshold: suggestion,
                  contracts,
                }),
                THRESHOLD_LABELS,
                null
              )
            }
            size="sm"
            variant="outline"
          >
            Propose {suggestion}
          </Button>
        </div>
      ) : null}

      {canManage ? (
        rows.length > 0 ? (
          <MemberTable columns={['Name', 'Address', 'Status']}>
            {rows.map((row) => {
              const note = rowNote(row)
              return (
                <MemberRow
                  actions={rowActions(row)}
                  address={row.address}
                  key={row.address}
                  name={row.name}
                  status={
                    entriesQuery.isPending ? (
                      <span className="text-faint">…</span>
                    ) : (
                      <Badge variant={STATUS_TONE[row.status.kind]}>
                        {guardianStatusLabel(row.status)}
                      </Badge>
                    )
                  }
                >
                  {note ? (
                    <span className="text-muted-foreground text-xs leading-normal">
                      {note}
                    </span>
                  ) : null}
                </MemberRow>
              )
            })}
          </MemberTable>
        ) : (
          <MemberNote>No guardian is named yet.</MemberNote>
        )
      ) : (
        <MemberNote>
          {access === 'connect'
            ? "Connect the creator's wallet to see and manage the guardians."
            : access === 'creator'
              ? session.available
                ? 'Sign in with your wallet to see and manage the guardians.'
                : 'Guardian names are not available right now.'
              : 'Only the treasury creator sees who the guardians are.'}
        </MemberNote>
      )}

      {canManage && unlisted > 0 ? (
        <MemberNote>
          {unlisted === 1
            ? '1 guardian is not listed here: it was added without a name.'
            : `${unlisted} guardians are not listed here: they were added without a name.`}
        </MemberNote>
      ) : null}

      <AddMemberDialog
        approvals={walletApprovalCountLabel(
          addPlan ? guardianPlanApprovals(addPlan) : 1
        )}
        busy={busy}
        onCancel={() => setAdding(false)}
        onContinue={(value) => void continueAdd(value)}
        open={adding}
        title="Add a guardian"
        validate={(draft) =>
          validateMemberDraft(draft, {
            taken: addresses,
            takenMessage: 'This address is already in the list.',
            refusals: {
              [record.ownerAddress]: "Your own wallet can't be its guardian.",
            },
          })
        }
      >
        {addPlan ? (
          <InfoNote>
            <span>
              Active in about 24 hours.
              {planSentence(addPlan)}
            </span>
          </InfoNote>
        ) : null}
      </AddMemberDialog>

      <RemoveMemberDialog
        approvals={walletApprovalCountLabel(
          removePlan ? guardianPlanApprovals(removePlan) : 1
        )}
        busy={busy}
        confirmLabel="Remove guardian"
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing || !removePlan || removePlan.blocked) return
          stage(
            proposeRemoveGuardianOperation({
              guardian: removing.address,
              contracts,
            }),
            {
              confirmedTitle: 'Removal scheduled',
              submittedTitle: 'Removal submitted',
            },
            removePlan,
            { onStaged: () => setRemoving(null) }
          )
        }}
        open={removing !== null}
        title={`Remove ${removing?.name ?? 'this guardian'}?`}
      >
        <span>
          Takes effect in about 24 hours. You can cancel until then.
          {removePlan ? planSentence(removePlan) : null}
        </span>
      </RemoveMemberDialog>
    </MemberCard>
  )
}

/** "1 approval", "2 approvals". */
function approvals(count: number): string {
  return `${count} approval${count === 1 ? '' : 's'}`
}

function blockText(block: string | null): string | null {
  return block ? ` ${block}` : null
}

/**
 * What recovery needs once the action is done. With a second approval, the
 * new number is only proposed: it applies after its own delay.
 */
function planSentence(plan: GuardianPlan): string {
  const needed = plan.proposeThreshold ?? plan.currentThreshold
  const text = ` Recovery will then need ${thresholdText(needed, plan.countAfter)}.`
  return plan.proposeThreshold === null
    ? text
    : `${text} The second approval proposes that number, which can be applied after about 24 hours.`
}
