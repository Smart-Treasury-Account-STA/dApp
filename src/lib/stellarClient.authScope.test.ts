import {
  Account,
  Address,
  Keypair,
  Operation,
  TransactionBuilder,
  hash,
  xdr,
} from '@stellar/stellar-sdk'
import type { SigningCallback } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { STELLAR_CONFIG } from '@/config'
import {
  approveAndSubmitCancelSchedule,
  approveAndSubmitSchedule,
  approveAndSubmitSplit,
  approveAndSubmitTransfer,
  scopedSigningCallback,
  signAndSubmitContractInvocation,
  submitAsSourceAccount,
} from '@/lib/stellarClient'
import type { WalletSigning } from '@/types'

/**
 * The wiring of `authScope` into both submission paths. For a
 * custom-account write the tree the treasury authorizes is checked before
 * the wallet is asked to sign anything -- Entry B's signature commits to it
 * through `__check_auth`'s digest without showing it -- and the prepared
 * transaction is checked again before the envelope is signed.
 */

const USER = Keypair.random().publicKey()
const PASSPHRASE = STELLAR_CONFIG.networkPassphrase
const CONTRACTS = STELLAR_CONFIG.contracts
const XLM_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const STOP = 'wallet was asked to sign'

const server = vi.hoisted(() => ({
  getAccount: vi.fn(),
  getLatestLedger: vi.fn(),
  prepareTransaction: vi.fn(),
  sendTransaction: vi.fn(),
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

function call(
  contract: string,
  fn: string,
  subInvocations: xdr.SorobanAuthorizedInvocation[] = [],
  args: xdr.ScVal[] = []
) {
  return new xdr.SorobanAuthorizedInvocation({
    function:
      xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contract).toScAddress(),
          functionName: fn,
          args,
        })
      ),
    subInvocations,
  })
}

/** What recording-mode discovery reports for a `smart_account` call: the
 * call itself, exactly as made, with `subInvocations` under it. */
function discoveredAs(subInvocations: xdr.SorobanAuthorizedInvocation[]) {
  sdk.discoverSmartAccountInvocation.mockImplementation(
    async (_net: unknown, _source: string, fn: string, args: xdr.ScVal[]) =>
      call(CONTRACTS.smartAccount, fn, subInvocations, args)
  )
}

function sourceAccountEntry(rootInvocation: xdr.SorobanAuthorizedInvocation) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation,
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

/** Entry B: the user's own classic entry, rooted at the smart account. */
function userEntry(rootInvocation: xdr.SorobanAuthorizedInvocation) {
  return addressEntry(USER, rootInvocation)
}

/** Calls a signing callback the way `authorizeEntry` does: the preimage
 * and the payload it hashes to. */
function signWith(sign: SigningCallback, preimage: xdr.HashIdPreimage) {
  return sign(preimage, hash(preimage.toXDR()))
}

/** The preimage the SDK hands the signing callback for an entry. */
function preimageFor(invocation: xdr.SorobanAuthorizedInvocation) {
  return xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(Buffer.from(PASSPHRASE)),
      nonce: xdr.Int64.fromString('42'),
      signatureExpirationLedger: 1100,
      invocation,
    })
  )
}

function preparedTx(
  contract: string,
  fn: string,
  auth: xdr.SorobanAuthorizationEntry[]
) {
  return new TransactionBuilder(new Account(USER, '1'), {
    fee: '100',
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract,
        function: fn,
        args: [],
        auth,
      })
    )
    .setTimeout(0)
    .build()
}

/** A prepared transaction whose auth stays inside the treasury. */
function cleanPrepared(fn: string) {
  return preparedTx(CONTRACTS.smartAccount, fn, [
    addressEntry(CONTRACTS.smartAccount, call(CONTRACTS.smartAccount, fn)),
    userEntry(call(CONTRACTS.smartAccount, '__check_auth')),
  ])
}

const wallet: WalletSigning = {
  address: USER,
  signAuthEntry: vi.fn(),
  signTransaction: vi.fn(async () => {
    throw new Error(STOP)
  }),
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
  sdk.serverFor.mockReturnValue(server)
  sdk.inclusionFee.mockResolvedValue('100')
  server.getAccount.mockImplementation(async () => new Account(USER, '1'))
  server.getLatestLedger.mockResolvedValue({ sequence: 1000 })
  sdk.readContextRulesCount.mockResolvedValue(1)
  sdk.readContextRule.mockResolvedValue({
    name: 'root',
    context_type: 'Default',
    // `scValToNative` of OZ's `Signer::Delegated(USER)`.
    signers: [['Delegated', USER]],
  })
  sdk.readScheduledIntent.mockResolvedValue({})
  sdk.validatePolicy.mockResolvedValue(undefined)
  sdk.isNonceUsed.mockResolvedValue(false)
  discoveredAs([])
  sdk.buildSmartAccountAuthEntries.mockResolvedValue([
    userEntry(call(CONTRACTS.smartAccount, '__check_auth')),
    userEntry(call(CONTRACTS.smartAccount, '__check_auth')),
  ])
})

describe('submitAsSourceAccount', () => {
  const write = () =>
    submitAsSourceAccount({
      args: [],
      contractId: CONTRACTS.policyEngine,
      functionName: 'set_recipient_allowed',
      wallet,
    })

  it('refuses before the wallet signs when the prepared auth nests another call', async () => {
    server.prepareTransaction.mockResolvedValue(
      preparedTx(CONTRACTS.policyEngine, 'set_recipient_allowed', [
        sourceAccountEntry(
          call(CONTRACTS.policyEngine, 'set_recipient_allowed', [
            call(XLM_SAC, 'transfer'),
          ])
        ),
      ])
    )

    await expect(write()).rejects.toThrow(/Refusing to sign/)
    expect(wallet.signTransaction).not.toHaveBeenCalled()
  })

  it('hands a root-only prepared write to the wallet', async () => {
    server.prepareTransaction.mockResolvedValue(
      preparedTx(CONTRACTS.policyEngine, 'set_recipient_allowed', [
        sourceAccountEntry(
          call(CONTRACTS.policyEngine, 'set_recipient_allowed')
        ),
      ])
    )

    await expect(write()).rejects.toThrow(STOP)
    expect(wallet.signTransaction).toHaveBeenCalledTimes(1)
  })
})

describe('scopedSigningCallback', () => {
  const SCOPE = new Set([CONTRACTS.smartAccount, CONTRACTS.transferAdapter])

  it('refuses an out-of-scope preimage without asking the wallet', async () => {
    const sign = scopedSigningCallback(wallet, SCOPE)

    await expect(
      signWith(
        sign,
        preimageFor(
          call(CONTRACTS.smartAccount, '__check_auth', [
            call(XLM_SAC, 'transfer'),
          ])
        )
      )
    ).rejects.toThrow(new RegExp(`Refusing to sign.*${XLM_SAC}`))
    expect(wallet.signAuthEntry).not.toHaveBeenCalled()
  })

  it('refuses a preimage that is not a Soroban authorization', async () => {
    const sign = scopedSigningCallback(wallet, SCOPE)
    const opId = xdr.HashIdPreimage.envelopeTypeOpId(
      new xdr.HashIdPreimageOperationId({
        sourceAccount: Keypair.fromPublicKey(USER).xdrAccountId(),
        seqNum: xdr.Int64.fromString('1'),
        opNum: 0,
      })
    )

    await expect(signWith(sign, opId)).rejects.toThrow(/Refusing to sign/)
    expect(wallet.signAuthEntry).not.toHaveBeenCalled()
  })

  it('has the wallet sign an in-scope preimage', async () => {
    const keypair = Keypair.random()
    const keyWallet: WalletSigning = {
      address: keypair.publicKey(),
      signAuthEntry: vi.fn(async (preimageXdr: string) => {
        const preimage = xdr.HashIdPreimage.fromXDR(preimageXdr, 'base64')
        return {
          signature: keypair.sign(hash(preimage.toXDR())).toString('base64'),
          signerAddress: keypair.publicKey(),
        }
      }),
      signTransaction: vi.fn(),
    }
    const preimage = preimageFor(call(CONTRACTS.smartAccount, '__check_auth'))

    const result = await signWith(
      scopedSigningCallback(keyWallet, SCOPE),
      preimage
    )

    expect(keyWallet.signAuthEntry).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ publicKey: keypair.publicKey() })
    const { signature } = result as { signature: Buffer }
    expect(keypair.verify(hash(preimage.toXDR()), signature)).toBe(true)
  })
})

describe('signAndSubmitContractInvocation', () => {
  const addSigner = () =>
    signAndSubmitContractInvocation({
      args: [xdr.ScVal.scvU32(0)],
      functionName: 'add_signer',
      sourceAddress: USER,
      wallet,
      contracts: CONTRACTS,
    })

  it('refuses a discovered tree that leaves the treasury before anything is signed', async () => {
    discoveredAs([call(XLM_SAC, 'transfer')])

    await expect(addSigner()).rejects.toThrow(
      new RegExp(`Refusing to sign.*${XLM_SAC}`)
    )
    expect(sdk.buildSmartAccountAuthEntries).not.toHaveBeenCalled()
    expect(wallet.signAuthEntry).not.toHaveBeenCalled()
    expect(server.prepareTransaction).not.toHaveBeenCalled()
    expect(wallet.signTransaction).not.toHaveBeenCalled()
  })

  it('refuses a discovered root that is not the requested call', async () => {
    sdk.discoverSmartAccountInvocation.mockResolvedValue(
      call(CONTRACTS.smartAccount, 'remove_signer', [], [xdr.ScVal.scvU32(0)])
    )

    await expect(addSigner()).rejects.toThrow(/Refusing to sign.*remove_signer/)
    expect(sdk.buildSmartAccountAuthEntries).not.toHaveBeenCalled()
  })

  it('refuses a discovered root with other arguments', async () => {
    sdk.discoverSmartAccountInvocation.mockResolvedValue(
      call(CONTRACTS.smartAccount, 'add_signer', [], [xdr.ScVal.scvU32(9)])
    )

    await expect(addSigner()).rejects.toThrow(/Refusing to sign/)
    expect(sdk.buildSmartAccountAuthEntries).not.toHaveBeenCalled()
  })

  it('discovers once and signs exactly the tree it checked, through the scoped callback', async () => {
    server.prepareTransaction.mockResolvedValue(cleanPrepared('add_signer'))

    await expect(addSigner()).rejects.toThrow(STOP)

    expect(sdk.discoverSmartAccountInvocation).toHaveBeenCalledTimes(1)
    const discovered =
      await sdk.discoverSmartAccountInvocation.mock.results[0].value
    expect(sdk.buildSmartAccountAuthEntries).toHaveBeenCalledTimes(1)
    const opts = sdk.buildSmartAccountAuthEntries.mock.calls[0][0]
    expect(opts.rootInvocation).toBe(discovered)

    // The callback handed to the builder is the scoped one.
    await expect(
      signWith(
        opts.sign,
        preimageFor(
          call(CONTRACTS.smartAccount, '__check_auth', [
            call(XLM_SAC, 'transfer'),
          ])
        )
      )
    ).rejects.toThrow(/Refusing to sign/)
    expect(wallet.signAuthEntry).not.toHaveBeenCalled()
  })

  it('refuses a prepared transaction whose Entry A leaves the treasury', async () => {
    server.prepareTransaction.mockResolvedValue(
      preparedTx(CONTRACTS.smartAccount, 'add_signer', [
        addressEntry(
          CONTRACTS.smartAccount,
          call(CONTRACTS.smartAccount, 'add_signer', [
            call(XLM_SAC, 'transfer'),
          ])
        ),
        userEntry(call(CONTRACTS.smartAccount, '__check_auth')),
      ])
    )

    await expect(addSigner()).rejects.toThrow(
      new RegExp(`Refusing to sign.*${CONTRACTS.smartAccount}.*${XLM_SAC}`)
    )
    expect(wallet.signTransaction).not.toHaveBeenCalled()
  })

  it('refuses user auth in the prepared transaction reaching outside the treasury', async () => {
    server.prepareTransaction.mockResolvedValue(
      preparedTx(CONTRACTS.smartAccount, 'add_signer', [
        sourceAccountEntry(
          call(CONTRACTS.smartAccount, 'add_signer', [
            call(XLM_SAC, 'transfer'),
          ])
        ),
      ])
    )

    await expect(addSigner()).rejects.toThrow(/Refusing to sign/)
    expect(wallet.signTransaction).not.toHaveBeenCalled()
  })
})

describe('payment writes (formerly the SDK prepare* path)', () => {
  const INTENT_ID = 'ab'.repeat(32)
  const writes: [string, string, () => Promise<unknown>][] = [
    [
      'transfer',
      'execute_transfer_payment',
      () => approveAndSubmitTransfer(wallet, transferDraft, CONTRACTS),
    ],
    [
      'split',
      'execute_split_payment',
      () =>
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
          CONTRACTS
        ),
    ],
    [
      'schedule',
      'create_scheduled_payment',
      () => {
        // The intent does not exist yet.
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
          CONTRACTS
        )
      },
    ],
    [
      'cancel',
      'cancel_scheduled_payment',
      () => approveAndSubmitCancelSchedule(wallet, INTENT_ID, CONTRACTS),
    ],
  ]

  it.each(writes)(
    'a %s refuses a discovered tree leaving the treasury before anything is signed',
    async (_name, fn, write) => {
      discoveredAs([call(XLM_SAC, 'transfer')])

      await expect(write()).rejects.toThrow(
        new RegExp(`Refusing to sign.*${XLM_SAC}`)
      )
      expect(sdk.discoverSmartAccountInvocation).toHaveBeenCalledWith(
        expect.anything(),
        USER,
        fn,
        expect.any(Array)
      )
      expect(sdk.buildSmartAccountAuthEntries).not.toHaveBeenCalled()
      expect(wallet.signAuthEntry).not.toHaveBeenCalled()
      expect(server.prepareTransaction).not.toHaveBeenCalled()
    }
  )

  it.each(writes)(
    'a %s signs the one tree it discovered',
    async (_name, fn, write) => {
      server.prepareTransaction.mockResolvedValue(cleanPrepared(fn))

      await expect(write()).rejects.toThrow(STOP)
      expect(sdk.discoverSmartAccountInvocation).toHaveBeenCalledTimes(1)
      const discovered =
        await sdk.discoverSmartAccountInvocation.mock.results[0].value
      expect(
        sdk.buildSmartAccountAuthEntries.mock.calls[0][0].rootInvocation
      ).toBe(discovered)
    }
  )

  it("a transfer may touch the payment's own asset", async () => {
    discoveredAs([call(CONTRACTS.defaultAsset, 'transfer')])
    server.prepareTransaction.mockResolvedValue(
      preparedTx(CONTRACTS.smartAccount, 'execute_transfer_payment', [
        addressEntry(
          CONTRACTS.smartAccount,
          call(CONTRACTS.smartAccount, 'execute_transfer_payment', [
            call(CONTRACTS.defaultAsset, 'transfer'),
          ])
        ),
        userEntry(call(CONTRACTS.smartAccount, '__check_auth')),
      ])
    )

    await expect(
      approveAndSubmitTransfer(wallet, transferDraft, CONTRACTS)
    ).rejects.toThrow(STOP)
    expect(sdk.buildSmartAccountAuthEntries).toHaveBeenCalledTimes(1)
    expect(wallet.signTransaction).toHaveBeenCalledTimes(1)
  })

  it('a cancel refuses prepared user auth reaching outside the treasury', async () => {
    server.prepareTransaction.mockResolvedValue(
      preparedTx(CONTRACTS.smartAccount, 'cancel_scheduled_payment', [
        userEntry(
          call(CONTRACTS.smartAccount, '__check_auth', [
            call(XLM_SAC, 'transfer'),
          ])
        ),
      ])
    )

    await expect(
      approveAndSubmitCancelSchedule(wallet, INTENT_ID, CONTRACTS)
    ).rejects.toThrow(new RegExp(`Refusing to sign.*${XLM_SAC}`))
    expect(wallet.signTransaction).not.toHaveBeenCalled()
  })
})
