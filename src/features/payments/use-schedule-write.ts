'use client'

import { useState } from 'react'

import { useRouter } from 'next/navigation'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import {
  afterIntentCheck,
  afterScheduleSubmit,
  liveScheduleProblem,
  prepareSchedule,
  scheduleLabels,
  scheduleOperation,
} from '@/features/payments/schedule-request'
import type { ScheduleRequest } from '@/features/payments/schedule-request'
import { withLandedRetries } from '@/features/records/landed-retry'
import { landedRecordNotice } from '@/features/records/payment-records'
import { recordKeys } from '@/features/records/queries'
import { sessionForRecords } from '@/features/records/record-session'
import {
  postLandedOrder,
  postSignedOrder,
} from '@/features/records/records-client'
import { describeWriteError } from '@/features/security/security-state'
import type { StagedWrite } from '@/features/treasury/components/write-confirm-dialog'
import { validateScheduleDraft } from '@/features/treasury/drafts'
import { showNoticeToast } from '@/features/treasury/notice-toast'
import { treasuryKeys } from '@/features/treasury/queries'
import { fetchRelayerJobs } from '@/features/treasury/relayer-client'
import { projectSchedule } from '@/lib/calendarSchedule'
import type { ContractSet } from '@/lib/env'
import { makeIntentId, makeNonce } from '@/lib/format'
import { describeReceipt } from '@/lib/receipt'
import { overviewSubPageHref } from '@/lib/shell'
import {
  approveAndSubmitSchedule,
  checkScheduledIntentExists,
  loadChainClock,
  loadContextRules,
  loadTreasurySnapshot,
  simulatePolicy,
} from '@/lib/stellarClient'
import { walletSigner } from '@/lib/writeAuth'
import { collectWriteWarnings } from '@/lib/writeWarnings'
import type {
  ScheduleDraft,
  SimulationResult,
  TransactionReceipt,
  WalletSigning,
  WalletState,
} from '@/types'

type StagedSchedule = {
  write: StagedWrite
  draft: ScheduleDraft
  request: ScheduleRequest
  reference: string | null
}

type StageResult =
  | { ok: true; staged: StagedSchedule }
  | { ok: false; notice: SimulationResult; reset: boolean }

type WriteResult =
  | {
      kind: 'receipt'
      receipt: TransactionReceipt
      /** What to say of the record and the queue, or null. */
      notQueued: { title: string; detail: string } | null
    }
  | { kind: 'error'; error: unknown; signed: boolean }

function trackedSigner(address: string) {
  const state = { signed: false }
  const wallet = walletSigner(address)
  const signer: WalletSigning = {
    ...wallet,
    signTransaction: async (transactionXdr, signerAddress) => {
      const signed = await wallet.signTransaction(transactionXdr, signerAddress)
      if (signed) state.signed = true
      return signed
    },
  }
  return { signer, state }
}

/**
 * The write path of a scheduled or recurring payment: create, record and
 * queue as one flow.
 *
 * Staging reads the treasury afresh (status, policy version), checks the
 * relayer has room for one more schedule, projects the calendar plan from
 * the chain's own clock, checks the draft and simulates the policy, and
 * makes sure the wallet session the record routes need is open: no
 * schedule is signed that nothing would execute.
 *
 * Once signed, the envelope is recorded with the plan and the creator's
 * reference (`onSigned`); once confirmed, the landed transaction is
 * recorded too, and that request queues the relayer job. It carries the
 * plan the relayer holds each payment to, so it is sent again a few times
 * when it fails (`withLandedRetries`); still failing, nothing is queued:
 * Upcoming queues it, warning that the schedule has no saved dates. A
 * schedule the server could not queue says why.
 *
 * The form keeps one intent id until a schedule from it is confirmed, as
 * a payment form keeps its nonce.
 */
export function useScheduleWrite({
  contracts,
  onSpent,
  wallet,
}: {
  contracts: ContractSet
  /** Clears the form: a schedule from it was created. */
  onSpent: () => void
  wallet: WalletState
}) {
  const queryClient = useQueryClient()
  const router = useRouter()
  const [staged, setStaged] = useState<StagedSchedule | null>(null)
  const [intentId, setIntentId] = useState(makeIntentId)

  const stageMutation = useMutation({
    mutationFn: async ({
      intentId,
      reference,
      request,
    }: {
      intentId: string
      reference: string | null
      request: ScheduleRequest
    }): Promise<StageResult> => {
      const address = wallet.address
      if (!address) throw new Error('Connect a wallet first.')

      const snapshot = await queryClient.fetchQuery({
        queryKey: treasuryKeys.snapshot(address, contracts.smartAccount),
        queryFn: () => loadTreasurySnapshot(address, contracts),
        staleTime: 0,
      })
      if (snapshot.status.frozen) throw new Error('This treasury is frozen.')
      if (snapshot.status.paused) throw new Error('This treasury is paused.')

      const full = liveScheduleProblem(
        await fetchRelayerJobs(contracts.smartAccount)
      )
      if (full) throw new Error(full)

      const projection = projectSchedule(request.plan, await loadChainClock())
      const draft = prepareSchedule(request, {
        intentId,
        nonce: makeNonce(),
        policyVersion: snapshot.policyVersion,
        projection,
      })
      validateScheduleDraft(draft)

      const policy = await simulatePolicy(address, draft, contracts)
      if (!policy.ok) return { ok: false, notice: policy, reset: false }

      const intentCheck = afterIntentCheck(
        await checkScheduledIntentExists(address, intentId, contracts)
      )
      if (!intentCheck.ok) {
        return {
          ok: false,
          notice: { ok: false, ...intentCheck.notice },
          reset: true,
        }
      }

      const rules = await queryClient.fetchQuery({
        queryKey: treasuryKeys.rules(address, contracts.smartAccount),
        queryFn: () => loadContextRules(address, contracts),
        staleTime: 30_000,
      })
      // Last, so a schedule refused above never asked for a sign-in.
      await sessionForRecords({
        address,
        queryClient,
        required: true,
        walletName: wallet.walletName,
      })
      const operation = scheduleOperation(
        request,
        contracts.smartAccount,
        intentId,
        projection
      )
      return {
        ok: true,
        staged: {
          write: {
            operation,
            warnings: collectWriteWarnings(operation, {
              currentVersion: snapshot.policyVersion,
              pinnedVersions: [],
              connectedAddress: address,
              ownerAddress: null,
              allRules: rules,
              currentLedger: snapshot.latestLedger,
            }),
          },
          draft,
          request,
          reference,
        },
      }
    },
    onSuccess: (result) => {
      if (result.ok) {
        setStaged(result.staged)
        return
      }
      showNoticeToast(result.notice)
      if (result.reset) {
        setIntentId(makeIntentId())
        onSpent()
      }
    },
    onError: (error) =>
      showNoticeToast({
        ok: false,
        title: 'Rejected before signing',
        detail: describeWriteError(error),
      }),
  })

  const writeMutation = useMutation({
    mutationFn: async ({
      draft,
      reference,
      request,
    }: StagedSchedule): Promise<WriteResult> => {
      if (!wallet.address) throw new Error('Connect a wallet first.')
      const { signer, state } = trackedSigner(wallet.address)
      const smartAccountId = contracts.smartAccount
      const extras = { reference, plan: request.plan }
      try {
        const receipt = await approveAndSubmitSchedule(
          signer,
          draft,
          contracts,
          {
            onSigned: (signedEnvelopeXdr) =>
              void postSignedOrder(smartAccountId, {
                signedEnvelopeXdr,
                ...extras,
              }),
          }
        )
        const recorded =
          receipt.status === 'SUCCESS'
            ? await withLandedRetries(() =>
                postLandedOrder(smartAccountId, {
                  txHash: receipt.hash,
                  ...extras,
                })
              )
            : null
        return {
          kind: 'receipt',
          receipt,
          notQueued: recorded && landedRecordNotice(recorded),
        }
      } catch (error) {
        return { kind: 'error', error, signed: state.signed }
      }
    },
    onSuccess: (result, { request }) => {
      const decision = afterScheduleSubmit(
        result.kind === 'receipt'
          ? { kind: 'receipt', status: result.receipt.status }
          : {
              kind: 'error',
              signed: result.signed,
              submissionRejected:
                result.error instanceof Error &&
                result.error.name === 'SubmissionRejectedError',
              detail: describeWriteError(result.error),
            }
      )
      showNoticeToast(
        decision.notice
          ? { ok: false, ...decision.notice }
          : result.kind === 'receipt'
            ? describeReceipt(result.receipt, scheduleLabels(request))
            : null
      )
      const notQueued = result.kind === 'receipt' ? result.notQueued : null
      if (notQueued) {
        toast.warning(notQueued.title, { description: notQueued.detail })
      }
      setStaged(null)
      if (decision.intent === 'renew') setIntentId(makeIntentId())
      if (result.kind === 'receipt' || result.signed) {
        void queryClient.invalidateQueries({ queryKey: ['treasury'] })
        void queryClient.invalidateQueries({ queryKey: ['relayer-jobs'] })
        void queryClient.invalidateQueries({
          queryKey: recordKeys.all(contracts.smartAccount),
        })
      }
      if (decision.next === 'upcoming') {
        onSpent()
        router.push(overviewSubPageHref(contracts.smartAccount, 'upcoming'))
      }
    },
    onError: (error) => {
      showNoticeToast({
        ok: false,
        title: 'Schedule not created',
        detail: describeWriteError(error),
      })
      setStaged(null)
    },
  })

  return {
    /** `reference`: the creator's, as `referenceToSend` gives it. */
    stage: (request: ScheduleRequest, reference: string | null) =>
      stageMutation.mutate({ intentId, reference, request }),
    staging: stageMutation.isPending,
    pending: staged?.write ?? null,
    cancel: () => {
      if (!writeMutation.isPending) setStaged(null)
    },
    submit: () => staged && writeMutation.mutate(staged),
    submitting: writeMutation.isPending,
  }
}
