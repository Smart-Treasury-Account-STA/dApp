import {
  Account,
  Address,
  Keypair,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import {
  assertAccountAuthWithin,
  assertInvocationWithin,
  assertRootInvocationIs,
  assertSourceAccountAuthIsRootOnly,
  assertUserAuthWithin,
  nodesOutsideScope,
} from '@/lib/authScope'

const PASSPHRASE = 'Test SDF Network ; September 2015'
const USER = Keypair.random().publicKey()
const OTHER = Keypair.random().publicKey()

const SMART_ACCOUNT = 'CDTE6DBMGFPTLBLPS7O32FMZGEKUM6KAW7GPACSI6RPY73DDFJIBVL7W'
const POLICY_ENGINE = 'CAMM3LIYYW57HU2YF3FEQS5ARYN7ZILF4ETFHTBYHUBNU4SF6MHIOORM'
const TRANSFER_ADAPTER =
  'CAJYFE76XIRQVEUPI6O3JMH2LZCS3VXHYEF3VO3L5FID4ACNPBK4HVOC'
const XLM_SAC = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'
const USDC_SAC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'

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

function createContract() {
  return new xdr.SorobanAuthorizedInvocation({
    function:
      xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractHostFn(
        new xdr.CreateContractArgs({
          contractIdPreimage:
            xdr.ContractIdPreimage.contractIdPreimageFromAddress(
              new xdr.ContractIdPreimageFromAddress({
                address: new Address(USER).toScAddress(),
                salt: Buffer.alloc(32),
              })
            ),
          executable: xdr.ContractExecutable.contractExecutableWasm(
            Buffer.alloc(32, 1)
          ),
        })
      ),
    subInvocations: [],
  })
}

/** What recording-mode simulation attaches when the transaction's source
 * account is the one that must authorize: no address, no signature, covered
 * by the envelope signature. */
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
        nonce: xdr.Int64.fromString('7'),
        signatureExpirationLedger: 100,
        signature: xdr.ScVal.scvVoid(),
      })
    ),
    rootInvocation,
  })
}

/** An assembled transaction, as `prepareTransaction` hands it back. */
function transaction(
  contract: string,
  fn: string,
  auth: xdr.SorobanAuthorizationEntry[],
  { source = USER, opSource }: { source?: string; opSource?: string } = {}
) {
  return new TransactionBuilder(new Account(source, '1'), {
    fee: '100',
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract,
        function: fn,
        args: [],
        auth,
        source: opSource,
      })
    )
    .setTimeout(0)
    .build()
}

describe('assertSourceAccountAuthIsRootOnly', () => {
  it('passes a root-only source-account entry for the intended call', () => {
    const tx = transaction(POLICY_ENGINE, 'set_recipient_allowed', [
      sourceAccountEntry(call(POLICY_ENGINE, 'set_recipient_allowed')),
    ])

    expect(() =>
      assertSourceAccountAuthIsRootOnly(
        tx,
        POLICY_ENGINE,
        'set_recipient_allowed'
      )
    ).not.toThrow()
  })

  // The F3 attack: a fake policy engine calls SAC.transfer(from = user)
  // inside an innocent-looking setter, and the one envelope signature the
  // wallet gives covers the nested transfer too.
  it('refuses a source-account entry that carries a sub-invocation, naming it', () => {
    const tx = transaction(POLICY_ENGINE, 'set_recipient_allowed', [
      sourceAccountEntry(
        call(POLICY_ENGINE, 'set_recipient_allowed', [
          call(XLM_SAC, 'transfer'),
        ])
      ),
    ])

    expect(() =>
      assertSourceAccountAuthIsRootOnly(
        tx,
        POLICY_ENGINE,
        'set_recipient_allowed'
      )
    ).toThrow(new RegExp(`${XLM_SAC}.*transfer`))
  })

  it('passes a call that records no authorization at all', () => {
    const tx = transaction(POLICY_ENGINE, 'bump_version', [])

    expect(() =>
      assertSourceAccountAuthIsRootOnly(tx, POLICY_ENGINE, 'bump_version')
    ).not.toThrow()
  })

  it('refuses an entry rooted anywhere but the intended call', () => {
    const tx = transaction(POLICY_ENGINE, 'bump_version', [
      sourceAccountEntry(call(XLM_SAC, 'transfer')),
    ])

    expect(() =>
      assertSourceAccountAuthIsRootOnly(tx, POLICY_ENGINE, 'bump_version')
    ).toThrow(/transfer/)
  })

  it('refuses any extra entry beside the source account', () => {
    const tx = transaction(POLICY_ENGINE, 'bump_version', [
      sourceAccountEntry(call(POLICY_ENGINE, 'bump_version')),
      addressEntry(OTHER, call(POLICY_ENGINE, 'bump_version')),
    ])

    expect(() =>
      assertSourceAccountAuthIsRootOnly(tx, POLICY_ENGINE, 'bump_version')
    ).toThrow()
  })

  it('refuses a transaction that does not call the intended function', () => {
    const tx = transaction(XLM_SAC, 'transfer', [])

    expect(() =>
      assertSourceAccountAuthIsRootOnly(tx, POLICY_ENGINE, 'bump_version')
    ).toThrow(/bump_version/)
  })

  it('reads the same verdict back from the XDR the wallet receives', () => {
    const tx = transaction(POLICY_ENGINE, 'add_guardian', [
      sourceAccountEntry(
        call(POLICY_ENGINE, 'add_guardian', [call(XLM_SAC, 'transfer')])
      ),
    ])
    const roundTripped = TransactionBuilder.fromXDR(tx.toXDR(), PASSPHRASE)

    expect(() =>
      assertSourceAccountAuthIsRootOnly(
        roundTripped as typeof tx,
        POLICY_ENGINE,
        'add_guardian'
      )
    ).toThrow(/transfer/)
  })
})

describe('assertUserAuthWithin', () => {
  const TREASURY = new Set([SMART_ACCOUNT, POLICY_ENGINE, TRANSFER_ADAPTER])

  it("passes when the user's tree stays inside the allowed contracts", () => {
    const tx = transaction(SMART_ACCOUNT, 'execute_transfer_payment', [
      addressEntry(
        USER,
        call(SMART_ACCOUNT, '__check_auth', [call(TRANSFER_ADAPTER, 'pay')])
      ),
    ])

    expect(() => assertUserAuthWithin(tx, USER, TREASURY)).not.toThrow()
  })

  it('refuses a user-address entry whose tree touches a contract outside the set, naming it', () => {
    const tx = transaction(SMART_ACCOUNT, 'execute_transfer_payment', [
      addressEntry(
        USER,
        call(SMART_ACCOUNT, '__check_auth', [call(USDC_SAC, 'transfer')])
      ),
    ])

    expect(() => assertUserAuthWithin(tx, USER, TREASURY)).toThrow(
      new RegExp(USDC_SAC)
    )
  })

  it('ignores an entry for another address', () => {
    const tx = transaction(SMART_ACCOUNT, 'execute_transfer_payment', [
      addressEntry(SMART_ACCOUNT, call(USDC_SAC, 'transfer')),
      addressEntry(OTHER, call(USDC_SAC, 'transfer')),
    ])

    expect(() => assertUserAuthWithin(tx, USER, TREASURY)).not.toThrow()
  })

  it("treats a source-account entry as the user's own when the user is the source", () => {
    const tx = transaction(SMART_ACCOUNT, 'execute_transfer_payment', [
      sourceAccountEntry(
        call(SMART_ACCOUNT, 'execute_transfer_payment', [
          call(XLM_SAC, 'transfer'),
        ])
      ),
    ])

    expect(() => assertUserAuthWithin(tx, USER, TREASURY)).toThrow(
      new RegExp(XLM_SAC)
    )
  })

  it("ignores a source-account entry when the operation's source is someone else", () => {
    const tx = transaction(
      SMART_ACCOUNT,
      'execute_transfer_payment',
      [sourceAccountEntry(call(XLM_SAC, 'transfer'))],
      { opSource: OTHER }
    )

    expect(() => assertUserAuthWithin(tx, USER, TREASURY)).not.toThrow()
  })

  it('refuses a contract creation authorized in the user’s name', () => {
    const tx = transaction(SMART_ACCOUNT, 'execute_transfer_payment', [
      addressEntry(
        USER,
        call(SMART_ACCOUNT, '__check_auth', [createContract()])
      ),
    ])

    expect(() => assertUserAuthWithin(tx, USER, TREASURY)).toThrow(
      /create a contract/i
    )
  })
})

describe('nodesOutsideScope', () => {
  const TREASURY = new Set([SMART_ACCOUNT, POLICY_ENGINE, TRANSFER_ADAPTER])

  it('returns nothing for a tree that stays inside the scope', () => {
    const tree = call(SMART_ACCOUNT, 'execute_transfer_payment', [
      call(TRANSFER_ADAPTER, 'pay', [call(POLICY_ENGINE, 'check')]),
    ])

    expect(nodesOutsideScope(tree, TREASURY)).toEqual([])
  })

  it('names every node outside the scope, however deep, once each', () => {
    const tree = call(SMART_ACCOUNT, 'execute_transfer_payment', [
      call(XLM_SAC, 'transfer'),
      call(TRANSFER_ADAPTER, 'pay', [
        call(USDC_SAC, 'transfer'),
        call(USDC_SAC, 'transfer'),
      ]),
    ])

    expect(nodesOutsideScope(tree, TREASURY)).toEqual([
      `${XLM_SAC}.transfer`,
      `${USDC_SAC}.transfer`,
    ])
  })

  it('names an out-of-scope root', () => {
    expect(nodesOutsideScope(call(USDC_SAC, 'transfer'), TREASURY)).toEqual([
      `${USDC_SAC}.transfer`,
    ])
  })

  it('counts a contract creation as outside the scope', () => {
    const tree = call(SMART_ACCOUNT, 'add_signer', [createContract()])

    expect(nodesOutsideScope(tree, TREASURY)).toEqual(['create a contract'])
  })
})

describe('assertInvocationWithin', () => {
  const TREASURY = new Set([SMART_ACCOUNT, TRANSFER_ADAPTER])

  it('passes an in-scope tree', () => {
    expect(() =>
      assertInvocationWithin(
        call(SMART_ACCOUNT, 'add_signer'),
        TREASURY,
        'this signature'
      )
    ).not.toThrow()
  })

  it('refuses a tree leaving the scope, naming the node', () => {
    expect(() =>
      assertInvocationWithin(
        call(SMART_ACCOUNT, 'add_signer', [call(XLM_SAC, 'transfer')]),
        TREASURY,
        'this signature'
      )
    ).toThrow(new RegExp(`Refusing to sign: this signature.*${XLM_SAC}`))
  })
})

describe('assertRootInvocationIs', () => {
  const args = [xdr.ScVal.scvU32(0), new Address(OTHER).toScVal()]

  it('passes the call that was asked for, sub-invocations and all', () => {
    const tree = call(
      SMART_ACCOUNT,
      'add_signer',
      [call(TRANSFER_ADAPTER, 'pay')],
      args
    )

    expect(() =>
      assertRootInvocationIs(tree, SMART_ACCOUNT, 'add_signer', args)
    ).not.toThrow()
  })

  it('refuses another function on the same contract', () => {
    expect(() =>
      assertRootInvocationIs(
        call(SMART_ACCOUNT, 'remove_signer', [], args),
        SMART_ACCOUNT,
        'add_signer',
        args
      )
    ).toThrow(/Refusing to sign.*remove_signer/)
  })

  it('refuses the same function with other arguments', () => {
    const attacker = [xdr.ScVal.scvU32(0), new Address(USER).toScVal()]

    expect(() =>
      assertRootInvocationIs(
        call(SMART_ACCOUNT, 'add_signer', [], attacker),
        SMART_ACCOUNT,
        'add_signer',
        args
      )
    ).toThrow(/Refusing to sign/)
  })

  it('refuses the same call on another contract', () => {
    expect(() =>
      assertRootInvocationIs(
        call(POLICY_ENGINE, 'add_signer', [], args),
        SMART_ACCOUNT,
        'add_signer',
        args
      )
    ).toThrow(new RegExp(`Refusing to sign.*${POLICY_ENGINE}`))
  })

  it('refuses a contract creation at the root', () => {
    expect(() =>
      assertRootInvocationIs(createContract(), SMART_ACCOUNT, 'add_signer', [])
    ).toThrow(/Refusing to sign.*create a contract/)
  })
})

describe('assertAccountAuthWithin', () => {
  const TREASURY = new Set([SMART_ACCOUNT, TRANSFER_ADAPTER])

  it("passes the smart account's own entry (Entry A) inside the scope", () => {
    const tx = transaction(SMART_ACCOUNT, 'execute_transfer_payment', [
      addressEntry(
        SMART_ACCOUNT,
        call(SMART_ACCOUNT, 'execute_transfer_payment', [
          call(TRANSFER_ADAPTER, 'pay'),
        ])
      ),
    ])

    expect(() =>
      assertAccountAuthWithin(tx, SMART_ACCOUNT, TREASURY)
    ).not.toThrow()
  })

  it('refuses an Entry A whose tree leaves the scope, naming the node', () => {
    const tx = transaction(SMART_ACCOUNT, 'execute_transfer_payment', [
      addressEntry(
        SMART_ACCOUNT,
        call(SMART_ACCOUNT, 'execute_transfer_payment', [
          call(USDC_SAC, 'transfer'),
        ])
      ),
    ])

    expect(() => assertAccountAuthWithin(tx, SMART_ACCOUNT, TREASURY)).toThrow(
      new RegExp(`Refusing to sign.*${SMART_ACCOUNT}.*${USDC_SAC}`)
    )
  })

  it("leaves other addresses' entries to their own checks", () => {
    const tx = transaction(SMART_ACCOUNT, 'execute_transfer_payment', [
      addressEntry(USER, call(USDC_SAC, 'transfer')),
      sourceAccountEntry(call(USDC_SAC, 'transfer')),
    ])

    expect(() =>
      assertAccountAuthWithin(tx, SMART_ACCOUNT, TREASURY)
    ).not.toThrow()
  })
})
