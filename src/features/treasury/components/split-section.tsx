'use client'

import { useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'

import { useMutation } from '@tanstack/react-query'
import {
  ClipboardCheck,
  Loader2,
  Plus,
  Split,
  Trash2,
  Wallet,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { STELLAR_CONFIG } from '@/config'
import { AmountInput } from '@/features/treasury/components/amount-input'
import {
  FormField,
  SectionHeader,
} from '@/features/treasury/components/primitives'
import { useAssetHolding, useAssetUnit } from '@/features/treasury/queries'
import { assetUnitProblem, describeAmount } from '@/lib/amount'
import { describeAssetReadiness, totalRequested } from '@/lib/assetHolding'
import type { ContractSet } from '@/lib/env'
import { errorMessage } from '@/lib/errorMessage'
import { makeNonce } from '@/lib/format'
import { describeReceipt } from '@/lib/receipt'
import { simulationSourceAddress } from '@/lib/simulationSource'
import {
  approveAndSubmitSplit,
  simulateSplit,
  simulateSplitPolicy,
} from '@/lib/stellarClient'
import { signAuthEntry, signTransaction } from '@/lib/wallet'
import type { SimulationResult, SplitDraft, WalletState } from '@/types'

function emptyDestination() {
  return { destination: '', amount: '' }
}

/** The first row's starting amount, in the asset's unit. */
const DEFAULT_FIRST_AMOUNT = '0.1'

export function SplitSection({
  contracts = STELLAR_CONFIG.contracts,
  draft,
  onDraftChange,
  onNotice,
  wallet,
}: {
  contracts?: ContractSet
  draft: SplitDraft
  onDraftChange: Dispatch<SetStateAction<SplitDraft>>
  onNotice: (notice: SimulationResult | null) => void
  wallet: WalletState
}) {
  // The treasury's holding of the asset this split actually sends. Unknown
  // (loading, disconnected, or an asset field still being typed) never
  // blocks.
  const assetHolding =
    useAssetHolding(wallet.address, contracts, draft.asset).data ?? null
  const unit = useAssetUnit(draft.asset)
  const total = totalRequested(draft.destinations.map((entry) => entry.amount))
  // Checked against the split's own total, not just "can it send anything":
  // a treasury with a balance can still be short for this particular batch.
  const readiness = assetHolding
    ? describeAssetReadiness(assetHolding, total, {
        name: unit.label,
        decimals:
          unit.state.status === 'ready' ? unit.state.unit.decimals : undefined,
      })
    : null
  const blocked = readiness && !readiness.ready ? readiness : null
  // Nothing is signed on a guessed scale: without the asset's decimals, or
  // with any amount its field could not read, that row holds no amount.
  const amountProblem =
    assetUnitProblem(unit.state) ??
    (draft.destinations.some((entry) => entry.amount === '')
      ? 'Enter a valid amount for every destination first.'
      : null)
  const totalText =
    unit.state.status === 'ready'
      ? describeAmount(total, unit.state.unit)
      : `${total} units`

  // Row identity for the amount fields, which keep their own text: keyed by
  // position, removing a row would hand its text to the next one. The draft
  // carries no ids, so they live here, edited in step with the rows.
  const [rowIds, setRowIds] = useState(() =>
    draft.destinations.map((_, index) => index)
  )

  const submitSplitMutation = useMutation({
    mutationFn: async () => {
      if (!wallet.address) {
        throw new Error(
          'Connect an authorized Stellar wallet before submission.'
        )
      }
      return approveAndSubmitSplit(
        { address: wallet.address, signAuthEntry, signTransaction },
        draft,
        contracts
      )
    },
    onMutate: () => {
      onNotice({
        ok: true,
        pending: true,
        title: 'Split approval requested',
        detail: `Sending ${totalText} in total to ${draft.destinations.length} destinations. Approve the SmartAccount authorization entry and the prepared split transaction.`,
      })
    },
    onSuccess: (receipt) => {
      onNotice(
        describeReceipt(receipt, {
          confirmedTitle: 'Split payment confirmed',
          submittedTitle: 'Split payment submitted',
        })
      )
      if (receipt.status === 'SUCCESS') {
        onDraftChange((current) => ({ ...current, nonce: makeNonce() }))
      }
    },
    onError: (error) => {
      onNotice({
        ok: false,
        title: 'Split submission failed',
        detail: errorMessage(error),
      })
    },
  })

  async function onPolicyCheck() {
    if (!wallet.address) return
    onNotice(await simulateSplitPolicy(wallet.address, draft, contracts))
  }

  async function onSplitSimulation() {
    const source = simulationSourceAddress(wallet.address)
    onNotice(await simulateSplit(source, draft, contracts))
  }

  function updateDestination(
    index: number,
    field: 'destination' | 'amount',
    value: string
  ) {
    onDraftChange((current) => ({
      ...current,
      destinations: current.destinations.map((entry, i) =>
        i === index ? { ...entry, [field]: value } : entry
      ),
    }))
  }

  function addDestination() {
    setRowIds((ids) => [...ids, Math.max(-1, ...ids) + 1])
    onDraftChange((current) => ({
      ...current,
      destinations: [...current.destinations, emptyDestination()],
    }))
  }

  function removeDestination(index: number) {
    setRowIds((ids) => ids.filter((_, i) => i !== index))
    onDraftChange((current) => ({
      ...current,
      destinations: current.destinations.filter((_, i) => i !== index),
    }))
  }

  return (
    <div
      id="split"
      className="bg-card grid gap-4 rounded-lg border p-5 shadow-sm"
    >
      <SectionHeader
        eyebrow="One-to-many SAC payment"
        icon={<Split className="text-primary" size={22} />}
        title="Split payment"
      />

      <FormField
        label="Asset contract"
        onChange={(asset) =>
          onDraftChange((current) => ({ ...current, asset }))
        }
        value={draft.asset}
      />

      <div className="grid gap-3">
        {draft.destinations.map((entry, index) => (
          <div
            className="grid grid-cols-[1fr_1fr_auto] items-start gap-2 max-sm:grid-cols-1"
            key={rowIds[index] ?? `row-${index}`}
          >
            <FormField
              label={`Destination ${index + 1}`}
              onChange={(value) =>
                updateDestination(index, 'destination', value)
              }
              value={entry.destination}
            />
            <AmountInput
              assetId={draft.asset}
              defaultText={rowIds[index] === 0 ? DEFAULT_FIRST_AMOUNT : ''}
              label="Amount"
              onChange={(value) => updateDestination(index, 'amount', value)}
              value={entry.amount}
            />
            {/* Level with the inputs, below their labels: the amount field's
                hint line makes the row taller than the inputs. */}
            <Button
              className="mt-7 max-sm:mt-0"
              disabled={draft.destinations.length <= 2}
              onClick={() => removeDestination(index)}
              size="icon"
              title="Remove destination"
              type="button"
              variant="secondary"
            >
              <Trash2 size={16} />
            </Button>
          </div>
        ))}
        <Button
          className="justify-self-start"
          onClick={addDestination}
          type="button"
          variant="secondary"
        >
          <Plus size={16} />
          Add destination
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
        <FormField
          label="Nonce"
          onChange={(nonce) =>
            onDraftChange((current) => ({ ...current, nonce }))
          }
          value={draft.nonce}
        />
        <FormField
          label="Policy version"
          onChange={(value) =>
            onDraftChange((current) => ({
              ...current,
              expectedPolicyVersion: Number(value) || 1,
            }))
          }
          value={String(draft.expectedPolicyVersion)}
        />
      </div>

      {/* The token's own gate, checked before any policy this project owns.
          Shown here as well as in the Treasury panel because this is where the
          operator is about to act, and because only here is the requested
          total known. */}
      {blocked ? (
        <p className="border-warning/40 bg-warning/10 text-warning rounded-md border p-3 text-xs leading-relaxed">
          {blocked.message} Policy check and simulation still work — they read
          the policy engine, which is a separate gate.
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button onClick={onPolicyCheck} variant="secondary">
          <ClipboardCheck size={18} />
          Policy check
        </Button>
        <Button onClick={onSplitSimulation}>
          <Split size={18} />
          Simulate
        </Button>
        <Button
          disabled={
            !wallet.connected ||
            submitSplitMutation.isPending ||
            blocked !== null ||
            amountProblem !== null
          }
          onClick={() => submitSplitMutation.mutate()}
          title={amountProblem ?? blocked?.message}
        >
          {submitSplitMutation.isPending ? (
            <Loader2 className="animate-spin" size={18} />
          ) : (
            <Wallet size={18} />
          )}
          Approve & submit
        </Button>
      </div>
    </div>
  )
}
