import {
  Account,
  Address,
  Keypair,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { STELLAR_CONFIG } from '@/config'
import {
  approveAndSubmitCancelSchedule,
  approveAndSubmitTransfer,
  signAndSubmitContractInvocation,
  submitAsSourceAccount,
} from '@/lib/stellarClient'
import type { WalletSigning } from '@/types'

/**
 * The wiring of `authScope` into both submission paths: the guard has to
 * run on the transaction the RPC *prepared* -- the one the wallet is then
 * asked to sign -- and stop before the wallet is asked anything.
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
  prepareCancelScheduledPayment: vi.fn(),
  prepareTransferPayment: vi.fn(),
}))

vi.mock('sta-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('sta-sdk')>()),
  ...sdk,
}))

function call(
  contract: string,
  fn: string,
  subInvocations: xdr.SorobanAuthorizedInvocation[] = []
) {
  return new xdr.SorobanAuthorizedInvocation({
    function:
      xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contract).toScAddress(),
          functionName: fn,
          args: [],
        })
      ),
    subInvocations,
  })
}

function sourceAccountEntry(rootInvocation: xdr.SorobanAuthorizedInvocation) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation,
  })
}

/** Entry B: the user's own classic entry, rooted at the smart account. */
function userEntry(rootInvocation: xdr.SorobanAuthorizedInvocation) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(USER).toScAddress(),
        nonce: xdr.Int64.fromString('1'),
        signatureExpirationLedger: 100,
        signature: xdr.ScVal.scvVoid(),
      })
    ),
    rootInvocation,
  })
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

const wallet: WalletSigning = {
  address: USER,
  signAuthEntry: vi.fn(),
  signTransaction: vi.fn(async () => {
    throw new Error(STOP)
  }),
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
  sdk.discoverSmartAccountInvocation.mockResolvedValue(
    call(CONTRACTS.smartAccount, 'add_signer')
  )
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

describe('custom-account writes', () => {
  it('signAndSubmitContractInvocation refuses user auth reaching outside the treasury', async () => {
    server.prepareTransaction.mockResolvedValue(
      preparedTx(CONTRACTS.smartAccount, 'add_signer', [
        sourceAccountEntry(
          call(CONTRACTS.smartAccount, 'add_signer', [
            call(XLM_SAC, 'transfer'),
          ])
        ),
      ])
    )

    await expect(
      signAndSubmitContractInvocation({
        args: [],
        functionName: 'add_signer',
        sourceAddress: USER,
        wallet,
        contracts: CONTRACTS,
      })
    ).rejects.toThrow(/Refusing to sign/)
    expect(wallet.signTransaction).not.toHaveBeenCalled()
  })

  it('a prepared cancel refuses user auth reaching outside the treasury', async () => {
    sdk.prepareCancelScheduledPayment.mockResolvedValue(
      preparedTx(CONTRACTS.smartAccount, 'cancel_scheduled_payment', [
        userEntry(
          call(CONTRACTS.smartAccount, '__check_auth', [
            call(XLM_SAC, 'transfer'),
          ])
        ),
      ])
    )

    await expect(
      approveAndSubmitCancelSchedule(wallet, 'ab'.repeat(32), CONTRACTS)
    ).rejects.toThrow(new RegExp(`Refusing to sign.*${XLM_SAC}`))
    expect(wallet.signTransaction).not.toHaveBeenCalled()
  })

  it("a prepared transfer may touch the payment's own asset", async () => {
    sdk.prepareTransferPayment.mockResolvedValue(
      preparedTx(CONTRACTS.smartAccount, 'execute_transfer_payment', [
        userEntry(
          call(CONTRACTS.smartAccount, '__check_auth', [
            call(CONTRACTS.transferAdapter, 'pay', [
              call(CONTRACTS.defaultAsset, 'transfer'),
            ]),
          ])
        ),
      ])
    )

    await expect(
      approveAndSubmitTransfer(
        wallet,
        {
          asset: CONTRACTS.defaultAsset,
          destination: STELLAR_CONFIG.defaultDestination,
          amount: '10',
          nonce: '5',
          expectedPolicyVersion: 1,
        },
        CONTRACTS
      )
    ).rejects.toThrow(STOP)
    expect(wallet.signTransaction).toHaveBeenCalledTimes(1)
  })
})
