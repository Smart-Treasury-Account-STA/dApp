'use client'

import { useEffect, useMemo, useReducer, useRef, useState } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { Check, Circle, Loader2, TriangleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { NETWORK, STELLAR_CONFIG } from '@/config'
import { ensureRelayerSession } from '@/features/treasury/relayer-client'
import {
  registerTreasury,
  saveTreasuryDetails,
} from '@/features/treasury/treasuryRegistryClient'
import { invalidateSessionQueries } from '@/features/treasury/use-treasury-names'
import { deployAccount, readDeployResult } from '@/lib/deployAccount'
import { explorerUrl, shortAddress } from '@/lib/display'
import { errorMessage } from '@/lib/errorMessage'
import { treasuryHref } from '@/lib/shell'
import {
  checkIsGuardian,
  loadAssetDecimals,
  loadAssetRule,
  loadOperationAllowed,
} from '@/lib/stellarClient'
import { supportedTokens } from '@/lib/tokens'
import { signMessage } from '@/lib/wallet'
import { executeWriteOperation, walletSigner } from '@/lib/writeAuth'
import { useWallet } from '@/providers/wallet-provider'

import {
  type CreateDraft,
  clearDraft,
  draftKey,
  mergeStoredDeploy,
  readDraft,
  writeDraft,
} from './draft'
import { useRelayerSessionProbe } from './queries'
import { type RunDeps, runAction } from './run-action'
import {
  type RunnerAction,
  type RunnerEvent,
  type RunnerTaskId,
  initialRunnerState,
  nextAction,
  runnerReducer,
} from './runner'
import {
  type RunnerRow,
  finishLaterNote,
  pendingAfterCreation,
  runnerRows,
} from './runner-rows'

const REAL_DEPS: RunDeps = {
  deployAccount,
  readDeployResult,
  registerTreasury,
  saveTreasuryDetails,
  ensureRelayerSession,
  signMessage,
  checkIsGuardian,
  loadOperationAllowed,
  loadAssetRule,
  loadAssetDecimals,
  executeWriteOperation,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

function taskFor(action: RunnerAction): RunnerTaskId | null {
  switch (action.kind) {
    case 'open-session':
      return 'session'
    case 'deploy':
      return 'deploy'
    case 'register':
      return 'register'
    case 'save-details':
      return 'details'
    case 'add-guardian':
      return `guardian:${action.address}`
    case 'allow-operation':
      return `operation:${action.operation}`
    case 'set-limit':
      return `limit:${action.asset}`
    // A deploy being checked is already 'checking'; nothing starts.
    case 'check-deploy':
    case 'finished':
      return null
  }
}

/**
 * The last step: runs the approvals in order (sign in, deploy, register and
 * save details, one guardian each, then enabling payments and one limit per
 * token when the form holds limits) and shows them as a progress list. The
 * draft in localStorage mirrors the deploy hash and result until the details
 * are saved, so a reload resumes (by hash, never by deploying again). Once
 * they are saved the draft is gone: guardians still to add are finished from
 * the banner on the treasury, payments and limits from its Security page.
 */
export function CreateRunner({ draft }: { draft: CreateDraft }) {
  const { wallet } = useWallet()
  const probe = useRelayerSessionProbe()

  if (draft.owner !== wallet.address) {
    return (
      <section className="flex flex-col gap-3">
        <p className="m-0 text-sm">
          Connect {shortAddress(draft.owner)} to continue creating this
          treasury.
        </p>
      </section>
    )
  }
  if (draft.formInvalid) {
    // The stored details can no longer be read, but the hash is kept. Nothing
    // runs and nothing is written back from here.
    return (
      <section className="border-danger text-danger flex flex-col gap-2 rounded-lg border p-4 text-sm">
        <span>
          This treasury&apos;s saved details can no longer be read, so it can
          not be resumed here.
        </span>
        {draft.deploy || draft.deployed ? (
          <a
            className="underline"
            href={explorerUrl(
              'tx',
              (draft.deployed ?? draft.deploy)?.txHash as string
            )}
            rel="noreferrer"
            target="_blank"
          >
            Transaction{' '}
            {shortAddress((draft.deployed ?? draft.deploy)?.txHash as string)}
          </a>
        ) : null}
        <span>Check My treasuries before creating another one.</span>
        <StartOver
          confirmText="A treasury may already exist on-chain for this transaction. Starting over forgets it here, and creating again would make a second treasury."
          storageKey={draftKey(NETWORK.id, draft.owner)}
        />
      </section>
    )
  }
  if (probe.isPending) {
    return <p className="text-muted-foreground m-0 text-sm">Loading…</p>
  }
  if (probe.isError && !probe.data) {
    return (
      <section className="flex flex-col items-start gap-3">
        <p className="m-0 text-sm">Could not check sign-in.</p>
        <Button onClick={() => void probe.refetch()} variant="secondary">
          Retry
        </Button>
      </section>
    )
  }
  const needsSession = !(
    probe.data?.active === true && probe.data.subject === draft.owner
  )
  // Keyed by the draft key so a different wallet or network never inherits
  // another draft's reducer state, mirror writes or next action.
  return (
    <RunnerBody
      draft={draft}
      key={draftKey(NETWORK.id, draft.owner)}
      needsSession={needsSession}
    />
  )
}

function RunnerBody({
  draft: draftProp,
  needsSession,
}: {
  draft: CreateDraft
  needsSession: boolean
}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const { wallet } = useWallet()
  const owner = draftProp.owner
  const key = draftKey(NETWORK.id, owner)

  // The prop may be older than storage (another tab, an earlier write), and
  // the mirror below writes at mount: storage wins for the deploy hash and
  // result, so a stale prop can never clobber a stored hash.
  const [draft] = useState(() =>
    mergeStoredDeploy(draftProp, readDraft(window.localStorage, key))
  )

  const [state, dispatch] = useReducer(runnerReducer, undefined, () =>
    initialRunnerState({
      needsSession,
      guardians: draft.form.guardians.map((g) => g.address),
      limits: draft.form.limits.map((limit) => limit.asset),
      draft,
    })
  )

  // The draft as the runner currently knows it: the form plus whatever the
  // deploy has recorded. It is what is stored and what actions read.
  const current = useMemo<CreateDraft>(() => {
    const next: CreateDraft = { ...draft }
    delete next.deploy
    delete next.deployed
    if (state.deploy) next.deploy = state.deploy
    if (state.deployed) next.deployed = state.deployed
    return next
  }, [draft, state.deploy, state.deployed])

  const mounted = useRef(true)
  const inFlight = useRef(false)
  const finishing = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const detailsDone =
    state.tasks.find((t) => t.id === 'details')?.status === 'done'

  const tokenSymbols = useMemo(
    () =>
      Object.fromEntries(
        supportedTokens().map((token) => [token.contractId, token.symbol])
      ),
    []
  )

  // Mirror the draft after every change, until the details are saved: from
  // then on the database knows the guardians and the draft is cleared.
  useEffect(() => {
    if (detailsDone) return
    try {
      writeDraft(window.localStorage, key, current)
    } catch {
      // Best effort. The deploy hash itself was stored before submitting.
    }
  }, [current, detailsDone, key])

  const action = nextAction(state)
  const actionKey = action ? JSON.stringify(action) : ''
  useEffect(() => {
    if (!action || action.kind === 'finished') return
    // A deploy in 'checking' keeps its action while the check runs.
    if (inFlight.current) return
    inFlight.current = true
    const id = taskFor(action)
    if (id) dispatch({ type: 'started', id })
    void runAction(action, {
      wallet: walletSigner(owner),
      draft: current,
      storage: window.localStorage,
      key,
      dispatch: (event) => {
        if (mounted.current) dispatch(event)
      },
      executor: STELLAR_CONFIG.relayerExecutorAddress as string,
      defaultAsset: STELLAR_CONFIG.contracts.defaultAsset,
      tokenSymbols,
      deps: REAL_DEPS,
      isActive: () => mounted.current,
    })
      .catch((error: unknown): RunnerEvent => ({
        type: 'failed',
        id: id ?? 'deploy',
        error: errorMessage(error),
      }))
      .then((event) => {
        inFlight.current = false
        if (action.kind === 'open-session' && event.type !== 'failed') {
          void invalidateSessionQueries(queryClient)
        }
        if (mounted.current) dispatch(event)
      })
    // `action` is derived from `state`; its key stands in for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionKey, owner, key])

  useEffect(() => {
    if (action?.kind !== 'finished' || finishing.current) return
    if (!state.deployed) return
    finishing.current = true
    const id = state.deployed.smartAccountId
    void refreshTreasuries(queryClient, wallet.address)
      .then(() => invalidateSessionQueries(queryClient))
      .finally(() => router.push(treasuryHref(id, 'overview')))
  }, [action?.kind, queryClient, router, state.deployed, wallet.address])

  const guardianNames = useMemo(
    () =>
      Object.fromEntries(draft.form.guardians.map((g) => [g.address, g.name])),
    [draft.form.guardians]
  )
  const rows = runnerRows(state, draft.form.name, guardianNames, tokenSymbols)
  // Only once the treasury exists and its details are saved: before that,
  // closing the page is resumed from the draft, not from the treasury.
  const pending = pendingAfterCreation(state)
  const laterNote =
    state.deployed && detailsDone ? finishLaterNote(pending) : null

  return (
    <section className="flex flex-col gap-5">
      <h2 className="m-0 text-xl font-semibold">Create {draft.form.name}</h2>
      <p className="text-muted-foreground m-0 text-sm">
        Keep this page open. Your wallet asks you to approve each step.
      </p>

      {state.stopped === 'code-mismatch' ? (
        <div
          className="border-danger text-danger flex flex-col gap-2 rounded-lg border p-4 text-sm"
          role="alert"
        >
          <strong>Do not fund this treasury.</strong>
          <span>
            Its code does not match the published code
            {state.deployed
              ? ` (${shortAddress(state.deployed.smartAccountId)})`
              : ''}
            . It was not registered.
          </span>
          <StartOver
            confirmText="A treasury exists on-chain and must not be funded. Starting over forgets it here and creates another one."
            storageKey={key}
          />
        </div>
      ) : null}
      {state.stopped === 'unverifiable' ? (
        <div
          className="border-danger text-danger flex flex-col gap-2 rounded-lg border p-4 text-sm"
          role="alert"
        >
          <span>
            We can&apos;t confirm whether this treasury was created. The network
            no longer reports on its transaction.
          </span>
          {state.deploy ? (
            <a
              className="underline"
              href={explorerUrl('tx', state.deploy.txHash)}
              rel="noreferrer"
              target="_blank"
            >
              Transaction {shortAddress(state.deploy.txHash)}
            </a>
          ) : null}
          <span>Check My treasuries before creating another one.</span>
          <StartOver
            confirmText="A treasury may already exist on-chain for this transaction. Starting over forgets it here, and creating again would make a second treasury."
            storageKey={key}
          />
        </div>
      ) : null}
      {state.stopped === 'factory-changed' ? (
        <div
          className="border-danger text-danger rounded-lg border p-4 text-sm"
          role="alert"
        >
          Do not create. The factory no longer matches the published code.
        </div>
      ) : null}

      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map((row) => (
          <Row
            canRetry={!state.stopped}
            key={row.key}
            onRetry={() => dispatch({ type: 'retry' })}
            row={row}
          />
        ))}
      </ol>

      {laterNote ? (
        <p className="text-muted-foreground m-0 text-sm">{laterNote}</p>
      ) : null}
      {state.deployed && laterNote ? (
        <p className="m-0 text-sm">
          <Link
            className="text-info underline"
            href={treasuryHref(
              state.deployed.smartAccountId,
              // The banner for guardians is on Overview; with only payments
              // and limits left, Security is where they are finished.
              pending.guardians ? 'overview' : 'security'
            )}
            onClick={() => void refreshTreasuries(queryClient, wallet.address)}
          >
            Finish later
          </Link>
        </p>
      ) : null}
    </section>
  )
}

/**
 * Drops what was read before the run: the wallet's list of treasuries, and
 * every treasury read (guardians, allowed operations, limits), so Overview
 * and Security show what the approvals just wrote.
 */
function refreshTreasuries(queryClient: QueryClient, address: string | null) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: ['treasuries', 'mine', address],
    }),
    queryClient.invalidateQueries({ queryKey: ['treasury'] }),
  ])
}

function StartOver({
  confirmText,
  storageKey,
}: {
  confirmText: string
  storageKey: string
}) {
  const [confirming, setConfirming] = useState(false)
  if (!confirming) {
    return (
      <div>
        <Button
          onClick={() => setConfirming(true)}
          size="sm"
          variant="secondary"
        >
          Start over
        </Button>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      <span>{confirmText}</span>
      <div className="flex gap-2">
        <Button
          onClick={() => {
            try {
              clearDraft(window.localStorage, storageKey)
            } catch {
              // Nothing more can be done; the reload shows what is stored.
            }
            // A full load of this very page (already under the app base path):
            // it rereads the now empty draft.
            window.location.reload()
          }}
          size="sm"
          variant="destructive"
        >
          Start over anyway
        </Button>
        <Button
          onClick={() => setConfirming(false)}
          size="sm"
          variant="secondary"
        >
          Cancel
        </Button>
      </div>
    </div>
  )
}

function Row({
  canRetry,
  onRetry,
  row,
}: {
  canRetry: boolean
  onRetry: () => void
  row: RunnerRow
}) {
  const busy = row.status === 'running' || row.status === 'checking'
  return (
    <li
      className="border-border flex items-start gap-3 rounded-lg border p-3"
      data-status={row.status}
    >
      <span className="mt-0.5 shrink-0">
        {row.status === 'done' ? (
          <Check aria-hidden className="text-success" size={18} />
        ) : busy ? (
          <Loader2 aria-hidden className="animate-spin" size={18} />
        ) : row.status === 'failed' ? (
          <TriangleAlert aria-hidden className="text-warning" size={18} />
        ) : (
          <Circle aria-hidden className="text-faint" size={18} />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">{row.title}</span>
        {row.detail ? (
          <span
            className={
              row.status === 'done'
                ? 'text-success text-[13px]'
                : 'text-muted-foreground text-[13px]'
            }
          >
            {row.detail}
          </span>
        ) : null}
        {row.status === 'failed' && row.error ? (
          <span className="text-warning text-[13px]" role="alert">
            {row.error}
          </span>
        ) : null}
      </div>
      {row.status === 'failed' && canRetry ? (
        <Button onClick={onRetry} size="sm" variant="secondary">
          Retry
        </Button>
      ) : null}
    </li>
  )
}
