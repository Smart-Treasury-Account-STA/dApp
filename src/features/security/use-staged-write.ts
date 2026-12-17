'use client'

import { useState } from 'react'

import { useMutation, useQueryClient } from '@tanstack/react-query'

import { describeWriteError } from '@/features/security/security-state'
import type { StagedWrite } from '@/features/treasury/components/write-confirm-dialog'
import { showNoticeToast } from '@/features/treasury/notice-toast'
import type { ContractSet } from '@/lib/env'
import { describeReceipt } from '@/lib/receipt'
import type { ReceiptLabels } from '@/lib/receipt'
import { simulateWriteOperation } from '@/lib/stellarClient'
import type { WriteOperation } from '@/lib/treasuryWrites'
import { executeWriteOperation, walletSigner } from '@/lib/writeAuth'
import { collectWriteWarnings } from '@/lib/writeWarnings'
import type { WalletState } from '@/types'

export type StageRequest = {
  operation: WriteOperation
  /** The address the target contract checks the write against, for the
   * "not the owner" warning: the policy engine admin (the creator) for a
   * limit, the smart account's current owner for pause and freeze. */
  ownerAddress: string | null
  labels: Pick<ReceiptLabels, 'confirmedTitle' | 'submittedTitle'>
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
}: {
  contracts: ContractSet
  currentVersion: number
  wallet: WalletState
  /** Runs after a confirmed write, once `['treasury']` is invalidated. */
  onWritten?: () => void
}) {
  const queryClient = useQueryClient()
  const [pending, setPending] = useState<StagedWrite | null>(null)
  const [labels, setLabels] = useState<StageRequest['labels'] | null>(null)

  const stageMutation = useMutation({
    mutationFn: async ({ operation, ownerAddress }: StageRequest) => {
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
        }),
      }
    },
    onSuccess: (staged, request) => {
      setLabels(request.labels)
      setPending(staged)
    },
    onError: (error) =>
      showNoticeToast({
        ok: false,
        title: 'Rejected before signing',
        detail: describeWriteError(error),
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
          labels ?? {
            confirmedTitle: 'Change confirmed',
            submittedTitle: 'Change submitted',
          }
        )
      )
      setPending(null)
      void queryClient.invalidateQueries({ queryKey: ['treasury'] })
      onWritten?.()
    },
    onError: (error) => {
      showNoticeToast({
        ok: false,
        title: 'Change failed',
        detail: describeWriteError(error),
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
