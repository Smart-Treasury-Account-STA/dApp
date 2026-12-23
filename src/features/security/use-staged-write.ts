'use client'

import { useState } from 'react'

import { useMutation, useQueryClient } from '@tanstack/react-query'

import type { RecordResult } from '@/features/records/records-client'
import { describeWriteError } from '@/features/security/security-state'
import type { StagedWrite } from '@/features/treasury/components/write-confirm-dialog'
import { showNoticeToast } from '@/features/treasury/notice-toast'
import type { ContractSet } from '@/lib/env'
import { describeReceipt, isConfirmed } from '@/lib/receipt'
import type { ReceiptLabels } from '@/lib/receipt'
import { simulateWriteOperation } from '@/lib/stellarClient'
import type { WriteOperation } from '@/lib/treasuryWrites'
import { executeWriteOperation, walletSigner } from '@/lib/writeAuth'
import { collectWriteWarnings } from '@/lib/writeWarnings'
import type { ContextRule, TransactionReceipt, WalletState } from '@/types'

export type StageRequest = {
  operation: WriteOperation
  /** The address the target contract checks the write against, for the
   * "not the owner" warning: the policy engine admin (the creator) for a
   * limit, the smart account's current owner for pause and freeze. */
  ownerAddress: string | null
  labels: Pick<ReceiptLabels, 'confirmedTitle' | 'submittedTitle'>
  /**
   * For a signer write: the rule it targets and every rule of the treasury,
   * so the confirm step can say when the wallet cannot sign it alone or
   * when the write leaves a rule needing every signer.
   */
  rules?: { target?: ContextRule; all: ContextRule[]; currentLedger?: number }
  /** Words a refusal; defaults to the policy and recovery contracts' codes.
   * A smart account write passes its own, whose codes mean other things. */
  describeError?: (error: unknown) => string
  /**
   * Runs once the network has confirmed the write (status SUCCESS), and
   * never on a rejected or still-unknown transaction: for what must follow
   * only a write that happened, such as forgetting a removed member's name.
   */
  onConfirmed?: (receipt: TransactionReceipt) => void
}

/**
 * The write pipeline of `policy-section.tsx`, for the Security page:
 * simulate, collect the consequences (`collectWriteWarnings`), confirm in
 * `WriteConfirmDialog`, then sign and submit through
 * `executeWriteOperation`. Nothing reaches the wallet before the confirm.
 */
export function useStagedWrite({
  contracts,
  currentVersion,
  wallet,
  onWritten,
  record,
}: {
  contracts: ContractSet
  currentVersion: number
  wallet: WalletState
  /** Runs after a write was submitted, whatever its outcome, once
   * `['treasury']` is invalidated. */
  onWritten?: () => void
  /**
   * Records a confirmed write with the server (a change, a deposit), so
   * Activity lists it at once. Never turns the write into an error: a
   * refusal is logged, and a missing wallet session (401) is left to the
   * indexer.
   */
  record?: (txHash: string) => Promise<RecordResult<unknown>>
}) {
  const queryClient = useQueryClient()
  const [pending, setPending] = useState<StagedWrite | null>(null)
  const [request, setRequest] = useState<StageRequest | null>(null)

  const stageMutation = useMutation({
    mutationFn: async ({ operation, ownerAddress, rules }: StageRequest) => {
      if (!wallet.address) throw new Error('Connect a wallet first.')
      await simulateWriteOperation(operation, wallet.address)
      return {
        operation,
        // None of these writes is bump_version, the one check that reads the
        // relayer queue's pinned versions, so there are none to fetch.
        warnings: collectWriteWarnings(operation, {
          currentVersion,
          pinnedVersions: [],
          connectedAddress: wallet.address,
          ownerAddress,
          ...(rules
            ? {
                targetRule: rules.target,
                allRules: rules.all,
                currentLedger: rules.currentLedger,
              }
            : {}),
        }),
      }
    },
    onSuccess: (staged, staging) => {
      setRequest(staging)
      setPending(staged)
    },
    onError: (error, staging) =>
      showNoticeToast({
        ok: false,
        title: 'Rejected before signing',
        detail: (staging.describeError ?? describeWriteError)(error),
      }),
  })

  const writeMutation = useMutation({
    mutationFn: async (operation: WriteOperation) => {
      if (!wallet.address) throw new Error('Connect a wallet first.')
      return executeWriteOperation(
        operation,
        walletSigner(wallet.address),
        contracts
      )
    },
    onSuccess: (receipt) => {
      showNoticeToast(
        describeReceipt(
          receipt,
          request?.labels ?? {
            confirmedTitle: 'Change confirmed',
            submittedTitle: 'Change submitted',
          }
        )
      )
      setPending(null)
      void queryClient.invalidateQueries({ queryKey: ['treasury'] })
      onWritten?.()
      if (!isConfirmed(receipt)) return
      request?.onConfirmed?.(receipt)
      if (record) {
        void record(receipt.hash).then((result) => {
          if (!result.ok && result.status !== 401) {
            console.warn('The write was not recorded:', result.error)
          }
          void queryClient.invalidateQueries({ queryKey: ['records'] })
        })
      }
    },
    onError: (error) => {
      showNoticeToast({
        ok: false,
        title: 'Change failed',
        detail: (request?.describeError ?? describeWriteError)(error),
      })
      setPending(null)
    },
  })

  return {
    /** Simulates and stages `request`; `onStaged` runs once it is ready to
     * confirm (an input dialog closes then, so two dialogs never stack). */
    stage: (request: StageRequest, onStaged?: () => void) =>
      stageMutation.mutate(request, { onSuccess: () => onStaged?.() }),
    staging: stageMutation.isPending,
    pending,
    cancel: () => setPending(null),
    submit: () => pending && writeMutation.mutate(pending.operation),
    submitting: writeMutation.isPending,
  }
}
