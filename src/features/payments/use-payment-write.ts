'use client'

import { useState } from 'react'

import { useRouter } from 'next/navigation'

import { useMutation, useQueryClient } from '@tanstack/react-query'

import {
  afterNonceCheck,
  afterSubmit,
} from '@/features/payments/payment-outcome'
import {
  displayOperation,
  paymentLabels,
  paymentTotal,
  preparePayment,
} from '@/features/payments/payment-request'
import type {
  PaymentRequest,
  PreparedPayment,
} from '@/features/payments/payment-request'
import { balanceProblem } from '@/features/payments/payment-state'
import { recordKeys } from '@/features/records/queries'
import { sessionForRecords } from '@/features/records/record-session'
import {
  postLandedOrder,
  postSignedOrder,
} from '@/features/records/records-client'
import { describeWriteError } from '@/features/security/security-state'
import type { StagedWrite } from '@/features/treasury/components/write-confirm-dialog'
import {
  validatePaymentDraft,
  validateSplitDraft,
} from '@/features/treasury/drafts'
import { showNoticeToast } from '@/features/treasury/notice-toast'
import { assetHoldingQuery, treasuryKeys } from '@/features/treasury/queries'
import type { ContractSet } from '@/lib/env'
import { makeNonce } from '@/lib/format'
import { describeReceipt } from '@/lib/receipt'
import { treasuryHref } from '@/lib/shell'
import {
  approveAndSubmitSplit,
  approveAndSubmitTransfer,
  checkNonce,
  loadContextRules,
  loadTreasurySnapshot,
  simulatePolicy,
  simulateSplitPolicy,
} from '@/lib/stellarClient'
import { walletSigner } from '@/lib/writeAuth'
import { collectWriteWarnings } from '@/lib/writeWarnings'
import type {
  SimulationResult,
  TransactionReceipt,
  WalletSigning,
  WalletState,
} from '@/types'

/** A payment ready to sign: what the confirm step shows, and the draft
 * frozen at staging that the wallet signs, nonce and version included. */
type StagedPayment = {
  write: StagedWrite
  prepared: PreparedPayment
  request: PaymentRequest
  /** Set when the record routes will take it (a session is open), with
   * the creator's reference to keep; null leaves it to the indexer. */
  record: { reference: string | null } | null
}

type StageResult =
  | { ok: true; staged: StagedPayment }
  /** The policy engine refused it in simulation: its own words. Or the
   * form's nonce was already used, and the form is reset. */
  | { ok: false; notice: SimulationResult; reset: boolean }

/** What the wallet and the network answered. Never thrown, so the page
 * can tell an error before the signature from one after it. */
type WriteResult =
  | { kind: 'receipt'; receipt: TransactionReceipt }
  | { kind: 'error'; error: unknown; signed: boolean }

/** The wallet, with a note of when it has signed the transaction envelope:
 * an error after that point may come after the network accepted it. */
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
 * Records a payment beside its chain write: the signed envelope as soon as
 * the wallet has signed, then the landed transaction once confirmed. Both
 * are verified by the server against the chain, and both are quiet: a
 * refused or lost record never turns a payment into an error, and the
 * indexer still finds a payment nobody recorded (without its reference).
 */
function quietRecord(promise: Promise<{ ok: boolean }>) {
  void promise.then((result) => {
    if (!result.ok) console.warn('The payment record was refused.', result)
  })
}

/**
 * The write path of a payment, as `useStagedWrite` is for the other pages:
 * stage, confirm in the shared `WriteConfirmDialog`, then sign. Nothing
 * reaches the wallet before the confirm.
 *
 * Staging reads the treasury afresh (its status, the policy version to
 * sign, the balance), checks the nonce, checks the draft
 * (`validate*Draft`) and simulates the policy for every recipient.
 *
 * The form keeps one nonce until a payment from it is confirmed, so an
 * error after signing (outcome unknown) followed by a second "Pay" can
 * never send twice: the contract refuses the used nonce, and staging stops
 * first and resets the form (`onSpent`). Signing goes through
 * `approveAndSubmitTransfer` or `approveAndSubmitSplit`, which pass the
 * token to the authorization scope; `executeWriteOperation` does not, and
 * its scope check would refuse the token's `approve`.
 */
export function usePaymentWrite({
  contracts,
  onSpent,
  wallet,
}: {
  contracts: ContractSet
  /** Clears the form: a payment from it already went through. */
  onSpent: () => void
  wallet: WalletState
}) {
  const queryClient = useQueryClient()
  const router = useRouter()
  const [staged, setStaged] = useState<StagedPayment | null>(null)
  const [nonce, setNonce] = useState(makeNonce)

  const stageMutation = useMutation({
    mutationFn: async ({
      nonce,
      reference,
      request,
    }: {
      nonce: string
      reference: string | null
      request: PaymentRequest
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

      const nonceCheck = afterNonceCheck(
        await checkNonce(address, nonce, contracts)
      )
      if (!nonceCheck.ok) {
        return {
          ok: false,
          notice: { ok: false, ...nonceCheck.notice },
          reset: true,
        }
      }

      const prepared = preparePayment(request, {
        nonce,
        policyVersion: snapshot.policyVersion,
      })
      if (prepared.kind === 'transfer') validatePaymentDraft(prepared.draft)
      else validateSplitDraft(prepared.draft)

      const policy =
        prepared.kind === 'transfer'
          ? await simulatePolicy(address, prepared.draft, contracts)
          : await simulateSplitPolicy(address, prepared.draft, contracts)
      if (!policy.ok) return { ok: false, notice: policy, reset: false }

      const holding = await queryClient.fetchQuery({
        ...assetHoldingQuery(address, contracts, request.asset),
        staleTime: 0,
      })
      const problem = balanceProblem({
        holding: { status: 'success', data: holding },
        total: paymentTotal(request),
        symbol: request.unit.symbol,
        decimals: request.unit.decimals,
        several: request.kind === 'split',
      })
      if (problem) throw new Error(problem)

      const rules = await queryClient.fetchQuery({
        queryKey: treasuryKeys.rules(address, contracts.smartAccount),
        queryFn: () => loadContextRules(address, contracts),
        staleTime: 30_000,
      })
      const operation = displayOperation(request, contracts.smartAccount, nonce)
      // Last, so a payment refused above never asked for a sign-in. Only a
      // reference makes a session required: without one, the payment is
      // recorded if a session is open, by the indexer otherwise.
      const recording = await sessionForRecords({
        address,
        queryClient,
        required: reference !== null,
        walletName: wallet.walletName,
      })
      return {
        ok: true,
        staged: {
          // Built once here and kept as is: the confirm step ties the
          // acknowledgement of a block to this object.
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
          prepared,
          request,
          record: recording ? { reference } : null,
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
        setNonce(makeNonce())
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
      prepared,
      record,
    }: StagedPayment): Promise<WriteResult> => {
      if (!wallet.address) throw new Error('Connect a wallet first.')
      const { signer, state } = trackedSigner(wallet.address)
      const smartAccountId = contracts.smartAccount
      const options = record
        ? {
            onSigned: (signedEnvelopeXdr: string) =>
              quietRecord(
                postSignedOrder(smartAccountId, {
                  signedEnvelopeXdr,
                  reference: record.reference,
                })
              ),
          }
        : {}
      try {
        const receipt =
          prepared.kind === 'transfer'
            ? await approveAndSubmitTransfer(
                signer,
                prepared.draft,
                contracts,
                options
              )
            : await approveAndSubmitSplit(
                signer,
                prepared.draft,
                contracts,
                options
              )
        if (record && receipt.status === 'SUCCESS') {
          quietRecord(
            postLandedOrder(smartAccountId, {
              txHash: receipt.hash,
              reference: record.reference,
            })
          )
        }
        return { kind: 'receipt', receipt }
      } catch (error) {
        return { kind: 'error', error, signed: state.signed }
      }
    },
    onSuccess: (result, { request }) => {
      const decision = afterSubmit(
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
            ? describeReceipt(result.receipt, paymentLabels(request))
            : null
      )
      setStaged(null)
      if (decision.nonce === 'renew') setNonce(makeNonce())
      if (result.kind === 'receipt' || result.signed) {
        void queryClient.invalidateQueries({ queryKey: ['treasury'] })
        void queryClient.invalidateQueries({
          queryKey: recordKeys.all(contracts.smartAccount),
        })
      }
      if (decision.next === 'overview') {
        router.push(treasuryHref(contracts.smartAccount, 'overview'))
      }
    },
    onError: (error) => {
      showNoticeToast({
        ok: false,
        title: 'Payment not sent',
        detail: describeWriteError(error),
      })
      setStaged(null)
    },
  })

  return {
    /** `reference`: the creator's, as `referenceToSend` gives it. */
    stage: (request: PaymentRequest, reference: string | null) =>
      stageMutation.mutate({ nonce, reference, request }),
    staging: stageMutation.isPending,
    pending: staged?.write ?? null,
    // A no-op while the wallet is signing: the payment would still be sent
    // while the page looked cancelled.
    cancel: () => {
      if (!writeMutation.isPending) setStaged(null)
    },
    submit: () => staged && writeMutation.mutate(staged),
    submitting: writeMutation.isPending,
  }
}
