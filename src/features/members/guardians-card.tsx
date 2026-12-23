'use client'

import { useState } from 'react'

import { useQueryClient } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { toast } from 'sonner'

import { useConnectWallet } from '@/components/shell/wallet-menu'
import { Button } from '@/components/ui/button'
import { creatorAddGate } from '@/features/members/add-request'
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
  canNameGuardian,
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
  unlistedGuardians,
  unlistedLine,
  unnamedGuardians,
  validateMemberDraft,
} from '@/features/members/members-state'
import type {
  GuardianPlan,
  GuardianRow,
  GuardianStatus,
} from '@/features/members/members-state'
import {
  memberKeys,
  useGuardianEntries,
  useGuardianEventAddresses,
} from '@/features/members/queries'
import { useAddRequest } from '@/features/members/use-add-request'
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
import { shortAddress, walletApprovalCountLabel } from '@/lib/display'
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

/** A guardian's status is coloured text, as `Members.dc.html`: green once
 * active, amber while a delay runs. */
const STATUS_TEXT: Record<GuardianStatus['kind'], string> = {
  active: 'text-success',
  activating: 'text-warning',
  removing: 'text-warning',
  planned: 'text-muted-foreground',
  unknown: 'text-muted-foreground',
}

/**
 * Guardians, as `Members.dc.html`: who can approve a recovery, how many
 * approvals it takes, and the changes that are waiting out their delay.
 *
 * The contract keeps no list of guardians, only one entry per address. The
 * rows are therefore the guardian names the creator saved, each read on
 * chain, and only the creator, signed in, sees them. Everyone sees the
 * threshold and a pending change to it, which are on chain.
 *
 * A guardian added without a name is looked for in the events of the
 * recovery manager, and listed as "Unnamed guardian" once the ledger
 * confirms it. Nothing is written for it until the creator names it. One
 * the events no longer hold is named by typing its address.
 */
export function GuardiansCard({
  addRequested,
  onAddRequestHandled,
  writes,
}: {
  /** `?add=guardian`: open the Add window as soon as it can be used. */
  addRequested: boolean
  onAddRequestHandled: () => void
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
  const namedAddresses = guardianContacts.map((contact) => contact.address)
  // Read even with no name to check: it also returns the ledger the pending
  // threshold change is dated from.
  const entriesQuery = useGuardianEntries(
    contracts.recoveryManager,
    namedAddresses
  )

  /** The guardian being named: a row's address, or null for one to type. */
  const [naming, setNaming] = useState<{ address: string | null } | null>(null)
  const [removing, setRemoving] = useState<GuardianRow | null>(null)
  const [working, setWorking] = useState(false)
  const busy = working || writes.staging || writes.submitting

  const read = entriesQuery.data
  const recovery = recoveryQuery.data
  const namedRows = guardianRows(
    contacts,
    read?.entries ?? {},
    read ?? { latestLedger: 0, readAt: 0 }
  )
  // The events are read only when a guardian on chain has no name, and only
  // for the creator, signed in: without the names, every guardian found
  // would read "Unnamed".
  const scanQuery = useGuardianEventAddresses(
    contracts.recoveryManager,
    canManage &&
      Boolean(recovery) &&
      read !== undefined &&
      unnamedGuardians({ count: recovery?.count ?? 0, rows: namedRows }) > 0
  )
  const unnamedAddresses = canManage
    ? (scanQuery.data?.addresses ?? []).filter(
        (address) => !namedAddresses.includes(address)
      )
    : []
  const unnamedEntriesQuery = useGuardianEntries(
    contracts.recoveryManager,
    unnamedAddresses,
    { enabled: unnamedAddresses.length > 0 }
  )
  // An address found in the events is a row only once the ledger confirms
  // it. Its status is dated from the named guardians' read, taken within
  // the same minute.
  const rows = read
    ? guardianRows(
        contacts,
        { ...unnamedEntriesQuery.data?.entries, ...read.entries },
        read,
        unnamedAddresses
      )
    : namedRows
  const looking =
    scanQuery.isLoading ||
    (unnamedAddresses.length > 0 &&
      (unnamedEntriesQuery.isPending || unnamedEntriesQuery.isPlaceholderData))
  const pendingRemovals = rows.filter(
    (row) => row.status.kind === 'removing'
  ).length
  const planned = rows.filter((row) => row.status.kind === 'planned').length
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
  // `listed` is the names kept: an unnamed row is already in the chain's
  // count, which the same plan checks.
  const addPlan = counts
    ? addGuardianPlan({
        ...counts,
        listed: rows.filter((row) => row.name !== null).length,
      })
    : null
  const [adding, setAdding] = useAddRequest(
    addRequested,
    creatorAddGate({
      access,
      sessionActive: session.active,
      ready:
        !addPlan || busy ? 'loading' : addPlan.blocked === null ? 'yes' : 'no',
    }),
    onAddRequestHandled
  )
  // A planned guardian already has its name: the limit was checked then.
  const finishPlan = counts ? addGuardianPlan({ ...counts, listed: 0 }) : null
  const removePlan = counts ? removeGuardianPlan(counts) : null
  const suggestion = counts ? thresholdSuggestion({ ...counts, planned }) : null
  const unlisted =
    recovery && read ? unlistedGuardians({ count: recovery.count, rows }) : 0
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

  /**
   * Saves a name for an address that is already a guardian. It signs
   * nothing: a fresh read decides, and an address that is not a guardian
   * gets no name, so the list never shows one the chain did not confirm.
   */
  async function continueName(value: { name: string; address: string }) {
    setWorking(true)
    try {
      const fresh = await queryClient.fetchQuery({
        queryKey: memberKeys.guardianEntries(contracts.recoveryManager, [
          value.address,
        ]),
        queryFn: () =>
          loadGuardianEntries(contracts.recoveryManager, [value.address]),
        staleTime: 0,
      })
      if (!canNameGuardian(fresh.entries[value.address])) {
        toast.error(
          'This address is not a guardian of this treasury. Nothing was saved.'
        )
        return
      }
      await saveContact(smartAccountId, { ...value, role: 'guardian' })
      await refreshNames()
      setNaming(null)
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
          // An unnamed guardian has no contact to delete.
          if (row.name === null) return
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

  /** The row's icon button: forget a planned name, or remove a guardian. */
  function rowActions(row: GuardianRow) {
    if (!canManage) return null
    const { status } = row
    if (status.kind === 'planned') {
      return (
        <RemoveButton
          disabled={busy}
          label={`Forget ${guardianLabel(row)}`}
          onClick={() => void forget(row.address)}
        />
      )
    }
    if (status.kind === 'removing' || status.kind === 'unknown') return null
    return (
      <RemoveButton
        disabled={busy || !removePlan || removePlan.blocked !== null}
        label={`Remove ${guardianLabel(row)}`}
        onClick={() => setRemoving(row)}
        title={removePlan?.blocked ?? undefined}
      />
    )
  }

  /** What is left to do on the row, as text buttons under it: null when
   * there is nothing, so the row keeps no empty line. */
  function rowSteps(row: GuardianRow) {
    if (!canManage) return null
    const { status } = row
    if (
      status.kind !== 'planned' &&
      status.kind !== 'removing' &&
      row.name !== null
    ) {
      return null
    }
    const removalBlock =
      status.kind === 'removing' && status.due
        ? finishRemovalBlock({
            count: recovery?.count ?? 0,
            threshold: recovery?.threshold ?? null,
          })
        : null
    return (
      <>
        {status.kind === 'planned' ? (
          <Button
            disabled={busy || !finishPlan || finishPlan.blocked !== null}
            onClick={() => finishPlan && stageAdd(row.address, finishPlan)}
            size="sm"
            variant="outline"
          >
            Finish adding
          </Button>
        ) : null}
        {status.kind === 'removing' && status.due ? (
          <Button
            disabled={busy || removalBlock !== null}
            onClick={() => finishRemoval(row)}
            size="sm"
          >
            Finish removal
          </Button>
        ) : null}
        {status.kind === 'removing' ? (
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
        ) : null}
        {row.name === null ? (
          <Button
            aria-label={`Name ${guardianLabel(row)}`}
            disabled={busy}
            onClick={() => setNaming({ address: row.address })}
            size="sm"
            variant="outline"
          >
            Name
          </Button>
        ) : null}
      </>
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
    const block =
      row.status.kind === 'removing' && row.status.due
        ? finishRemovalBlock({
            count: recovery?.count ?? 0,
            threshold: recovery?.threshold ?? null,
          })
        : null
    if (block) return block
    // Its row lasts only as long as the network keeps the event.
    return row.name === null
      ? 'Found in the recent events of the network. Name it to keep it listed.'
      : null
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
        <div className="border-muted mx-5 mb-3.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border px-4 py-3 max-sm:mx-4">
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
        <div className="border-warning/40 mx-5 mb-3.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border px-4 py-3 max-sm:mx-4">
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
                  steps={rowSteps(row)}
                  address={row.address}
                  key={row.address}
                  name={
                    row.name ?? (
                      <span className="text-muted-foreground font-medium">
                        Unnamed guardian
                      </span>
                    )
                  }
                  status={
                    entriesQuery.isPending ||
                    // Named a moment ago: the read in place predates it.
                    (row.status.kind === 'unknown' &&
                      entriesQuery.isPlaceholderData) ? (
                      <span className="text-faint">…</span>
                    ) : (
                      <span className={STATUS_TEXT[row.status.kind]}>
                        {guardianStatusLabel(row.status)}
                      </span>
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
        looking ? (
          <MemberNote>Looking for guardians added without a name…</MemberNote>
        ) : (
          <div className="border-muted flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t px-5 py-3.5 max-sm:px-4">
            <span className="text-muted-foreground flex-[1_1_260px] text-sm leading-normal">
              {unlistedLine(
                unlisted,
                scanQuery.isError
                  ? 'failed'
                  : scanQuery.data?.truncated
                    ? 'truncated'
                    : 'complete'
              )}
            </span>
            <Button
              disabled={busy}
              onClick={() => setNaming({ address: null })}
              size="sm"
              variant="outline"
            >
              Name a guardian
            </Button>
          </div>
        )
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
            taken: namedAddresses,
            takenMessage: 'This address is already in the list.',
            refusals: {
              ...Object.fromEntries(
                rows
                  .filter((row) => row.name === null)
                  .map((row) => [
                    row.address,
                    'This address is already a guardian.',
                  ])
              ),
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

      <AddMemberDialog
        address={naming?.address ?? undefined}
        busy={busy}
        description="Enter a name for this guardian, then save it."
        onCancel={() => setNaming(null)}
        onContinue={(value) => void continueName(value)}
        open={naming !== null}
        submitLabel="Save name"
        title="Name a guardian"
        validate={(draft) =>
          validateMemberDraft(draft, {
            taken: namedAddresses,
            takenMessage: 'This address already has a name.',
          })
        }
      >
        <InfoNote>
          <span>
            The address must already be a guardian of this treasury. Saving its
            name asks for no wallet approval.
          </span>
        </InfoNote>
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
        title={`Remove ${removing ? guardianLabel(removing) : 'this guardian'}?`}
      >
        <InfoNote>
          <span>
            Takes effect in about 24 hours. You can cancel until then.
            {removePlan ? planSentence(removePlan) : null}
          </span>
        </InfoNote>
      </RemoveMemberDialog>
    </MemberCard>
  )
}

/** A guardian's name, or its short address when it has none. */
function guardianLabel(row: GuardianRow): string {
  return row.name ?? shortAddress(row.address)
}

/** "1 approval", "2 approvals". */
function approvals(count: number): string {
  return `${count} approval${count === 1 ? '' : 's'}`
}

function blockText(block: string | null): string | null {
  return block ? ` ${block}` : null
}

/**
 * What recovery needs once the action is done, as the mockup's windows say
 * it. With a second approval the new number is proposed and applies after
 * its own 24 hours, the same delay as the change itself; the footer's
 * "Step n of m" already says a second approval follows.
 */
function planSentence(plan: GuardianPlan): string {
  const needed = plan.proposeThreshold ?? plan.currentThreshold
  return ` Recovery will then need ${thresholdText(needed, plan.countAfter)}.`
}
