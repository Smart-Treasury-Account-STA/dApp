import {
  Account,
  Address,
  Keypair,
  Operation,
  Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { STELLAR_CONFIG } from '@/config'
import {
  approveAndSubmitCancelSchedule,
  approveAndSubmitSchedule,
  approveAndSubmitSplit,
  approveAndSubmitTransfer,
  signAndSubmitContractInvocation,
} from '@/lib/stellarClient'
import type { SignedEnvelopeCallback } from '@/lib/stellarClient'
import type { WalletSigning } from '@/types'

/**
 * `onSigned` hands the signed envelope and its hash to the caller -- the
 * payment records POST -- between signing and submission. It is an
 * observer: it must not change what is signed, gate the submission, or
 * break it by throwing.
 */

const USER = Keypair.random().publicKey()
const PASSPHRASE = STELLAR_CONFIG.networkPassphrase
const CONTRACTS = STELLAR_CONFIG.contracts
const INTENT_ID = 'ab'.repeat(32)

const server = vi.hoisted(() => ({
  getAccount: vi.fn(),
  getLatestLedger: vi.fn(),
  prepareTransaction: vi.fn(),
  sendTransaction: vi.fn(),
  getTransaction: vi.fn(),
}))

const sdk = vi.hoisted(() => ({
  serverFor: vi.fn(),
  inclusionFee: vi.fn(),
  readContextRulesCount: vi.fn(),
  readContextRule: vi.fn(),
  readScheduledIntent: vi.fn(),
  validatePolicy: vi.fn(),
  isNonceUsed: vi.fn(),
  discoverSmartAccountInvocation: vi.fn(),
  buildSmartAccountAuthEntries: vi.fn(),
}))

vi.mock('sta-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('sta-sdk')>()),
  ...sdk,
}))

function call(contract: string, fn: string, args: xdr.ScVal[] = []) {
  return new xdr.SorobanAuthorizedInvocation({
    function:
      xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contract).toScAddress(),
          functionName: fn,
          args,
        })
      ),
    subInvocations: [],
  })
}

function addressEntry(
  address: string,
  rootInvocation: xdr.SorobanAuthorizedInvocation
) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(address).toScAddress(),
        nonce: xdr.Int64.fromString('1'),
        signatureExpirationLedger: 100,
        signature: xdr.ScVal.scvVoid(),
      })
    ),
    rootInvocation,
  })
}

function prepared(fn: string) {
  return new TransactionBuilder(new Account(USER, '1'), {
    fee: '100',
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: CONTRACTS.smartAccount,
        function: fn,
        args: [],
        auth: [
          addressEntry(
            CONTRACTS.smartAccount,
            call(CONTRACTS.smartAccount, fn)
          ),
          addressEntry(USER, call(CONTRACTS.smartAccount, '__check_auth')),
        ],
      })
    )
    .setTimeout(120)
    .build()
}

/** The wallet "signs" by returning the envelope it was given. */
const wallet: WalletSigning = {
  address: USER,
  signAuthEntry: vi.fn(),
  signTransaction: vi.fn(async (transactionXdr: string) => ({
    xdr: transactionXdr,
  })),
}

const transferDraft = {
  asset: CONTRACTS.defaultAsset,
  destination: STELLAR_CONFIG.defaultDestination,
  amount: '10',
  nonce: '5',
  expectedPolicyVersion: 1,
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  sdk.serverFor.mockReturnValue(server)
  sdk.inclusionFee.mockResolvedValue('100')
  server.getAccount.mockImplementation(async () => new Account(USER, '1'))
  server.getLatestLedger.mockResolvedValue({ sequence: 1000 })
  sdk.readContextRulesCount.mockResolvedValue(1)
  sdk.readContextRule.mockResolvedValue({
    name: 'root',
    context_type: 'Default',
    signers: [['Delegated', USER]],
  })
  sdk.validatePolicy.mockResolvedValue(undefined)
  sdk.isNonceUsed.mockResolvedValue(false)
  sdk.discoverSmartAccountInvocation.mockImplementation(
    async (_net: unknown, _source: string, fn: string, args: xdr.ScVal[]) =>
      call(CONTRACTS.smartAccount, fn, args)
  )
  sdk.buildSmartAccountAuthEntries.mockResolvedValue([
    addressEntry(USER, call(CONTRACTS.smartAccount, '__check_auth')),
  ])
  server.sendTransaction.mockImplementation(async (tx: Transaction) => ({
    status: 'PENDING',
    hash: tx.hash().toString('hex'),
    latestLedger: 1001,
  }))
  server.getTransaction.mockResolvedValue({
    status: 'SUCCESS',
    latestLedger: 1002,
    events: { contractEventsXdr: [[]] },
  })
})

afterEach(() => {
  vi.useRealTimers()
})

/** Runs a write to completion through the 2 s polling waits. */
async function settle<T>(write: Promise<T>) {
  const outcome = write.then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  )
  await vi.runAllTimersAsync()
  return outcome
}

function addSigner(onSigned?: SignedEnvelopeCallback) {
  return signAndSubmitContractInvocation({
    args: [xdr.ScVal.scvU32(0)],
    functionName: 'add_signer',
    sourceAddress: USER,
    wallet,
    contracts: CONTRACTS,
    onSigned,
  })
}

describe('signAndSubmitContractInvocation onSigned', () => {
  beforeEach(() => {
    server.prepareTransaction.mockResolvedValue(prepared('add_signer'))
  })

  it('submits exactly as before when no callback is given', async () => {
    const outcome = await settle(addSigner())
    const expectedHash = prepared('add_signer').hash().toString('hex')
    expect(outcome).toEqual({
      value: {
        hash: expectedHash,
        status: 'SUCCESS',
        latestLedger: 1002,
        events: [],
      },
    })
    expect(server.sendTransaction).toHaveBeenCalledTimes(1)
  })

  it('hands over the signed envelope and its hash before submitting it', async () => {
    const onSigned = vi.fn()
    await settle(addSigner(onSigned))

    expect(onSigned).toHaveBeenCalledTimes(1)
    const [signedXdr, hash] = onSigned.mock.calls[0]
    const submitted: Transaction = server.sendTransaction.mock.calls[0][0]
    expect(signedXdr).toBe(submitted.toXDR())
    expect(hash).toBe(submitted.hash().toString('hex'))
    expect(onSigned.mock.invocationCallOrder[0]).toBeLessThan(
      server.sendTransaction.mock.invocationCallOrder[0]
    )
  })

  it('does not wait for an async callback before submitting', async () => {
    let release: () => void = () => {}
    const onSigned = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    const outcome = await settle(addSigner(onSigned))
    expect(outcome).toMatchObject({ value: { status: 'SUCCESS' } })
    release()
  })

  it('still submits when the callback throws', async () => {
    const outcome = await settle(
      addSigner(() => {
        throw new Error('records are down')
      })
    )
    expect(outcome).toMatchObject({ value: { status: 'SUCCESS' } })
    expect(server.sendTransaction).toHaveBeenCalledTimes(1)
  })

  it('still submits when the callback rejects, without an unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const outcome = await settle(
        addSigner(() => Promise.reject(new Error('records are down')))
      )
      expect(outcome).toMatchObject({ value: { status: 'SUCCESS' } })
      await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('is never called when the wallet refuses to sign', async () => {
    vi.mocked(wallet.signTransaction).mockRejectedValueOnce(
      new Error('User declined')
    )
    const onSigned = vi.fn()
    const outcome = await settle(addSigner(onSigned))
    expect(outcome).toMatchObject({ error: new Error('User declined') })
    expect(onSigned).not.toHaveBeenCalled()
    expect(server.sendTransaction).not.toHaveBeenCalled()
  })
})

describe('payment writes pass onSigned through', () => {
  const writes: [
    string,
    string,
    (onSigned: SignedEnvelopeCallback) => Promise<unknown>,
  ][] = [
    [
      'transfer',
      'execute_transfer_payment',
      (onSigned) =>
        approveAndSubmitTransfer(wallet, transferDraft, CONTRACTS, {
          onSigned,
        }),
    ],
    [
      'split',
      'execute_split_payment',
      (onSigned) =>
        approveAndSubmitSplit(
          wallet,
          {
            asset: CONTRACTS.defaultAsset,
            destinations: [
              { destination: STELLAR_CONFIG.defaultDestination, amount: '4' },
              { destination: USER, amount: '6' },
            ],
            nonce: '5',
            expectedPolicyVersion: 1,
          },
          CONTRACTS,
          { onSigned }
        ),
    ],
    [
      'schedule',
      'create_scheduled_payment',
      (onSigned) => {
        sdk.readScheduledIntent.mockRejectedValue(new Error('missing'))
        return approveAndSubmitSchedule(
          wallet,
          {
            ...transferDraft,
            intentId: INTENT_ID,
            startLedger: '2000',
            endLedger: '3000',
            maxExecutions: '1',
          },
          CONTRACTS,
          { onSigned }
        )
      },
    ],
    [
      'cancel',
      'cancel_scheduled_payment',
      (onSigned) => {
        sdk.readScheduledIntent.mockResolvedValue({})
        return approveAndSubmitCancelSchedule(wallet, INTENT_ID, CONTRACTS, {
          onSigned,
        })
      },
    ],
  ]

  it.each(writes)('a %s', async (_name, fn, write) => {
    server.prepareTransaction.mockResolvedValue(prepared(fn))
    const onSigned = vi.fn()
    const outcome = await settle(write(onSigned))
    expect(outcome).toMatchObject({ value: { status: 'SUCCESS' } })
    expect(onSigned).toHaveBeenCalledTimes(1)
    expect(onSigned.mock.calls[0][1]).toBe(prepared(fn).hash().toString('hex'))
  })
})
