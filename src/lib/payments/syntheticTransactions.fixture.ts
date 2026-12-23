import {
  Account,
  Address,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk'
import type { Transaction, rpc } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import {
  bytesN32ScVal,
  encodeScheduledIntent,
  encodeSplitArgs,
  encodeTransferArgs,
} from 'sta-sdk'

/**
 * Transactions built in memory, shaped as `getTransaction` returns them,
 * for the payment records' tests. The events follow the contracts'
 * layouts that `treasuryEvents.test.ts` pins against recorded testnet
 * transactions.
 */

export const PASSPHRASE = 'Test SDF Network ; September 2015'

export const SA = 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ'
export const PE = 'CDXIKWGEQP4CWIDJBJLWYOF5Z6YSW2SKVWFQ23OAA2ZHQ5BEMFQ2RH6R'
export const IR = 'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS'
export const RM = 'CAD7MC644EC3HU3QHWUFM66N3BJD4V6AA32ANNGOZGLBSSRCOKKOWACC'
/** Testnet USDC and XLM, the supported tokens. */
export const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
export const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
export const OWNER = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
export const SIGNER = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'
export const STRANGER = Keypair.fromRawEd25519Seed(
  Buffer.alloc(32, 9)
).publicKey()
export const DEST = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey()
export const INTENT = 'ab'.repeat(32)

const SOURCE = Keypair.random().publicKey()

/** The registry row of the treasury these transactions act on. */
export function treasuryRow() {
  return {
    smartAccountId: SA,
    policyEngineId: PE,
    intentRegistryId: IR,
    recoveryManagerId: RM,
    transferAdapterId: SA,
    splitAdapterId: SA,
    ownerAddress: OWNER,
    executorAddress: SIGNER,
    deployTxHash: 'd'.repeat(64),
  }
}

const sym = (value: string) => xdr.ScVal.scvSymbol(value)
const addr = (value: string) => new Address(value).toScVal()
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' })
const u64 = (value: bigint) => nativeToScVal(value, { type: 'u64' })

function map(fields: Record<string, xdr.ScVal>) {
  return xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((key) => new xdr.ScMapEntry({ key: sym(key), val: fields[key] }))
  )
}

function contractEvent(
  contractId: string,
  topics: xdr.ScVal[],
  data: xdr.ScVal = map({})
) {
  return new xdr.ContractEvent({
    ext: new xdr.ExtensionPoint(0),
    contractId: Address.fromString(contractId).toScAddress().contractId(),
    type: xdr.ContractEventType.contract(),
    body: new xdr.ContractEventBody(
      0,
      new xdr.ContractEventV0({ topics, data })
    ),
  })
}

export const events = {
  payOk: (nonce: bigint, amount = 25_000_000n, destination = DEST) =>
    contractEvent(
      SA,
      [sym('pay_ok'), addr(USDC), addr(destination)],
      map({
        amount: i128(amount),
        nonce: u64(nonce),
      })
    ),
  splitOk: (nonce: bigint, recipientCount = 2, asset = USDC) =>
    contractEvent(
      SA,
      [sym('splt_ok'), addr(asset)],
      map({
        nonce: u64(nonce),
        recipient_count: xdr.ScVal.scvU32(recipientCount),
      })
    ),
  intentCreated: (intentId = INTENT) =>
    contractEvent(IR, [
      sym('intent'),
      bytesN32ScVal(Buffer.from(intentId, 'hex')),
    ]),
  intentCancelled: (intentId = INTENT) =>
    contractEvent(IR, [
      sym('cancel'),
      bytesN32ScVal(Buffer.from(intentId, 'hex')),
    ]),
  transfer: (token: string, from: string, to: string, amount: bigint) =>
    contractEvent(
      token,
      [
        sym('transfer'),
        addr(from),
        addr(to),
        xdr.ScVal.scvString('USDC:GISSUER'),
      ],
      i128(amount)
    ),
  guardianAdded: (guardian: string, activatesAt = 7_000) =>
    contractEvent(
      RM,
      [sym('guard'), addr(guardian)],
      map({
        activates_at: xdr.ScVal.scvU32(activatesAt),
      })
    ),
}

/** An auth entry crediting `address` for the call, signature left out:
 * the records check only whose authorization an envelope carries. */
export function authEntry(
  address: string,
  contract: string,
  fn: string,
  args: xdr.ScVal[]
) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(address).toScAddress(),
        nonce: xdr.Int64.fromString('1'),
        signatureExpirationLedger: LEDGER + 100,
        signature: xdr.ScVal.scvVoid(),
      })
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function:
        xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: new Address(contract).toScAddress(),
            functionName: fn,
            args,
          })
        ),
      subInvocations: [],
    }),
  })
}

export type EnvelopeOptions = {
  contract?: string
  timeout?: number
  /** The transaction's source account; a random one by default. */
  source?: string
  /** The addresses the call carries authorization from; the treasury by
   * default, as the app's payment envelopes do. */
  authorizers?: string[]
}

export function callEnvelope(
  fn: string,
  args: xdr.ScVal[],
  {
    contract = SA,
    timeout = 120,
    authorizers = [SA],
    source = SOURCE,
  }: EnvelopeOptions = {}
): Transaction {
  return new TransactionBuilder(new Account(source, '1'), {
    fee: '100',
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract,
        function: fn,
        args,
        auth: authorizers.map((address) =>
          authEntry(address, contract, fn, args)
        ),
      })
    )
    .setTimeout(timeout)
    .build()
}

export function transferEnvelope(nonce: bigint, options: EnvelopeOptions = {}) {
  return callEnvelope(
    'execute_transfer_payment',
    encodeTransferArgs({
      asset: USDC,
      destination: DEST,
      amount: 25_000_000n,
      nonce,
      expectedPolicyVersion: 1,
    }),
    options
  )
}

/** A split of 10 and 15 USDC units to DEST and OWNER. */
export function splitEnvelope(nonce: bigint, options: EnvelopeOptions = {}) {
  return callEnvelope(
    'execute_split_payment',
    encodeSplitArgs({
      asset: USDC,
      recipients: [DEST, OWNER],
      amounts: [10n, 15n],
      nonce,
      expectedPolicyVersion: 1,
    }),
    options
  )
}

export type IntentFields = {
  intentId?: string
  startLedger: number
  endLedger: number
  intervalLedgers: number
  maxExecutions: number
}

export function scheduleEnvelope(
  fields: IntentFields,
  options: EnvelopeOptions = {}
) {
  return callEnvelope(
    'create_scheduled_payment',
    [
      encodeScheduledIntent({
        intent_id: Buffer.from(fields.intentId ?? INTENT, 'hex'),
        asset: USDC,
        destination: DEST,
        amount: 3_500_000_000n,
        start_ledger: fields.startLedger,
        end_ledger: fields.endLedger,
        interval_ledgers: fields.intervalLedgers,
        max_executions: fields.maxExecutions,
        execution_count: 0,
        policy_version: 0,
        adapter: SA,
        cancelled: false,
      }),
    ],
    options
  )
}

export type TransactionReply = rpc.Api.GetTransactionResponse

export const LEDGER = 6_400_000
/** 2026-12-21T12:00:00Z. */
export const CLOSED_AT = 1_797_854_400

function landed(envelope: Transaction) {
  return {
    ledger: LEDGER,
    createdAt: CLOSED_AT,
    applicationOrder: 1,
    feeBump: false,
    envelopeXdr: envelope.toEnvelope(),
    latestLedger: LEDGER + 10,
    latestLedgerCloseTime: CLOSED_AT + 50,
    oldestLedger: LEDGER - 100_000,
    oldestLedgerCloseTime: CLOSED_AT - 500_000,
    txHash: envelope.hash().toString('hex'),
  }
}

/** A reply whose fields the records never read are left out. */
function asReply(reply: Record<string, unknown>): TransactionReply {
  return reply as unknown as TransactionReply
}

export function succeeded(
  envelope: Transaction,
  contractEvents: xdr.ContractEvent[]
): TransactionReply {
  return asReply({
    ...landed(envelope),
    status: 'SUCCESS',
    events: { contractEventsXdr: [contractEvents], transactionEventsXdr: [] },
  })
}

export function refused(envelope: Transaction): TransactionReply {
  return asReply({ ...landed(envelope), status: 'FAILED' })
}

/** NOT_FOUND from an RPC that keeps transactions from `oldestLedger` on:
 * by default one that should still keep a transaction of `LEDGER`. */
export function unknownToRpc({
  oldestLedger = LEDGER - 100_000,
} = {}): TransactionReply {
  return asReply({
    status: 'NOT_FOUND',
    latestLedger: LEDGER + 10,
    latestLedgerCloseTime: CLOSED_AT + 50,
    oldestLedger,
    oldestLedgerCloseTime: CLOSED_AT - 500_000,
  })
}

export function hashOf(envelope: Transaction) {
  return envelope.hash().toString('hex')
}

/** An event as `getEvents` returns it. */
export function rpcEvent(
  event: xdr.ContractEvent,
  {
    txHash,
    ledger = LEDGER,
    operationIndex = 0,
    eventIndex = 0,
  }: {
    txHash: string
    ledger?: number
    operationIndex?: number
    eventIndex?: number
  }
): rpc.Api.EventResponse {
  const body = event.body().v0()
  const contractId = event.contractId()
  const contract = contractId
    ? Address.fromScAddress(
        xdr.ScAddress.scAddressTypeContract(contractId)
      ).toString()
    : null
  return {
    id: `${String(ledger).padStart(19, '0')}-${String(eventIndex).padStart(10, '0')}`,
    type: 'contract',
    ledger,
    ledgerClosedAt: new Date(CLOSED_AT * 1000).toISOString(),
    transactionIndex: 1,
    operationIndex,
    inSuccessfulContractCall: true,
    txHash,
    contractId: contract ? new Contract(contract) : undefined,
    topic: body.topics(),
    value: body.data(),
  }
}
