import {
  Account,
  Keypair,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import {
  encodeScheduledIntent,
  encodeSplitArgs,
  encodeTransferArgs,
} from 'sta-sdk'
import { describe, expect, it } from 'vitest'

import {
  decodePaymentOrder,
  decodeSignedEnvelope,
  decodeTransactionEnvelope,
  isVerificationError,
} from '@/lib/payments/envelope'
import { callEnvelope } from '@/lib/payments/syntheticTransactions.fixture'
import { TESTNET_TRANSACTIONS } from '@/lib/payments/testnetTransactions.fixture'

const PASSPHRASE = 'Test SDF Network ; September 2015'
const SA = 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ'
const OTHER = 'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS'
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const DEST = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const DEST_2 = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'
const INTENT = 'ab'.repeat(32)
const SOURCE = Keypair.random().publicKey()

function envelope({
  contract = SA,
  fn,
  args,
  timeout = 120,
  operations = 1,
}: {
  contract?: string
  fn: string
  args: xdr.ScVal[]
  timeout?: number
  operations?: number
}) {
  const builder = new TransactionBuilder(new Account(SOURCE, '1'), {
    fee: '100',
    networkPassphrase: PASSPHRASE,
  })
  for (let index = 0; index < operations; index += 1) {
    builder.addOperation(
      Operation.invokeContractFunction({ contract, function: fn, args })
    )
  }
  return builder.setTimeout(timeout).build()
}

const transferArgs = encodeTransferArgs({
  asset: USDC,
  destination: DEST,
  amount: 25_000_000n,
  nonce: 42n,
  expectedPolicyVersion: 1,
})

function scheduleArgs(maxExecutions: number) {
  return [
    encodeScheduledIntent({
      intent_id: Buffer.from(INTENT, 'hex'),
      asset: USDC,
      destination: DEST,
      amount: 3_500_000_000n,
      start_ledger: 1_000,
      end_ledger: 900_000,
      interval_ledgers: maxExecutions > 1 ? 109_309 : 0,
      max_executions: maxExecutions,
      execution_count: 0,
      policy_version: 0,
      adapter: SA,
      cancelled: false,
    }),
  ]
}

describe('decodeSignedEnvelope', () => {
  it('returns the hash the network will know, the expiry and the call', () => {
    const tx = envelope({ fn: 'execute_transfer_payment', args: transferArgs })
    const decoded = decodeSignedEnvelope(tx.toXDR(), PASSPHRASE)
    expect(decoded.hash).toBe(tx.hash().toString('hex'))
    expect(decoded.validUntil?.getTime()).toBe(
      Number(tx.timeBounds?.maxTime) * 1000
    )
    expect(decoded.invocation).toMatchObject({
      contractId: SA,
      functionName: 'execute_transfer_payment',
    })
    expect(decoded.invocation.args).toHaveLength(5)
  })

  it('lists the addresses the call carries authorization from', () => {
    const tx = callEnvelope('execute_transfer_payment', transferArgs, {
      authorizers: [SA, DEST],
    })
    expect(decodeSignedEnvelope(tx.toXDR(), PASSPHRASE).authorizers).toEqual([
      SA,
      DEST,
    ])
  })

  it('lists none for a call without auth entries', () => {
    const tx = envelope({ fn: 'execute_transfer_payment', args: transferArgs })
    expect(decodeSignedEnvelope(tx.toXDR(), PASSPHRASE).authorizers).toEqual([])
  })

  it('reads an envelope with no expiry as none', () => {
    const tx = envelope({ fn: 'f', args: [], timeout: 0 })
    expect(decodeSignedEnvelope(tx.toXDR(), PASSPHRASE).validUntil).toBeNull()
  })

  it('refuses what is not an envelope', () => {
    expect(() => decodeSignedEnvelope('not xdr', PASSPHRASE)).toThrow(
      'The signed envelope could not be decoded.'
    )
  })

  it('refuses more than one operation', () => {
    const tx = envelope({ fn: 'f', args: [], operations: 2 })
    expect(() => decodeSignedEnvelope(tx.toXDR(), PASSPHRASE)).toThrow(
      'The transaction must make exactly one contract call.'
    )
  })

  it('refuses an operation that is not a contract call', () => {
    const tx = new TransactionBuilder(new Account(SOURCE, '1'), {
      fee: '100',
      networkPassphrase: PASSPHRASE,
    })
      .addOperation(Operation.bumpSequence({ bumpTo: '5' }))
      .setTimeout(120)
      .build()
    expect(() => decodeSignedEnvelope(tx.toXDR(), PASSPHRASE)).toThrow(
      'The transaction must make exactly one contract call.'
    )
  })

  it('returns its source and the addresses it carries authorization from', () => {
    const tx = callEnvelope('execute_transfer_payment', transferArgs, {
      source: DEST,
      authorizers: [SA, DEST_2],
    })
    expect(decodeSignedEnvelope(tx.toXDR(), PASSPHRASE)).toMatchObject({
      source: DEST,
      authorizers: [SA, DEST_2],
    })
  })

  it('refuses a fee-bump envelope', () => {
    const inner = envelope({ fn: 'f', args: [] })
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      Keypair.random(),
      '200',
      inner,
      PASSPHRASE
    )
    expect(() => decodeSignedEnvelope(feeBump.toXDR(), PASSPHRASE)).toThrow(
      'A fee-bump envelope is not accepted.'
    )
  })

  it('marks its refusals as verification errors', () => {
    try {
      decodeSignedEnvelope('not xdr', PASSPHRASE)
    } catch (error) {
      expect(isVerificationError(error)).toBe(true)
    }
    expect(isVerificationError(new Error('other'))).toBe(false)
  })
})

describe('decodeTransactionEnvelope', () => {
  it('reads the call of a recorded testnet transaction', () => {
    const recorded = TESTNET_TRANSACTIONS.proposeThresholdChange
    const decoded = decodeTransactionEnvelope(
      xdr.TransactionEnvelope.fromXDR(recorded.envelopeXdr, 'base64'),
      PASSPHRASE
    )
    expect(decoded.invocation).toMatchObject({
      contractId: 'CAD7MC644EC3HU3QHWUFM66N3BJD4V6AA32ANNGOZGLBSSRCOKKOWACC',
      functionName: 'propose_threshold_change',
    })
  })

  it('returns its source and the addresses it carries authorization from', () => {
    const tx = callEnvelope('execute_transfer_payment', transferArgs, {
      source: DEST,
      authorizers: [SA, DEST_2],
    })
    expect(
      decodeTransactionEnvelope(tx.toEnvelope(), PASSPHRASE)
    ).toMatchObject({ source: DEST, authorizers: [SA, DEST_2] })
  })

  it("names a fee-bump's inner source, never the account that paid its fee", () => {
    const inner = callEnvelope('execute_transfer_payment', transferArgs, {
      source: DEST,
    })
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      DEST_2,
      '200',
      inner,
      PASSPHRASE
    )
    expect(
      decodeTransactionEnvelope(feeBump.toEnvelope(), PASSPHRASE)
    ).toMatchObject({ source: DEST, authorizers: [SA] })
  })

  it('reads the inner call of a fee-bump transaction', () => {
    const inner = envelope({ fn: 'execute_transfer_payment', args: [] })
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      Keypair.random(),
      '200',
      inner,
      PASSPHRASE
    )
    expect(
      decodeTransactionEnvelope(feeBump.toEnvelope(), PASSPHRASE).invocation
        .functionName
    ).toBe('execute_transfer_payment')
  })
})

describe('decodePaymentOrder', () => {
  const invocationOf = (tx: ReturnType<typeof envelope>) =>
    decodeSignedEnvelope(tx.toXDR(), PASSPHRASE).invocation

  it('decodes a transfer', () => {
    const order = decodePaymentOrder(
      invocationOf(
        envelope({ fn: 'execute_transfer_payment', args: transferArgs })
      ),
      SA
    )
    expect(order).toEqual({
      kind: 'transfer',
      asset: USDC,
      recipients: [{ address: DEST, amount: '25000000' }],
      amount: 25_000_000n,
      nonce: 42n,
      intentId: null,
      startLedger: null,
      endLedger: null,
      intervalLedgers: null,
      maxExecutions: null,
    })
  })

  it('decodes a split, its amount the total', () => {
    const args = encodeSplitArgs({
      asset: USDC,
      recipients: [DEST, DEST_2],
      amounts: [4n, 6n],
      nonce: 7n,
      expectedPolicyVersion: 1,
    })
    const order = decodePaymentOrder(
      invocationOf(envelope({ fn: 'execute_split_payment', args })),
      SA
    )
    expect(order).toMatchObject({
      kind: 'split',
      recipients: [
        { address: DEST, amount: '4' },
        { address: DEST_2, amount: '6' },
      ],
      amount: 10n,
      nonce: 7n,
    })
  })

  it('refuses a split whose lists differ in length', () => {
    const args = encodeSplitArgs({
      asset: USDC,
      recipients: [DEST, DEST_2],
      amounts: [4n],
      nonce: 7n,
      expectedPolicyVersion: 1,
    })
    expect(() =>
      decodePaymentOrder(
        invocationOf(envelope({ fn: 'execute_split_payment', args })),
        SA
      )
    ).toThrow('The transaction is not a payment this app recognizes.')
  })

  it.each([
    [1, 'deferred'],
    [4, 'recurring'],
  ])('decodes a schedule of %i as %s', (maxExecutions, kind) => {
    const order = decodePaymentOrder(
      invocationOf(
        envelope({
          fn: 'create_scheduled_payment',
          args: scheduleArgs(maxExecutions),
        })
      ),
      SA
    )
    expect(order).toEqual({
      kind,
      asset: USDC,
      recipients: [{ address: DEST, amount: '3500000000' }],
      amount: 3_500_000_000n,
      nonce: null,
      intentId: INTENT,
      startLedger: 1_000,
      endLedger: 900_000,
      intervalLedgers: maxExecutions > 1 ? 109_309 : 0,
      maxExecutions,
    })
  })

  it('refuses a call to another contract', () => {
    expect(() =>
      decodePaymentOrder(
        invocationOf(
          envelope({
            contract: OTHER,
            fn: 'execute_transfer_payment',
            args: transferArgs,
          })
        ),
        SA
      )
    ).toThrow('The transaction does not call this treasury.')
  })

  it('refuses a treasury call that is not a payment', () => {
    expect(() =>
      decodePaymentOrder(
        invocationOf(envelope({ fn: 'add_signer', args: transferArgs })),
        SA
      )
    ).toThrow('The transaction is not a payment this app recognizes.')
  })

  it('refuses arguments of the wrong shape', () => {
    expect(() =>
      decodePaymentOrder(
        invocationOf(
          envelope({
            fn: 'execute_transfer_payment',
            args: [...transferArgs.slice(0, 2), xdr.ScVal.scvU32(5)],
          })
        ),
        SA
      )
    ).toThrow('The transaction is not a payment this app recognizes.')
  })
})
