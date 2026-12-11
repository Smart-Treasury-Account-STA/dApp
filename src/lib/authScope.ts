import { Address, xdr } from '@stellar/stellar-sdk'
import type { Operation, Transaction } from '@stellar/stellar-sdk'

/**
 * Guards on what a wallet signature would authorize (review F3).
 * Recording-mode simulation attaches whatever the contracts asked for; a
 * contract that is not the published code -- or an RPC that lies about the
 * simulation -- can ask for more than the user meant to give (a
 * `SAC.transfer(from = user)` nested inside an innocent-looking setter), and
 * one signature would cover it.
 *
 * Two moments are checked. Before anything is signed: the invocation tree a
 * custom-account write commits to (`assertRootInvocationIs`,
 * `assertInvocationWithin`), because the wallet's own signature (Entry B)
 * only covers `smart_account.__check_auth(digest)` and never shows it that
 * tree -- and a signed entry that reaches the RPC (the next simulation sends
 * it) can be submitted by the RPC itself. After `prepareTransaction`, on the
 * assembled transaction the envelope signature is asked for, as defence in
 * depth (`assertUserAuthWithin`, `assertAccountAuthWithin`,
 * `assertSourceAccountAuthIsRootOnly`).
 */

type AuthNode =
  { kind: 'call'; contract: string; fn: string } | { kind: 'create' }

function describeFunction(fn: xdr.SorobanAuthorizedFunction): AuthNode {
  if (
    fn.switch() ===
    xdr.SorobanAuthorizedFunctionType.sorobanAuthorizedFunctionTypeContractFn()
  ) {
    const args = fn.contractFn()
    return {
      kind: 'call',
      contract: Address.fromScAddress(args.contractAddress()).toString(),
      fn: args.functionName().toString(),
    }
  }
  return { kind: 'create' }
}

function label(node: AuthNode) {
  return node.kind === 'call'
    ? `${node.contract}.${node.fn}`
    : 'create a contract'
}

function nodesOf(invocation: xdr.SorobanAuthorizedInvocation): AuthNode[] {
  return [
    describeFunction(invocation.function()),
    ...invocation.subInvocations().flatMap(nodesOf),
  ]
}

/**
 * Every node of an authorization tree that leaves `scope`, as `contract.fn`,
 * each named once, root first. A contract creation always counts as
 * outside: no write this guard covers deploys anything (the treasury deploy
 * goes through `deployAccount.ts`, which does not use these scopes). Empty
 * when the whole tree stays inside.
 */
export function nodesOutsideScope(
  invocation: xdr.SorobanAuthorizedInvocation,
  scope: ReadonlySet<string>
): string[] {
  const outside = new Set<string>()
  for (const node of nodesOf(invocation)) {
    if (node.kind === 'create' || !scope.has(node.contract)) {
      outside.add(label(node))
    }
  }
  return [...outside]
}

/**
 * Refuses an authorization tree that leaves `scope` -- for a tree that is
 * about to be signed, or committed to. `subject` names what would authorize
 * it ("this signature", "the treasury's authorization").
 */
export function assertInvocationWithin(
  invocation: xdr.SorobanAuthorizedInvocation,
  scope: ReadonlySet<string>,
  subject: string
): void {
  const outside = nodesOutsideScope(invocation, scope)
  if (outside.length > 0) {
    throw new Error(
      `Refusing to sign: ${subject} would also authorize ${outside.join(', ')}, outside this treasury.`
    )
  }
}

/**
 * Refuses a discovered tree whose root is not exactly the call that was
 * asked for: same contract, same function, same arguments (compared as
 * XDR). A scope check alone would let an in-scope root with other
 * arguments through -- `add_signer(attacker)` for `add_signer(colleague)` --
 * and the signed entries would be valid for that call. The smart account's
 * entrypoints gate on `current_contract_address().require_auth()`, so the
 * host records the call exactly as it was made.
 */
export function assertRootInvocationIs(
  invocation: xdr.SorobanAuthorizedInvocation,
  contractId: string,
  functionName: string,
  args: xdr.ScVal[]
): void {
  const expected =
    xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(contractId).toScAddress(),
        functionName,
        args,
      })
    )
  if (invocation.function().toXDR('base64') !== expected.toXDR('base64')) {
    throw new Error(
      `Refusing to sign: the treasury was asked to authorize ${label(describeFunction(invocation.function()))}, not the requested call to ${contractId}.${functionName} with these arguments.`
    )
  }
}

function invokeOperations(tx: Transaction): Operation.InvokeHostFunction[] {
  return tx.operations.filter(
    (op): op is Operation.InvokeHostFunction => op.type === 'invokeHostFunction'
  )
}

/** `contract.fn` for an operation invoking a contract, else null. */
function invokedCall(op: Operation.InvokeHostFunction): string | null {
  if (
    op.func.switch() !== xdr.HostFunctionType.hostFunctionTypeInvokeContract()
  ) {
    return null
  }
  const args = op.func.invokeContract()
  return `${Address.fromScAddress(args.contractAddress()).toString()}.${args.functionName().toString()}`
}

function isSourceAccount(entry: xdr.SorobanAuthorizationEntry) {
  return (
    entry.credentials().switch() ===
    xdr.SorobanCredentialsType.sorobanCredentialsSourceAccount()
  )
}

/** Whose authorization an entry is: its address, or -- for source-account
 * credentials, which carry none -- the operation's (else the
 * transaction's) source account, whose envelope signature covers it. */
function entryOwner(
  entry: xdr.SorobanAuthorizationEntry,
  op: Operation.InvokeHostFunction,
  tx: Transaction
) {
  if (isSourceAccount(entry)) return op.source ?? tx.source
  return Address.fromScAddress(
    entry.credentials().address().address()
  ).toString()
}

/**
 * For a `source-account` write (a plain `admin.require_auth()` entry point):
 * the transaction must be one call to `contractId.functionName`, and the
 * only authorization it carries is the wallet's own, for that call alone --
 * no sub-invocation, no entry for anyone else. Every such write in
 * `treasuryWrites.ts` is a leaf call on the published contracts, so this
 * never refuses a genuine one.
 */
export function assertSourceAccountAuthIsRootOnly(
  tx: Transaction,
  contractId: string,
  functionName: string
): void {
  const expected = `${contractId}.${functionName}`
  const ops = invokeOperations(tx)
  const op = tx.operations.length === 1 ? ops[0] : undefined
  if (!op || invokedCall(op) !== expected) {
    throw new Error(
      `Refusing to sign: this transaction is not a single call to ${expected}.`
    )
  }

  for (const entry of op.auth ?? []) {
    if (!isSourceAccount(entry)) {
      throw new Error(
        `Refusing to sign: ${expected} asks ${entryOwner(entry, op, tx)} to authorize it, but this write is only ever authorized by the connected wallet as the transaction source. If that address is the admin, connect it instead.`
      )
    }
    const [root, ...nested] = nodesOf(entry.rootInvocation())
    if (label(root) !== expected) {
      throw new Error(
        `Refusing to sign: your signature would authorize ${label(root)} instead of ${expected}.`
      )
    }
    if (nested.length > 0) {
      throw new Error(
        `Refusing to sign: besides ${expected}, your signature would also authorize ${nested.map(label).join(', ')}. This write never needs that.`
      )
    }
  }
}

/**
 * For a `custom-account` write: every node of every authorization that is
 * the user's -- an entry for their address, or a source-account entry when
 * they are the source -- must call one of `allowedContracts` (the
 * treasury's contracts, plus the asset a payment moves). Entries for other
 * addresses (the smart account's own Entry A) are not the user's and are
 * left alone.
 */
export function assertUserAuthWithin(
  tx: Transaction,
  userAddress: string,
  allowedContracts: ReadonlySet<string>
): void {
  const outside = nodesOutsideFor(tx, userAddress, allowedContracts)
  if (outside.length > 0) {
    throw new Error(
      `Refusing to sign: this transaction would also authorize ${outside.join(', ')} on your behalf, outside this treasury.`
    )
  }
}

/**
 * The same check for the smart account's own authorization (Entry A): every
 * node of every entry for `accountAddress` must call one of
 * `allowedContracts`. Entry A is what the wallet's `__check_auth` signature
 * vouches for, so it must stay inside the treasury as much as the wallet's
 * own entries. Entries for other addresses are left to their own checks.
 */
export function assertAccountAuthWithin(
  tx: Transaction,
  accountAddress: string,
  allowedContracts: ReadonlySet<string>
): void {
  const outside = nodesOutsideFor(tx, accountAddress, allowedContracts)
  if (outside.length > 0) {
    throw new Error(
      `Refusing to sign: this transaction would have ${accountAddress} authorize ${outside.join(', ')}, outside this treasury.`
    )
  }
}

/** The out-of-scope nodes of every entry `address` owns in `tx`. */
function nodesOutsideFor(
  tx: Transaction,
  address: string,
  allowedContracts: ReadonlySet<string>
): string[] {
  const outside = new Set<string>()
  for (const op of invokeOperations(tx)) {
    for (const entry of op.auth ?? []) {
      if (entryOwner(entry, op, tx) !== address) continue
      for (const node of nodesOutsideScope(
        entry.rootInvocation(),
        allowedContracts
      )) {
        outside.add(node)
      }
    }
  }
  return [...outside]
}
