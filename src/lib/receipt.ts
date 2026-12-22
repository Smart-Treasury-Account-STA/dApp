import { findEvent, parseContractEvents } from 'sta-sdk'

import type { AssetUnit } from '@/lib/amount'
import { formatExactTokenAmount } from '@/lib/display'
import { truncateAddress } from '@/lib/format'
import type { SimulationResult, TransactionReceipt } from '@/types'

export type ReceiptLabels = {
  /** Shown once the network has confirmed the transaction. */
  confirmedTitle: string
  /** Shown while the outcome is still unknown. */
  submittedTitle: string
  /** The unit of the asset the caller sent, to state amounts in it. Used
   * only for events of that same asset. */
  amountUnit?: { assetId: string; unit: AssetUnit }
}

/** An event's amount as the operator reads it: in the asset's unit when the
 * caller supplied it for this asset ("0.50 USDC", never cut). Without that
 * unit the amount is left out and only the token is named: base units mean
 * nothing to the operator, who typed "0.5", not "5000000". */
function statedAmount(
  amount: bigint,
  asset: string,
  amountUnit: ReceiptLabels['amountUnit']
) {
  return amountUnit?.assetId === asset
    ? `${formatExactTokenAmount(amount, amountUnit.unit.decimals)} ${amountUnit.unit.symbol}`
    : `token ${truncateAddress(asset)}`
}

/**
 * A short, human-readable line built from whichever of this dApp's known
 * contract events actually landed in the receipt -- checked in the order a
 * signer-authored write is most likely to have produced them. Returns null
 * when there's nothing decodable (no events, or none of the topics this
 * dApp knows how to summarize), so callers can fall back to the plain
 * status line without an awkward empty append.
 */
function summarizeEvents(
  receipt: TransactionReceipt,
  amountUnit?: ReceiptLabels['amountUnit']
): string | null {
  if (!receipt.events || receipt.events.length === 0) return null
  const parsed = parseContractEvents(receipt.events)

  const paid = findEvent(parsed, 'pay_ok')
  if (paid) {
    return `Paid ${statedAmount(paid.amount, paid.asset, amountUnit)} to ${truncateAddress(paid.destination)}.`
  }
  const split = findEvent(parsed, 'splt_ok')
  if (split) {
    // `recipient_count` is `SplitExecuted`'s own field name; the sentence it
    // feeds uses this dApp's word for the same thing.
    return `Split ${truncateAddress(split.asset)} across ${split.recipient_count} destination${split.recipient_count === 1 ? '' : 's'}.`
  }
  const scheduled = findEvent(parsed, 'auto_ok')
  if (scheduled) {
    return `Executed child ${scheduled.child_sequence} of the scheduled payment: ${statedAmount(scheduled.amount, scheduled.asset, amountUnit)} to ${truncateAddress(scheduled.destination)}.`
  }
  const created = findEvent(parsed, 'intent')
  if (created) {
    return `Scheduled intent ${created.intent_id.toString('hex').slice(0, 8)}… created.`
  }
  const cancelled = findEvent(parsed, 'cancel')
  if (cancelled) {
    return `Scheduled intent ${cancelled.intent_id.toString('hex').slice(0, 8)}… cancelled.`
  }

  return null
}

/**
 * Whether the network confirmed the transaction. What must follow only a
 * write that happened (forgetting a removed member's name, signing the next
 * step) waits for this: a rejected or still-unknown transaction changed
 * nothing that is known.
 */
export function isConfirmed(receipt: TransactionReceipt): boolean {
  return receipt.status === 'SUCCESS'
}

/**
 * Turns a submission receipt into what the operator should be told.
 *
 * Polling waits a bounded time and then reports whatever it last saw, so a
 * receipt can come back neither confirmed nor rejected. Treating that as a
 * failure is wrong and was actively misleading: a schedule shown in red as
 * failed had in fact been confirmed on-chain two minutes later. It is not a
 * success either — nothing has been confirmed yet — so it is reported as its
 * own pending outcome, with the hash to follow it.
 */
export function describeReceipt(
  receipt: TransactionReceipt,
  labels: ReceiptLabels
): SimulationResult {
  if (receipt.status === 'SUCCESS') {
    const eventSummary = summarizeEvents(receipt, labels.amountUnit)
    return {
      ok: true,
      title: labels.confirmedTitle,
      detail: eventSummary
        ? `${eventSummary} (SUCCESS)`
        : 'Transaction status: SUCCESS',
      txHash: receipt.hash,
    }
  }

  if (receipt.status === 'FAILED') {
    return {
      ok: false,
      title: 'Transaction rejected on-chain',
      detail: 'Transaction status: FAILED',
      txHash: receipt.hash,
    }
  }

  return {
    ok: true,
    pending: true,
    title: labels.submittedTitle,
    detail: `Transaction status: ${receipt.status}. It was accepted for submission and may still confirm — open the transaction to see the final result.`,
    txHash: receipt.hash,
  }
}
