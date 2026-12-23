'use client'

import { useState } from 'react'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { cancelLabels, signerRefusal } from '@/features/records/cancel-state'
import { recordKeys } from '@/features/records/queries'
import { sessionForRecords } from '@/features/records/record-session'
import { postCancellation } from '@/features/records/records-client'
import { queueWording } from '@/features/records/upcoming-state'
import { describeWriteError } from '@/features/security/security-state'
import { showNoticeToast } from '@/features/treasury/notice-toast'
import { treasuryKeys } from '@/features/treasury/queries'
import { queueRelayerJob } from '@/features/treasury/relayer-client'
import type { ContractSet } from '@/lib/env'
import type { UpcomingSchedule } from '@/lib/payments/upcoming'
import { describeReceipt, isConfirmed } from '@/lib/receipt'
import {
  loadContextRules,
  loadTreasurySnapshot,
  simulateWriteOperation,
} from '@/lib/stellarClient'
import { findAuthorizingPath } from '@/lib/treasurySecurity'
import { cancelScheduledPaymentOperation } from '@/lib/treasuryWrites'
import type { WriteOperation } from '@/lib/treasuryWrites'
import { executeWriteOperation, walletSigner } from '@/lib/writeAuth'
import type { WalletState } from '@/types'

/** The schedule a Cancel window is open on, with the words it shows. */
export type CancelTarget = {
  schedule: UpcomingSchedule
  /** The creator's name for the beneficiary, or its short address. */
  name: string
  amount: string
  date: string
}

export type CancelCheck =
  | { kind: 'checking' }
  | { kind: 'refused'; reason: string }
  | { kind: 'ready'; operation: WriteOperation }

function invalidateRecords(queryClient: QueryClient, smartAccountId: string) {
  void queryClient.invalidateQueries({ queryKey: ['treasury'] })
  void queryClient.invalidateQueries({
    queryKey: ['relayer-jobs', smartAccountId],
  })
  void queryClient.invalidateQueries({
    queryKey: recordKeys.all(smartAccountId),
  })
}

/**
 * Upcoming payments' two actions on a schedule.
 *
 * Cancel opens a window that checks before it offers the button: the
 * wallet's rules, then a simulation of `cancel_scheduled_payment` on the
 * schedule's intent (the upcoming view names it). A rule needing more
 * signers than this wallet is a certain refusal, stated, and the cancel is
 * never attempted. On confirm, a wallet session is opened when it can be,
 * before the approval, so that once the network confirms the cancel it is
 * recorded, which blocks the relayer's job at once. Without one, or when
 * the record fails, a quiet note says the list may lag; never an error:
 * the cancel happened on chain whatever the record says.
 *
 * Queue hands a schedule found unqueued to the relayer, which needs a
 * wallet session for this treasury. A schedule without saved dates (its
 * plan never reached the records) is paid as soon as the chain allows, days
 * before the dates shown maybe: a window says so first, and Queue there
 * queues it (`queueWording`).
 */
export function useScheduleActions({
  contracts,
  smartAccountId,
  wallet,
}: {
  contracts: ContractSet
  smartAccountId: string
  wallet: WalletState
}) {
  const queryClient = useQueryClient()
  const [target, setTarget] = useState<CancelTarget | null>(null)
  const [queueTarget, setQueueTarget] = useState<UpcomingSchedule | null>(null)

  const checkMutation = useMutation({
    mutationFn: async (schedule: UpcomingSchedule): Promise<CancelCheck> => {
      const address = wallet.address
      if (!address) throw new Error('Connect a wallet first.')
      // The rules first: a wallet that certainly cannot cancel is told so
      // before it is asked to sign in.
      const [rules, snapshot] = await Promise.all([
        queryClient.fetchQuery({
          queryKey: treasuryKeys.rules(address, contracts.smartAccount),
          queryFn: () => loadContextRules(address, contracts),
          staleTime: 30_000,
        }),
        queryClient.fetchQuery({
          queryKey: treasuryKeys.snapshot(address, contracts.smartAccount),
          queryFn: () => loadTreasurySnapshot(address, contracts),
          staleTime: 15_000,
        }),
      ])
      const refused = signerRefusal(
        findAuthorizingPath(rules, address, snapshot.latestLedger)
      )
      if (refused) return { kind: 'refused', reason: refused }
      const operation = cancelScheduledPaymentOperation({
        intentId: schedule.intentId,
        contracts,
      })
      await simulateWriteOperation(operation, address)
      return { kind: 'ready', operation }
    },
  })

  const cancelMutation = useMutation({
    mutationFn: async ({
      operation,
      schedule,
    }: {
      operation: WriteOperation
      schedule: UpcomingSchedule
    }) => {
      const address = wallet.address
      if (!address) throw new Error('Connect a wallet first.')
      // Before the approval: the wallet cannot ask for a second signature
      // while it signs the transaction. A wallet that cannot sign in, or a
      // sign-in refused, still cancels; only the record waits.
      const recordable = await sessionForRecords({
        address,
        queryClient,
        required: true,
        walletName: wallet.walletName,
      }).catch(() => false)
      const receipt = await executeWriteOperation(
        operation,
        walletSigner(address),
        contracts
      )
      if (!isConfirmed(receipt)) return { receipt, recorded: null }
      if (!recordable) return { receipt, recorded: false }
      const result = await postCancellation(
        smartAccountId,
        schedule.paymentId,
        receipt.hash
      )
      if (!result.ok) {
        console.warn('The cancellation was not recorded:', result.error)
      }
      return { receipt, recorded: result.ok }
    },
    onSuccess: ({ receipt, recorded }, { schedule }) => {
      showNoticeToast(
        describeReceipt(receipt, {
          confirmedTitle: cancelLabels(schedule.kind).confirmedTitle,
          submittedTitle: 'Cancellation submitted, not confirmed yet',
        })
      )
      if (recorded === false) {
        toast.message('Cancelled on chain', {
          description:
            'It may stay listed here for a few minutes, until the record catches up.',
        })
      }
      setTarget(null)
      checkMutation.reset()
      invalidateRecords(queryClient, smartAccountId)
    },
    onError: (error) =>
      showNoticeToast({
        ok: false,
        title: 'Not cancelled',
        detail: describeWriteError(error),
      }),
  })

  const queueMutation = useMutation({
    mutationFn: async (schedule: UpcomingSchedule) => {
      const address = wallet.address
      if (!address) throw new Error('Connect a wallet first.')
      await sessionForRecords({
        address,
        queryClient,
        required: true,
        walletName: wallet.walletName,
      })
      return queueRelayerJob({
        smartAccountId,
        intentId: schedule.intentId,
        startLedger: schedule.startLedger,
        endLedger: schedule.endLedger,
        maxExecutions: schedule.maxExecutions,
      })
    },
    onSuccess: (_job, schedule) => {
      toast.success('Queued', {
        description: queueWording(schedule.plan).success,
      })
      invalidateRecords(queryClient, smartAccountId)
    },
    onError: (error) =>
      toast.error('Not queued', {
        description:
          error instanceof Error ? error.message : 'Could not queue it.',
      }),
  })

  const check: CancelCheck | { kind: 'error'; reason: string } =
    checkMutation.isError
      ? { kind: 'error', reason: describeWriteError(checkMutation.error) }
      : (checkMutation.data ?? { kind: 'checking' })

  return {
    target,
    check,
    openCancel: (next: CancelTarget) => {
      setTarget(next)
      checkMutation.mutate(next.schedule)
    },
    closeCancel: () => {
      if (cancelMutation.isPending) return
      setTarget(null)
      checkMutation.reset()
    },
    confirmCancel: () => {
      if (target && check.kind === 'ready') {
        cancelMutation.mutate({
          operation: check.operation,
          schedule: target.schedule,
        })
      }
    },
    cancelling: cancelMutation.isPending,
    /** Queues a schedule with saved dates; opens the warning first for
     * one without. */
    queue: (schedule: UpcomingSchedule) => {
      if (queueWording(schedule.plan).warning) setQueueTarget(schedule)
      else queueMutation.mutate(schedule)
    },
    /** The schedule without saved dates the warning is open on. */
    queueTarget,
    confirmQueue: () => {
      if (!queueTarget) return
      queueMutation.mutate(queueTarget)
      setQueueTarget(null)
    },
    closeQueue: () => setQueueTarget(null),
    queueing: queueMutation.isPending ? queueMutation.variables : null,
  }
}
