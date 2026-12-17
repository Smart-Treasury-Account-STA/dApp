'use client'

import type { ComponentProps, Dispatch, SetStateAction } from 'react'
import { useState } from 'react'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  CircleDashed,
  Loader2,
  RadioTower,
  RefreshCcw,
  Wallet,
  Workflow,
  XCircle,
} from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { STELLAR_CONFIG } from '@/config'
import {
  AmountInput,
  AssetAmount,
} from '@/features/treasury/components/amount-input'
import {
  FormField,
  SectionHeader,
} from '@/features/treasury/components/primitives'
import { computeLedgerWindow } from '@/features/treasury/drafts'
import {
  treasuryKeys,
  useAssetUnit,
  useRelayerJobs,
  useScheduledIntents,
} from '@/features/treasury/queries'
import {
  ensureRelayerSession,
  queueRelayerJob,
} from '@/features/treasury/relayer-client'
import { invalidateSessionQueries } from '@/features/treasury/use-treasury-names'
import { assetUnitProblem, describeAmount } from '@/lib/amount'
import { LEDGER_CLOSE_SECONDS } from '@/lib/constants'
import type { ContractSet } from '@/lib/env'
import { errorMessage } from '@/lib/errorMessage'
import { makeIntentId, truncateAddress } from '@/lib/format'
import {
  describeLedgerOffset,
  estimateLedgerTime,
  fromDatetimeLocalValue,
  ledgerForTime,
  retentionDays,
  toDatetimeLocalValue,
} from '@/lib/ledgerClock'
import type { LedgerClock } from '@/lib/ledgerClock'
import { describeReceipt } from '@/lib/receipt'
import {
  indexJobsByIntent,
  normalizeIntentId,
} from '@/lib/relayer/queuedIntents'
import type { QueueRelayerJobRequest } from '@/lib/relayer/types'
import { inspectScheduleWindow } from '@/lib/scheduleWindow'
import { describeIntentStatus } from '@/lib/scheduledIntents'
import type {
  IntentStatus,
  ScheduledIntentRecord,
} from '@/lib/scheduledIntents'
import { simulationSourceAddress } from '@/lib/simulationSource'
import {
  ScheduledIntentExistsError,
  approveAndSubmitCancelSchedule,
  approveAndSubmitSchedule,
  getLatestLedger,
  simulateSchedule,
} from '@/lib/stellarClient'
import { signMessage } from '@/lib/wallet'
import { signAuthEntry, signTransaction } from '@/lib/wallet'
import type { ScheduleDraft, SimulationResult, WalletState } from '@/types'

const INTENT_STATUS_VARIANTS = {
  active: 'success',
  pending: 'info',
  expired: 'warning',
  exhausted: 'default',
  cancelled: 'destructive',
  unknown: 'warning',
} satisfies Record<IntentStatus, ComponentProps<typeof Badge>['variant']>

/**
 * A ledger as a local date plus how far off it is, or a plain "unknown" when
 * the record carried no window.
 *
 * Both halves earn their place: the date answers "did this already happen",
 * the offset answers "how soon", and neither is readable as a bare ledger
 * number. Every value is an estimate — see `@/lib/ledgerClock`.
 */
function formatLedgerMoment(ledger: number | null, clock: LedgerClock): string {
  const at = estimateLedgerTime(ledger, clock)
  if (!at) return 'unknown'
  return `~${at.toLocaleString()} (${describeLedgerOffset(ledger, clock)})`
}

export function ScheduleSection({
  contracts = STELLAR_CONFIG.contracts,
  draft,
  onDraftChange,
  onNotice,
  wallet,
}: {
  contracts?: ContractSet
  draft: ScheduleDraft
  onDraftChange: Dispatch<SetStateAction<ScheduleDraft>>
  onNotice: (notice: SimulationResult | null) => void
  wallet: WalletState
}) {
  const queryClient = useQueryClient()
  const [createdScheduleJob, setCreatedScheduleJob] =
    useState<QueueRelayerJobRequest | null>(null)
  const [cancelIntentId, setCancelIntentId] = useState('')

  const intentsQuery = useScheduledIntents(wallet.address, contracts)
  const intentsQueryKey = treasuryKeys.scheduledIntents(
    wallet.address ?? 'disconnected',
    contracts.intentRegistry
  )
  const intents = intentsQuery.data?.intents ?? []
  // Shared with the Relayer panel: one cache entry, polled while a job can
  // still change, so the Queued state follows the relayer too.
  const relayerJobsQuery = useRelayerJobs(contracts.smartAccount)
  const queuedJobs = indexJobsByIntent(relayerJobsQuery.data ?? [])
  const createdJobQueued = createdScheduleJob
    ? queuedJobs.get(normalizeIntentId(createdScheduleJob.intentId))
    : undefined
  // The ledger the listing was read at, not a fresher one: every status below
  // is a comparison against the window the same response reported.
  const latestIntentLedger = intentsQuery.data?.latestLedger ?? 0
  const intentClock = intentsQuery.data?.clock ?? {
    referenceLedger: 0,
    referenceCloseTime: 0,
  }
  const eventRetentionDays = retentionDays(intentsQuery.data?.retentionLedgers)

  // Pinned at each fresh ledger read, never recomputed from `Date.now()` on
  // render: a clock whose close time advanced while its ledger stayed put
  // would make every displayed time creep forward on its own.
  const [windowClock, setWindowClock] = useState<LedgerClock | null>(null)

  // Ledgers only ever increase, so the more recent of the two reads is the
  // honest reference. The listing's is 15s stale at worst; the form's is
  // whatever the last window action fetched.
  const formClock =
    windowClock && windowClock.referenceLedger >= intentClock.referenceLedger
      ? windowClock
      : intentClock

  // Only once both fields hold a real ledger: a half-typed window would render
  // a date that moves under the operator on every keystroke.
  const draftWindow =
    Number(draft.startLedger) > 0 && Number(draft.endLedger) > 0
      ? {
          startLedger: Number(draft.startLedger),
          endLedger: Number(draft.endLedger),
        }
      : null
  const windowNotices = draftWindow
    ? inspectScheduleWindow({
        ...draftWindow,
        latestLedger: formClock.referenceLedger,
      })
    : []
  // A draft starts with no window at all. That is not an error to shout
  // about, but it is still nothing to sign, so it blocks the button without
  // colouring the panel red.
  const windowBlocked =
    draftWindow === null ||
    windowNotices.some((notice) => notice.level === 'error')

  // Nothing is signed on a guessed scale: without the asset's decimals, or
  // with an amount the field could not read, the draft holds no amount.
  const unit = useAssetUnit(draft.asset)
  const amountProblem =
    assetUnitProblem(unit.state) ??
    (draft.amount === '' ? 'Enter a valid amount first.' : null)

  const submitScheduleMutation = useMutation({
    mutationFn: async () => {
      if (!wallet.address) {
        throw new Error(
          'Connect an authorized Stellar wallet before submission.'
        )
      }
      return approveAndSubmitSchedule(
        {
          address: wallet.address,
          signAuthEntry,
          signTransaction,
        },
        draft,
        contracts
      )
    },
    onMutate: () => {
      onNotice({
        ok: true,
        pending: true,
        title: 'Schedule approval requested',
        detail: `Each execution sends ${
          unit.state.status === 'ready'
            ? describeAmount(BigInt(draft.amount), unit.state.unit)
            : `${draft.amount} units`
        }; at most ${draft.maxExecutions} executions. Approve the SmartAccount authorization entry and the prepared schedule transaction.`,
      })
    },
    onSuccess: (receipt) => {
      const relayerJob: QueueRelayerJobRequest = {
        smartAccountId: contracts.smartAccount,
        intentId: draft.intentId,
        startLedger: Number(draft.startLedger),
        endLedger: Number(draft.endLedger),
        maxExecutions: Number(draft.maxExecutions),
      }
      onNotice(
        describeReceipt(receipt, {
          confirmedTitle: 'Scheduled payment created',
          submittedTitle: 'Schedule submitted',
        })
      )
      if (receipt.status === 'SUCCESS') {
        setCreatedScheduleJob(relayerJob)
        queryClient.invalidateQueries({ queryKey: intentsQueryKey })
        onDraftChange((current) => ({
          ...current,
          intentId: makeIntentId(),
        }))
      }
    },
    onError: (error) => {
      // A spent intent ID is the one failure the form can clear on its own,
      // and the only one where leaving the draft untouched guarantees the
      // same failure on the next click.
      if (error instanceof ScheduledIntentExistsError) {
        onDraftChange((current) => ({ ...current, intentId: makeIntentId() }))
      }
      onNotice({
        ok: false,
        title: 'Schedule submission failed',
        detail: errorMessage(error),
      })
    },
  })

  /**
   * Opens a relayer session for the connected wallet, unless one is already
   * live.
   *
   * Queueing used to require the operator token, which meant handing every
   * user a single shared secret that also let them act on treasuries they do
   * not sign for. The wallet proves who it is instead, and the server decides
   * per treasury.
   *
   * `ensureRelayerSession` skips the signature when a session is already
   * open, so a wallet is asked once rather than on every queue.
   */
  async function authenticateForQueueing() {
    if (!wallet.address) {
      throw new Error('Connect a wallet before queueing relayer work.')
    }
    await ensureRelayerSession(wallet.address, (message) =>
      signMessage(message, wallet.address as string)
    )
    void invalidateSessionQueries(queryClient)
  }

  const queueRelayerJobMutation = useMutation({
    mutationFn: async () => {
      if (!createdScheduleJob) {
        throw new Error(
          'Create the scheduled payment on-chain before queueing it.'
        )
      }
      await authenticateForQueueing()
      return queueRelayerJob(createdScheduleJob)
    },
    onSuccess: (job) => {
      queryClient.invalidateQueries({ queryKey: ['relayer-jobs'] })
      onNotice({
        ok: true,
        title: 'Relayer job queued',
        detail: `Intent ${job.intentId.slice(0, 8)} is queued with child_sequence ${job.childSequence}.`,
      })
    },
    onError: (error) => {
      onNotice({
        ok: false,
        title: 'Could not queue relayer job',
        detail: errorMessage(error),
      })
    },
  })

  /**
   * Queues any listed intent, not only the one created in this page's life.
   *
   * The other queue path reads `createdScheduleJob`, which is React state: a
   * refresh, or coming back later, leaves an intent that exists on-chain with
   * no way to reach the relayer at all. The server re-reads the canonical
   * record before writing the job, so the row's own numbers are only a
   * payload.
   */
  const queueIntentMutation = useMutation({
    mutationFn: async (intent: ScheduledIntentRecord) => {
      await authenticateForQueueing()
      return queueRelayerJob({
        smartAccountId: contracts.smartAccount,
        intentId: intent.intentId,
        startLedger: intent.startLedger ?? 0,
        endLedger: intent.endLedger ?? 0,
        maxExecutions: intent.maxExecutions ?? 1,
      })
    },
    onSuccess: (job) => {
      queryClient.invalidateQueries({ queryKey: ['relayer-jobs'] })
      onNotice({
        ok: true,
        title: 'Relayer job queued',
        detail: `Intent ${job.intentId.slice(0, 8)} is queued with child_sequence ${job.childSequence}. Execute it from the Relayer panel.`,
      })
    },
    onError: (error) => {
      onNotice({
        ok: false,
        title: 'Could not queue relayer job',
        detail: errorMessage(error),
      })
    },
  })

  const cancelScheduleMutation = useMutation({
    mutationFn: async () => {
      if (!wallet.address) {
        throw new Error(
          'Connect an authorized Stellar wallet before submission.'
        )
      }
      return approveAndSubmitCancelSchedule(
        { address: wallet.address, signAuthEntry, signTransaction },
        cancelIntentId,
        contracts
      )
    },
    onMutate: () => {
      onNotice({
        ok: true,
        pending: true,
        title: 'Cancellation approval requested',
        detail:
          'Approve the SmartAccount authorization entry to cancel this scheduled payment.',
      })
    },
    onSuccess: (receipt) => {
      onNotice(
        describeReceipt(receipt, {
          confirmedTitle: 'Scheduled payment cancelled',
          submittedTitle: 'Cancellation submitted',
        })
      )
      if (receipt.status === 'SUCCESS') {
        setCancelIntentId('')
        queryClient.invalidateQueries({ queryKey: intentsQueryKey })
      }
    },
    onError: (error) => {
      onNotice({
        ok: false,
        title: 'Cancellation failed',
        detail: errorMessage(error),
      })
    },
  })

  async function onScheduleSimulation() {
    const source = simulationSourceAddress(wallet.address)
    onNotice(await simulateSchedule(source, draft, contracts))
  }

  function onScheduleSubmit() {
    setCreatedScheduleJob(null)
    submitScheduleMutation.mutate()
  }

  /**
   * Reads the current ledger and pins it as the conversion reference.
   *
   * Every wall-clock control converts against a ledger fetched at the moment
   * it runs. Reusing the listing's cached one would let a window drift by
   * however long the panel had been open before the operator touched it, and
   * the ledger is the value that gets signed.
   */
  async function withFreshClock(apply: (clock: LedgerClock) => void) {
    try {
      const clock: LedgerClock = {
        referenceLedger: await getLatestLedger(),
        referenceCloseTime: Math.floor(Date.now() / 1000),
      }
      setWindowClock(clock)
      apply(clock)
    } catch (error) {
      onNotice({
        ok: false,
        title: 'Ledger lookup failed',
        detail: errorMessage(error),
      })
    }
  }

  function onUseLedgerWindow() {
    return withFreshClock((clock) => {
      // `computeLedgerWindow`'s own defaults: +2 minutes, one hour long. The
      // two datetime fields are what a window other than that is set with —
      // presets here would only restrict what they already express freely.
      const { startLedger, endLedger } = computeLedgerWindow(
        clock.referenceLedger
      )
      onDraftChange((current) => ({
        ...current,
        startLedger: String(startLedger),
        endLedger: String(endLedger),
      }))
    })
  }

  function onPickWindowMoment(
    field: 'startLedger' | 'endLedger',
    value: string
  ) {
    const at = fromDatetimeLocalValue(value)
    if (!at) return
    return withFreshClock((clock) => {
      const ledger = ledgerForTime(at, clock)
      if (ledger === null) return
      onDraftChange((current) => ({ ...current, [field]: String(ledger) }))
    })
  }

  function windowMomentValue(ledger: string) {
    const at = /^\d+$/.test(ledger)
      ? estimateLedgerTime(Number(ledger), formClock)
      : null
    return at ? toDatetimeLocalValue(at) : ''
  }

  return (
    <section
      id="schedule"
      className="bg-card grid gap-4 rounded-lg border p-5 shadow-sm"
    >
      <SectionHeader
        eyebrow="Ledger-bounded automation"
        icon={<CalendarClock className="text-primary" size={22} />}
        title="Scheduled payment"
      />

      <FormField
        label="Asset contract"
        onChange={(asset) =>
          onDraftChange((current) => ({ ...current, asset }))
        }
        value={draft.asset}
      />
      <FormField
        label="Destination"
        onChange={(destination) =>
          onDraftChange((current) => ({ ...current, destination }))
        }
        value={draft.destination}
      />

      <div className="grid grid-cols-4 gap-3 max-xl:grid-cols-2 max-sm:grid-cols-1">
        <FormField
          action={
            <Button
              onClick={() =>
                onDraftChange((current) => ({
                  ...current,
                  intentId: makeIntentId(),
                }))
              }
              size="icon"
              title="Generate intent ID"
              type="button"
              variant="secondary"
            >
              <RefreshCcw size={16} />
            </Button>
          }
          label="Intent ID"
          onChange={(intentId) =>
            onDraftChange((current) => ({ ...current, intentId }))
          }
          value={draft.intentId}
        />
        <AmountInput
          assetId={draft.asset}
          defaultText="0.1"
          label="Amount per execution"
          onChange={(amount) =>
            onDraftChange((current) => ({ ...current, amount }))
          }
          value={draft.amount}
        />
        <FormField
          label="Max executions"
          onChange={(maxExecutions) =>
            onDraftChange((current) => ({ ...current, maxExecutions }))
          }
          value={draft.maxExecutions}
        />
        <FormField
          label="Interval ledgers"
          onChange={(intervalLedgers) =>
            onDraftChange((current) => ({ ...current, intervalLedgers }))
          }
          value={draft.intervalLedgers ?? '0'}
        />
      </div>

      <div className="bg-background grid gap-3 rounded-md border p-3">
        <span className="text-muted-foreground text-xs font-semibold uppercase">
          Execution window
        </span>

        <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
          <div className="grid gap-2">
            <Label>Opens at</Label>
            <Input
              onChange={(event) =>
                onPickWindowMoment('startLedger', event.target.value)
              }
              type="datetime-local"
              value={windowMomentValue(draft.startLedger)}
            />
          </div>
          <div className="grid gap-2">
            <Label>Closes at</Label>
            <Input
              onChange={(event) =>
                onPickWindowMoment('endLedger', event.target.value)
              }
              type="datetime-local"
              value={windowMomentValue(draft.endLedger)}
            />
          </div>
        </div>

        <small className="text-muted-foreground">
          Each pick reads the current ledger first and converts against it, so a
          form left open does not drift. The resolution is one ledger, about{' '}
          {LEDGER_CLOSE_SECONDS}s — finer than that is not expressible on-chain.
        </small>

        {draftWindow ? (
          <small className="text-muted-foreground grid gap-0.5">
            <span>
              Opens {formatLedgerMoment(draftWindow.startLedger, formClock)},
              closes {formatLedgerMoment(draftWindow.endLedger, formClock)}.
            </span>
            <span>
              Signed as ledgers{' '}
              <code className="text-xs">
                {draftWindow.startLedger} - {draftWindow.endLedger}
              </code>
              . These are the `u32` values the intent stores; the dates above
              are a reading of them.
            </span>
          </small>
        ) : (
          <small className="text-muted-foreground">
            No window set yet. Pick both moments, or take the default with the
            button below.
          </small>
        )}

        {windowNotices.map((notice) => (
          <div
            className={
              notice.level === 'error'
                ? 'flex items-start gap-2 rounded-md bg-red-100 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200'
                : 'flex items-start gap-2 rounded-md bg-amber-100 p-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-200'
            }
            key={notice.message}
          >
            <AlertTriangle className="mt-0.5 shrink-0" size={18} />
            <span>{notice.message}</span>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button onClick={onUseLedgerWindow} variant="secondary">
          <Workflow size={18} />
          Default window
        </Button>
        <Button onClick={onScheduleSimulation}>
          <CalendarClock size={18} />
          Simulate schedule
        </Button>
        <Button
          disabled={
            !wallet.connected ||
            windowBlocked ||
            amountProblem !== null ||
            submitScheduleMutation.isPending
          }
          onClick={onScheduleSubmit}
          title={
            windowBlocked
              ? 'This window has already closed.'
              : (amountProblem ?? undefined)
          }
        >
          {submitScheduleMutation.isPending ? (
            <Loader2 className="animate-spin" size={18} />
          ) : (
            <Wallet size={18} />
          )}
          Approve & create
        </Button>
        <Button
          disabled={
            !createdScheduleJob ||
            !wallet.address ||
            createdJobQueued !== undefined ||
            queueRelayerJobMutation.isPending
          }
          onClick={() => queueRelayerJobMutation.mutate()}
          title={
            createdJobQueued
              ? `Already queued with the relayer (${createdJobQueued.status}).`
              : undefined
          }
          variant="secondary"
        >
          <RadioTower size={18} />
          {createdJobQueued ? 'Queued' : 'Queue relayer'}
        </Button>
      </div>

      {createdScheduleJob ? (
        <div className="bg-secondary text-muted-foreground flex items-start gap-2 rounded-md p-3 text-sm">
          <CheckCircle2 className="text-primary mt-0.5 shrink-0" size={18} />
          <span>
            Intent {truncateAddress(createdScheduleJob.intentId, 8, 8)} is
            confirmed and ready to queue for ledgers{' '}
            {createdScheduleJob.startLedger} - {createdScheduleJob.endLedger}.
          </span>
        </div>
      ) : null}

      <div className="bg-secondary text-muted-foreground flex items-start gap-2 rounded-md p-3 text-sm">
        <CircleDashed className="text-primary mt-0.5 shrink-0" size={18} />
        <span>
          Ledger windows are approximate in wall-clock terms. At about{' '}
          {LEDGER_CLOSE_SECONDS}s per ledger, the default window starts near two
          minutes from now and lasts one hour.
        </span>
      </div>

      <div className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground text-xs font-semibold uppercase">
            Scheduled payments on this treasury
          </span>
          <Button
            disabled={!wallet.connected || intentsQuery.isFetching}
            onClick={() => intentsQuery.refetch()}
            size="sm"
            variant="secondary"
          >
            {intentsQuery.isFetching ? (
              <Loader2 className="animate-spin" size={16} />
            ) : (
              <RefreshCcw size={16} />
            )}
            Refresh
          </Button>
        </div>

        {intents.length ? (
          <div className="grid grid-cols-2 gap-3 max-xl:grid-cols-1">
            {intents.map((intent) => {
              const status = describeIntentStatus(intent, latestIntentLedger)
              const queued = queuedJobs.get(normalizeIntentId(intent.intentId))
              return (
                <div
                  className="bg-background grid content-start gap-2 rounded-lg border p-4"
                  key={intent.intentId}
                >
                  <div className="flex items-center justify-between gap-2">
                    <strong
                      className="font-mono text-sm"
                      title={intent.intentId}
                    >
                      {truncateAddress(intent.intentId, 8, 8)}
                    </strong>
                    <Badge
                      className="w-fit"
                      variant={INTENT_STATUS_VARIANTS[status]}
                    >
                      {status}
                    </Badge>
                  </div>
                  <span className="text-muted-foreground text-sm">
                    {intent.amount === null ? (
                      'amount unreadable'
                    ) : intent.asset === null ? (
                      `${intent.amount} base units`
                    ) : (
                      <AssetAmount
                        assetId={intent.asset}
                        units={intent.amount}
                      />
                    )}{' '}
                    to{' '}
                    <span title={intent.destination ?? undefined}>
                      {truncateAddress(intent.destination, 7, 6)}
                    </span>
                  </span>
                  <small className="text-muted-foreground grid gap-0.5">
                    <span>
                      opens{' '}
                      {formatLedgerMoment(intent.startLedger, intentClock)} ·
                      closes {formatLedgerMoment(intent.endLedger, intentClock)}
                    </span>
                    <span>
                      ledgers {intent.startLedger ?? '?'} -{' '}
                      {intent.endLedger ?? '?'} · {intent.executionCount ?? '?'}
                      /{intent.maxExecutions ?? '?'} executions · policy v
                      {intent.policyVersion ?? '?'}
                    </span>
                  </small>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={
                        !wallet.address ||
                        queued !== undefined ||
                        intent.unreadable ||
                        intent.startLedger === null ||
                        intent.endLedger === null ||
                        status === 'cancelled' ||
                        status === 'expired' ||
                        status === 'exhausted' ||
                        queueIntentMutation.isPending
                      }
                      onClick={() => queueIntentMutation.mutate(intent)}
                      size="sm"
                      title={
                        queued
                          ? `Already queued with the relayer (${queued.status}).`
                          : wallet.address
                            ? undefined
                            : 'Connect the wallet that signs for this treasury.'
                      }
                      variant="secondary"
                    >
                      <RadioTower size={16} />
                      {queued ? 'Queued' : 'Queue relayer'}
                    </Button>
                    <Button
                      disabled={status === 'cancelled' || intent.unreadable}
                      onClick={() => setCancelIntentId(intent.intentId)}
                      size="sm"
                      variant="secondary"
                    >
                      <XCircle size={16} />
                      Load into cancel form
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="bg-background text-muted-foreground grid min-h-32 place-items-center rounded-lg border border-dashed p-6 text-center text-sm">
            {wallet.connected
              ? 'No scheduled payment was created on this treasury within the RPC event window.'
              : "Connect a wallet to list this treasury's scheduled payments."}
          </div>
        )}

        <div className="bg-secondary text-muted-foreground flex items-start gap-2 rounded-md p-3 text-sm">
          <CircleDashed className="text-primary mt-0.5 shrink-0" size={18} />
          <span>
            <code>intent_registry</code> has no listing entrypoint, so this
            reads the ids from its <code>IntentCreated</code> events and the
            state from <code>get_intent</code>. RPC keeps events for a rolling
            window
            {eventRetentionDays === null
              ? ''
              : ` of about ${eventRetentionDays} days`}
            : an older intent disappears from this list while staying valid
            on-chain and executable by the relayer. Times are estimated at{' '}
            {LEDGER_CLOSE_SECONDS}s per ledger, so they drift the further ahead
            they reach.
            {intentsQuery.data?.truncated
              ? ' This scan hit its page limit, so the list may be incomplete.'
              : ''}
          </span>
        </div>
      </div>

      <div className="bg-background grid gap-3 rounded-md border p-3">
        <span className="text-muted-foreground text-xs font-semibold uppercase">
          Cancel an existing scheduled payment
        </span>
        <FormField
          label="Intent ID to cancel"
          onChange={setCancelIntentId}
          value={cancelIntentId}
        />
        <Button
          disabled={
            !wallet.connected ||
            cancelIntentId.length === 0 ||
            cancelScheduleMutation.isPending
          }
          onClick={() => cancelScheduleMutation.mutate()}
          variant="secondary"
        >
          {cancelScheduleMutation.isPending ? (
            <Loader2 className="animate-spin" size={18} />
          ) : (
            <XCircle size={18} />
          )}
          Cancel scheduled payment
        </Button>
      </div>
    </section>
  )
}
