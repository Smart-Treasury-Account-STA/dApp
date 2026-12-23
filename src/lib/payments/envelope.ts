import {
  Address,
  FeeBumpTransaction,
  Transaction,
  TransactionBuilder,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import type { Operation } from '@stellar/stellar-sdk'

import type { PaymentKind, PaymentRecipient } from '@/lib/payments/types'

/**
 * Decodes what a transaction asks the chain to do, from its envelope: the
 * one contract call it makes and, for the treasury's payment entrypoints,
 * the order it carries. Nothing here trusts the client beyond the bytes it
 * sent: the hash commits to the envelope, and the chain later says whether
 * that envelope ran.
 */

/** One contract call: the only operation an STA transaction carries. */
export type ContractInvocation = {
  contractId: string
  functionName: string
  args: xdr.ScVal[]
}

/** The order a payment entrypoint's arguments describe. */
export type DecodedOrder = {
  kind: PaymentKind
  asset: string
  recipients: PaymentRecipient[]
  /** Per execution, or a split's total, in base units. */
  amount: bigint
  nonce: bigint | null
  intentId: string | null
  startLedger: number | null
  endLedger: number | null
  intervalLedgers: number | null
  maxExecutions: number | null
}

const VERIFICATION_ERROR = 'VerificationError'

export type VerificationError = Error & { status: number }

/** A refusal caused by what the client sent or asked about, answered with
 * `status` (400 by default), as opposed to a failure of this server or the
 * RPC. */
export function verificationError(
  message: string,
  status = 400
): VerificationError {
  const error = new Error(message)
  error.name = VERIFICATION_ERROR
  return Object.assign(error, { status })
}

export function isVerificationError(
  error: unknown
): error is VerificationError {
  return (
    error instanceof Error &&
    error.name === VERIFICATION_ERROR &&
    typeof (error as Partial<VerificationError>).status === 'number'
  )
}

const NOT_ONE_CALL = 'The transaction must make exactly one contract call.'
const NOT_A_PAYMENT = 'The transaction is not a payment this app recognizes.'

function invocationOf(tx: Transaction): ContractInvocation {
  if (tx.operations.length !== 1) throw verificationError(NOT_ONE_CALL)
  const operation = tx.operations[0]
  if (operation.type !== 'invokeHostFunction') {
    throw verificationError(NOT_ONE_CALL)
  }
  const func = (operation as Operation.InvokeHostFunction).func
  if (func.switch() !== xdr.HostFunctionType.hostFunctionTypeInvokeContract()) {
    throw verificationError(NOT_ONE_CALL)
  }
  const call = func.invokeContract()
  return {
    contractId: Address.fromScAddress(call.contractAddress()).toString(),
    functionName: call.functionName().toString(),
    args: call.args(),
  }
}

/**
 * The addresses whose authorization the call carries: the credentials of
 * its Soroban auth entries. Presence only -- whether a signature is valid
 * is the account's own `__check_auth`, run by the chain.
 */
function authorizersOf(tx: Transaction): string[] {
  const operation = tx.operations[0] as Operation.InvokeHostFunction
  return (operation.auth ?? []).flatMap((entry) => {
    const credentials = entry.credentials()
    return credentials.switch() ===
      xdr.SorobanCredentialsType.sorobanCredentialsAddress()
      ? [Address.fromScAddress(credentials.address().address()).toString()]
      : []
  })
}

function validUntilOf(tx: Transaction) {
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0)
  return maxTime > 0 ? new Date(maxTime * 1000) : null
}

/**
 * The envelope a wallet just signed, before submission: its hash (what
 * `getTransaction` will answer to), its `maxTime`, its one call and the
 * addresses that call carries authorization from.
 */
export function decodeSignedEnvelope(envelopeXdr: string, passphrase: string) {
  let parsed: Transaction | FeeBumpTransaction
  try {
    parsed = TransactionBuilder.fromXDR(envelopeXdr, passphrase)
  } catch {
    throw verificationError('The signed envelope could not be decoded.')
  }
  if (parsed instanceof FeeBumpTransaction) {
    throw verificationError('A fee-bump envelope is not accepted.')
  }
  const invocation = invocationOf(parsed)
  return {
    hash: parsed.hash().toString('hex'),
    validUntil: validUntilOf(parsed),
    invocation,
    source: parsed.source,
    authorizers: authorizersOf(parsed),
  }
}

/**
 * The call of a transaction the RPC returned, fee-bumped or not, with who
 * authored it: its source and the addresses it carries authorization from.
 * A fee-bump's are its inner transaction's; whoever paid the fee authored
 * nothing.
 */
export function decodeTransactionEnvelope(
  envelope: xdr.TransactionEnvelope,
  passphrase: string
) {
  const parsed = TransactionBuilder.fromXDR(envelope, passphrase)
  const tx =
    parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed
  const invocation = invocationOf(tx)
  return {
    validUntil: validUntilOf(tx),
    invocation,
    source: tx.source,
    authorizers: authorizersOf(tx),
  }
}

function address(value: xdr.ScVal | undefined) {
  if (value?.switch() !== xdr.ScValType.scvAddress()) {
    throw verificationError(NOT_A_PAYMENT)
  }
  return Address.fromScVal(value).toString()
}

function i128(value: xdr.ScVal | undefined): bigint {
  if (value?.switch() !== xdr.ScValType.scvI128()) {
    throw verificationError(NOT_A_PAYMENT)
  }
  return scValToNative(value) as bigint
}

function u64(value: xdr.ScVal | undefined): bigint {
  if (value?.switch() !== xdr.ScValType.scvU64()) {
    throw verificationError(NOT_A_PAYMENT)
  }
  return BigInt(scValToNative(value) as bigint)
}

function u32(value: xdr.ScVal | undefined): number {
  if (value?.switch() !== xdr.ScValType.scvU32()) {
    throw verificationError(NOT_A_PAYMENT)
  }
  return value.u32()
}

function vec(value: xdr.ScVal | undefined): xdr.ScVal[] {
  if (value?.switch() !== xdr.ScValType.scvVec()) {
    throw verificationError(NOT_A_PAYMENT)
  }
  return value.vec() ?? []
}

/** A 32-byte id as lowercase hex, or null when the value is not one. */
export function bytes32Hex(value: xdr.ScVal | undefined): string | null {
  if (value?.switch() !== xdr.ScValType.scvBytes()) return null
  const bytes = value.bytes()
  return bytes.length === 32 ? bytes.toString('hex') : null
}

/** A `#[contracttype]` struct's fields by name. */
export function structFields(value: xdr.ScVal | undefined) {
  const fields = new Map<string, xdr.ScVal>()
  if (value?.switch() !== xdr.ScValType.scvMap()) return fields
  for (const entry of value.map() ?? []) {
    if (entry.key().switch() === xdr.ScValType.scvSymbol()) {
      fields.set(entry.key().sym().toString(), entry.val())
    }
  }
  return fields
}

function singleOrder(asset: string, destination: string, amount: bigint) {
  return {
    asset,
    recipients: [{ address: destination, amount: amount.toString() }],
    amount,
  }
}

/**
 * The order a call to the treasury's payment entrypoints carries:
 * `execute_transfer_payment`, `execute_split_payment` or
 * `create_scheduled_payment`, in the contract's argument order.
 */
export function decodePaymentOrder(
  invocation: ContractInvocation,
  smartAccountId: string
): DecodedOrder {
  if (invocation.contractId !== smartAccountId) {
    throw verificationError('The transaction does not call this treasury.')
  }
  const { args } = invocation
  const none = {
    nonce: null,
    intentId: null,
    startLedger: null,
    endLedger: null,
    intervalLedgers: null,
    maxExecutions: null,
  }

  switch (invocation.functionName) {
    case 'execute_transfer_payment': {
      if (args.length !== 5) throw verificationError(NOT_A_PAYMENT)
      u32(args[4])
      return {
        kind: 'transfer',
        ...singleOrder(address(args[0]), address(args[1]), i128(args[2])),
        ...none,
        nonce: u64(args[3]),
      }
    }
    case 'execute_split_payment': {
      if (args.length !== 5) throw verificationError(NOT_A_PAYMENT)
      const destinations = vec(args[1]).map(address)
      const amounts = vec(args[2]).map(i128)
      if (destinations.length === 0 || destinations.length !== amounts.length) {
        throw verificationError(NOT_A_PAYMENT)
      }
      u32(args[4])
      return {
        kind: 'split',
        asset: address(args[0]),
        recipients: destinations.map((destination, index) => ({
          address: destination,
          amount: amounts[index].toString(),
        })),
        amount: amounts.reduce((total, amount) => total + amount, 0n),
        ...none,
        nonce: u64(args[3]),
      }
    }
    case 'create_scheduled_payment': {
      if (args.length !== 1) throw verificationError(NOT_A_PAYMENT)
      const fields = structFields(args[0])
      const intentId = bytes32Hex(fields.get('intent_id'))
      if (intentId === null) throw verificationError(NOT_A_PAYMENT)
      const maxExecutions = u32(fields.get('max_executions'))
      return {
        kind: maxExecutions === 1 ? 'deferred' : 'recurring',
        ...singleOrder(
          address(fields.get('asset')),
          address(fields.get('destination')),
          i128(fields.get('amount'))
        ),
        nonce: null,
        intentId,
        startLedger: u32(fields.get('start_ledger')),
        endLedger: u32(fields.get('end_ledger')),
        intervalLedgers: u32(fields.get('interval_ledgers')),
        maxExecutions,
      }
    }
    default:
      throw verificationError(NOT_A_PAYMENT)
  }
}

/**
 * The rule a policy engine's `set_asset_rule(asset, rule)` call sets for
 * `asset`, when that call is the transaction's own (top-level) call to
 * `policyEngineId`; null otherwise. The `asset` event carries only the
 * asset, so the new limit is read from the arguments the transaction
 * committed to -- never from a later read of the rule, which would stamp
 * the latest value on every earlier change.
 */
export function assetRuleOf(
  invocation: ContractInvocation,
  policyEngineId: string,
  asset: string
): { enabled: boolean; maxSingleTransfer: bigint } | null {
  if (
    invocation.contractId !== policyEngineId ||
    invocation.functionName !== 'set_asset_rule'
  ) {
    return null
  }
  const [assetArg, ruleArg] = invocation.args
  if (
    assetArg?.switch() !== xdr.ScValType.scvAddress() ||
    Address.fromScVal(assetArg).toString() !== asset ||
    ruleArg?.switch() !== xdr.ScValType.scvMap()
  ) {
    return null
  }
  const fields = new Map(
    (ruleArg.map() ?? []).flatMap((entry) =>
      entry.key().switch() === xdr.ScValType.scvSymbol()
        ? [[entry.key().sym().toString(), entry.val()] as const]
        : []
    )
  )
  const enabled = fields.get('enabled')
  const max = fields.get('max_single_transfer')
  if (
    enabled?.switch() !== xdr.ScValType.scvBool() ||
    max?.switch() !== xdr.ScValType.scvI128()
  ) {
    return null
  }
  return {
    enabled: enabled.b(),
    maxSingleTransfer: scValToNative(max) as bigint,
  }
}
