import { Address, scValToNative, xdr } from '@stellar/stellar-sdk'
import type { rpc } from '@stellar/stellar-sdk'

import { bytes32Hex, structFields } from '@/lib/payments/envelope'

/**
 * What a treasury's contract events mean for its records, shared by the
 * dApp's write routes (events of one confirmed transaction) and the
 * indexer (events read back with `getEvents`).
 *
 * Every event is dispatched on the contract that emitted it AND its topic,
 * never on the topic alone: the intent registry's `cancel` and the
 * recovery manager's `cancel` are different facts, another project's
 * contract may emit `open` or `transfer`, and any contract can emit a
 * `transfer` naming the treasury. Only the treasury's own four contracts
 * and the supported tokens' SACs are read.
 */

export type TreasuryContracts = {
  smartAccount: string
  policyEngine: string
  intentRegistry: string
  recoveryManager: string
}

export type ChainEvent = {
  contractId: string
  topics: xdr.ScVal[]
  value: xdr.ScVal
  /** `{txHash}:{operation index}:{event index}`: the same for an event
   * whether it was read from `getTransaction` (its position in the
   * operation's contract events) or from `getEvents` (the index after the
   * `-` in its id, checked against testnet on 2026-12-21). Change rows
   * are keyed on it, so two changes of one kind in one call stay two. */
  eventId: string
}

export function chainEventId(
  txHash: string,
  operationIndex: number,
  eventIndex: number
) {
  return `${txHash}:${operationIndex}:${eventIndex}`
}

/** What a change to a treasury's members or security records as. */
export const CHANGE_ACTIONS = [
  'signer_added',
  'signer_removed',
  'context_rule_added',
  'context_rule_updated',
  'context_rule_removed',
  'policy_added',
  'policy_removed',
  'paused',
  'unpaused',
  'frozen',
  'recovery_applied',
  'adapter_change_proposed',
  'adapter_change_cancelled',
  'adapter_changed',
  'asset_rule_set',
  'recipient_allowed',
  'recipient_disallowed',
  'operation_allowed',
  'operation_disallowed',
  'policy_version_bumped',
  'threshold_change_proposed',
  'threshold_change_cancelled',
  'threshold_changed',
  'guardian_added',
  'guardian_removal_proposed',
  'guardian_removal_cancelled',
  'guardian_removed',
  'guardian_freeze_requested',
  'recovery_opened',
  'recovery_approved',
  'recovery_cancelled',
  'recovery_finalized',
] as const

export type ChangeAction = (typeof CHANGE_ACTIONS)[number]

export type TreasuryFact =
  | {
      type: 'transfer_paid'
      asset: string
      destination: string
      amount: bigint
      nonce: bigint
    }
  | {
      type: 'split_paid'
      asset: string
      recipientCount: number
      nonce: bigint
      eventId: string
    }
  | {
      type: 'child_paid'
      intentId: string
      childSequence: number
      asset: string
      destination: string
      amount: bigint
    }
  | { type: 'intent_created'; intentId: string }
  | { type: 'intent_cancelled'; intentId: string }
  | { type: 'deposit'; asset: string; from: string; amount: bigint }
  | {
      type: 'change'
      action: ChangeAction
      counterparty: string | null
      effectiveLedger: number | null
      detail: string | null
      eventId: string
    }

/** The contract events of a transaction `getTransaction` returned, one
 * list per operation. */
export function eventsOfTransaction(
  txHash: string,
  contractEventsXdr: readonly (readonly xdr.ContractEvent[])[]
): ChainEvent[] {
  return contractEventsXdr.flatMap((operationEvents, operationIndex) =>
    operationEvents.flatMap((event, eventIndex) => {
      const contractHash = event.contractId()
      if (
        contractHash === null ||
        event.type() !== xdr.ContractEventType.contract()
      ) {
        return []
      }
      const body = event.body().v0()
      return [
        {
          contractId: Address.fromScAddress(
            xdr.ScAddress.scAddressTypeContract(contractHash)
          ).toString(),
          topics: body.topics(),
          value: body.data(),
          eventId: chainEventId(txHash, operationIndex, eventIndex),
        },
      ]
    })
  )
}

/** One event `getEvents` returned, or null when it did not take effect. */
export function eventOfRpc(event: rpc.Api.EventResponse): ChainEvent | null {
  if (!event.inSuccessfulContractCall || !event.contractId) return null
  const eventIndex = Number(event.id.split('-')[1])
  if (!Number.isInteger(eventIndex)) return null
  return {
    contractId: event.contractId.contractId(),
    topics: event.topic,
    value: event.value,
    eventId: chainEventId(event.txHash, event.operationIndex, eventIndex),
  }
}

function symbol(value: xdr.ScVal | undefined) {
  return value?.switch() === xdr.ScValType.scvSymbol()
    ? value.sym().toString()
    : null
}

function addressOf(value: xdr.ScVal | undefined) {
  return value?.switch() === xdr.ScValType.scvAddress()
    ? Address.fromScVal(value).toString()
    : null
}

function bigintOf(value: xdr.ScVal | undefined) {
  if (
    value?.switch() !== xdr.ScValType.scvI128() &&
    value?.switch() !== xdr.ScValType.scvU64() &&
    value?.switch() !== xdr.ScValType.scvI64()
  ) {
    return null
  }
  return BigInt(scValToNative(value) as bigint | number)
}

function u32Of(value: xdr.ScVal | undefined) {
  return value?.switch() === xdr.ScValType.scvU32() ? value.u32() : null
}

function boolOf(value: xdr.ScVal | undefined) {
  return value?.switch() === xdr.ScValType.scvBool() ? value.b() : null
}

function change(
  event: ChainEvent,
  action: ChangeAction,
  {
    counterparty = null,
    effectiveLedger = null,
    detail = null,
  }: {
    counterparty?: string | null
    effectiveLedger?: number | null
    detail?: string | null
  } = {}
): TreasuryFact {
  return {
    type: 'change',
    action,
    counterparty,
    effectiveLedger,
    detail,
    eventId: event.eventId,
  }
}

/** A SAC `transfer` (CAP-67: topics `transfer, from, to, asset`; data an
 * i128, or a map with `amount` when the receiver is muxed). */
function transferOf(event: ChainEvent) {
  if (symbol(event.topics[0]) !== 'transfer' || event.topics.length < 3) {
    return null
  }
  const from = addressOf(event.topics[1])
  const to = addressOf(event.topics[2])
  const amount =
    bigintOf(event.value) ?? bigintOf(structFields(event.value).get('amount'))
  if (from === null || to === null || amount === null) return null
  return { from, to, amount }
}

function smartAccountFact(
  topic: string,
  event: ChainEvent
): TreasuryFact | null {
  const data = structFields(event.value)
  const topicU32 = u32Of(event.topics[1])
  switch (topic) {
    case 'pay_ok': {
      const asset = addressOf(event.topics[1])
      const destination = addressOf(event.topics[2])
      const amount = bigintOf(data.get('amount'))
      const nonce = bigintOf(data.get('nonce'))
      return asset && destination && amount !== null && nonce !== null
        ? { type: 'transfer_paid', asset, destination, amount, nonce }
        : null
    }
    case 'splt_ok': {
      const asset = addressOf(event.topics[1])
      const recipientCount = u32Of(data.get('recipient_count'))
      const nonce = bigintOf(data.get('nonce'))
      return asset && recipientCount !== null && nonce !== null
        ? {
            type: 'split_paid',
            asset,
            recipientCount,
            nonce,
            eventId: event.eventId,
          }
        : null
    }
    case 'auto_ok': {
      const intentId = bytes32Hex(event.topics[1])
      const childSequence = u32Of(data.get('child_sequence'))
      const asset = addressOf(data.get('asset'))
      const destination = addressOf(data.get('destination'))
      const amount = bigintOf(data.get('amount'))
      return intentId &&
        childSequence !== null &&
        asset &&
        destination &&
        amount !== null
        ? {
            type: 'child_paid',
            intentId,
            childSequence,
            asset,
            destination,
            amount,
          }
        : null
    }
    case 'signer_registered':
    case 'signer_deregistered':
      // Read with `signer_added` / `signer_removed` (see below).
      return null
    case 'signer_added':
    case 'signer_removed': {
      const signerId = u32Of(data.get('signer_id'))
      return change(event, topic, {
        detail: `rule ${topicU32 ?? '?'}, signer ${signerId ?? '?'}`,
      })
    }
    case 'context_rule_added': {
      const name = data.get('name')
      return change(event, 'context_rule_added', {
        detail:
          name?.switch() === xdr.ScValType.scvString()
            ? name.str().toString()
            : `rule ${topicU32 ?? '?'}`,
      })
    }
    case 'context_rule_meta_updated':
      return change(event, 'context_rule_updated', {
        detail: `rule ${topicU32}`,
      })
    case 'context_rule_removed':
      return change(event, 'context_rule_removed', {
        detail: `rule ${topicU32}`,
      })
    case 'policy_added':
    case 'policy_removed':
      return change(event, topic, { detail: `rule ${topicU32}` })
    case 'paused':
    case 'unpaused':
      return change(event, topic)
    case 'frozen':
      return change(event, 'frozen', {
        detail:
          boolOf(data.get('triggered_by_guardian')) === true
            ? 'by a guardian'
            : 'by the owner',
      })
    case 'recover':
      return change(event, 'recovery_applied', {
        counterparty: addressOf(data.get('replacement_owner')),
      })
    case 'adapterp':
      return change(event, 'adapter_change_proposed', {
        counterparty: addressOf(data.get('adapter')),
        effectiveLedger: u32Of(data.get('effective_ledger')),
        detail: symbol(event.topics[1]),
      })
    case 'adaptrc':
      return change(event, 'adapter_change_cancelled', {
        detail: symbol(event.topics[1]),
      })
    case 'adapter':
      return change(event, 'adapter_changed', {
        counterparty: addressOf(data.get('adapter')),
        detail: symbol(event.topics[1]),
      })
    default:
      return null
  }
}

function policyEngineFact(topic: string, event: ChainEvent) {
  const data = structFields(event.value)
  switch (topic) {
    case 'asset':
      return change(event, 'asset_rule_set', {
        counterparty: addressOf(event.topics[1]),
      })
    case 'rcpt':
      return change(
        event,
        boolOf(data.get('allowed')) === false
          ? 'recipient_disallowed'
          : 'recipient_allowed',
        { counterparty: addressOf(event.topics[1]) }
      )
    case 'op':
      return change(
        event,
        boolOf(data.get('allowed')) === false
          ? 'operation_disallowed'
          : 'operation_allowed',
        { detail: symbol(event.topics[1]) }
      )
    case 'policy':
      return change(event, 'policy_version_bumped', {
        detail: String(u32Of(data.get('next_version')) ?? ''),
      })
    default:
      return null
  }
}

function recoveryManagerFact(topic: string, event: ChainEvent) {
  const data = structFields(event.value)
  const guardian = addressOf(event.topics[1])
  const requestId = bytes32Hex(event.topics[1])
  switch (topic) {
    case 'threshp':
      return change(event, 'threshold_change_proposed', {
        effectiveLedger: u32Of(data.get('effective_ledger')),
        detail: String(u32Of(data.get('new_threshold')) ?? ''),
      })
    case 'threshc':
      return change(event, 'threshold_change_cancelled')
    case 'thresh':
      return change(event, 'threshold_changed', {
        detail: String(u32Of(data.get('new_threshold')) ?? ''),
      })
    case 'guard':
      return change(event, 'guardian_added', {
        counterparty: guardian,
        effectiveLedger: u32Of(data.get('activates_at')),
      })
    case 'unguardp':
      return change(event, 'guardian_removal_proposed', {
        counterparty: guardian,
        effectiveLedger: u32Of(data.get('effective_ledger')),
      })
    case 'unguardc':
      return change(event, 'guardian_removal_cancelled', {
        counterparty: guardian,
      })
    case 'unguard':
      return change(event, 'guardian_removed', { counterparty: guardian })
    case 'gfreeze':
      return change(event, 'guardian_freeze_requested', {
        counterparty: guardian,
      })
    case 'open':
      return change(event, 'recovery_opened', { detail: requestId })
    case 'appr':
      return change(event, 'recovery_approved', {
        counterparty: addressOf(event.topics[2]),
        detail: requestId,
      })
    case 'cancel':
      return change(event, 'recovery_cancelled', { detail: requestId })
    case 'final':
      return change(event, 'recovery_finalized', {
        counterparty: addressOf(data.get('replacement_owner')),
        detail: requestId,
      })
    default:
      return null
  }
}

function intentRegistryFact(topic: string, event: ChainEvent) {
  const intentId = bytes32Hex(event.topics[1])
  if (intentId === null) return null
  if (topic === 'intent') return { type: 'intent_created' as const, intentId }
  if (topic === 'cancel') return { type: 'intent_cancelled' as const, intentId }
  return null
}

/**
 * The SAC transfers of `token` out of `from` among one transaction's
 * events, in their order: what a split paid, whoever made the call.
 */
export function transfersOut(
  events: readonly ChainEvent[],
  token: string,
  from: string
) {
  return events.flatMap((event) => {
    if (event.contractId !== token) return []
    const transfer = transferOf(event)
    return transfer && transfer.from === from
      ? [{ address: transfer.to, amount: transfer.amount }]
      : []
  })
}

/** The fact one event states about the treasury, or null. */
export function factOfEvent(
  event: ChainEvent,
  treasury: TreasuryContracts,
  tokens: readonly string[]
): TreasuryFact | null {
  const topic = symbol(event.topics[0])
  if (topic === null) return null

  if (tokens.includes(event.contractId)) {
    const transfer = transferOf(event)
    return transfer &&
      transfer.to === treasury.smartAccount &&
      transfer.from !== treasury.smartAccount
      ? {
          type: 'deposit',
          asset: event.contractId,
          from: transfer.from,
          amount: transfer.amount,
        }
      : null
  }
  switch (event.contractId) {
    case treasury.smartAccount:
      return smartAccountFact(topic, event)
    case treasury.policyEngine:
      return policyEngineFact(topic, event)
    case treasury.recoveryManager:
      return recoveryManagerFact(topic, event)
    case treasury.intentRegistry:
      return intentRegistryFact(topic, event)
    default:
      return null
  }
}

/** The signer address a `signer_registered` event carries, by signer id. */
function registeredSigners(events: ChainEvent[], smartAccount: string) {
  const signers = new Map<number, string>()
  for (const event of events) {
    if (
      event.contractId !== smartAccount ||
      symbol(event.topics[0]) !== 'signer_registered'
    ) {
      continue
    }
    const signerId = u32Of(event.topics[1])
    const signer = structFields(event.value).get('signer')
    // `Signer::Delegated(address)`: a vector of the variant and its payload.
    const parts =
      signer?.switch() === xdr.ScValType.scvVec() ? (signer.vec() ?? []) : []
    const address =
      symbol(parts[0]) === 'Delegated' ? addressOf(parts[1]) : null
    if (signerId !== null && address !== null) signers.set(signerId, address)
  }
  return signers
}

/**
 * The facts of ONE transaction's events, the way its records are keyed:
 * deposits summed per asset (one row per transaction and asset), and one
 * change per event -- never collapsed, since Activity is the audit trail
 * and one call may add two guardians -- each added or removed signer
 * named by the `signer_registered` the same call emitted for its id.
 */
export function factsOfTransaction(
  events: ChainEvent[],
  treasury: TreasuryContracts,
  tokens: readonly string[]
): TreasuryFact[] {
  const signers = registeredSigners(events, treasury.smartAccount)
  const facts: TreasuryFact[] = []
  const deposits = new Map<string, Extract<TreasuryFact, { type: 'deposit' }>>()

  for (const event of events) {
    const fact = factOfEvent(event, treasury, tokens)
    if (fact === null) continue
    if (fact.type === 'deposit') {
      const seen = deposits.get(fact.asset)
      if (seen) {
        seen.amount += fact.amount
      } else {
        const copy = { ...fact }
        deposits.set(fact.asset, copy)
        facts.push(copy)
      }
      continue
    }
    if (fact.type === 'change') {
      if (fact.action === 'signer_added' || fact.action === 'signer_removed') {
        const signerId = u32Of(structFields(event.value).get('signer_id'))
        const address = signerId === null ? undefined : signers.get(signerId)
        if (address) {
          facts.push({ ...fact, counterparty: address })
          continue
        }
      }
    }
    facts.push(fact)
  }
  return facts
}
