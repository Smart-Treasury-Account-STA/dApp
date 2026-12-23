import {
  Address,
  Contract,
  StrKey,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { describe, expect, it } from 'vitest'

import { TESTNET_TRANSACTIONS } from '@/lib/payments/testnetTransactions.fixture'
import {
  eventOfRpc,
  eventsOfTransaction,
  factOfEvent,
  factsOfTransaction,
} from '@/lib/payments/treasuryEvents'
import type {
  ChainEvent,
  TreasuryContracts,
} from '@/lib/payments/treasuryEvents'

const TREASURY: TreasuryContracts = {
  smartAccount: 'CB27DZEFUL4RUZGEXB3SBMVN4W5LXYSGDAPI6VSIS5OT7UC2XDULRYLZ',
  policyEngine: 'CDXIKWGEQP4CWIDJBJLWYOF5Z6YSW2SKVWFQ23OAA2ZHQ5BEMFQ2RH6R',
  intentRegistry: 'CB4KZJ3I4XANE6GWPAMXCNXQ34PTQWPXVKFBBMLNKV25GAOXQC7RQUMS',
  recoveryManager: 'CAD7MC644EC3HU3QHWUFM66N3BJD4V6AA32ANNGOZGLBSSRCOKKOWACC',
}
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const TOKENS = [USDC, XLM]
const FOREIGN = 'CAUJFJSDFQF4ZX4UWFAEGGPWT4DHPK47HWV3YSDNXVXRFSXB37JUVRY4'
const ALICE = 'GB2KHXT4JHCUZW5I3ILKEJMIAHPIKT5AKNSUCWUILNMQHIXRAOL5EQ4T'
const BOB = 'GCCPEHVEREZWAZ4W63HZLBLAO2IKNLDXX5NZNYXIWH4ZNBY7KZOULIN6'
const INTENT = 'ab'.repeat(32)

const sym = (value: string) => xdr.ScVal.scvSymbol(value)
const addr = (value: string) => new Address(value).toScVal()
const bytes = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'))
const u32 = (value: number) => xdr.ScVal.scvU32(value)
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' })
const u64 = (value: bigint) => nativeToScVal(value, { type: 'u64' })
function map(fields: Record<string, xdr.ScVal>) {
  return xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((key) => new xdr.ScMapEntry({ key: sym(key), val: fields[key] }))
  )
}

const TX = 'f'.repeat(64)
let nextEventIndex = 0

function event(
  contractId: string,
  topics: xdr.ScVal[],
  value: xdr.ScVal = map({})
): ChainEvent {
  nextEventIndex += 1
  return { contractId, topics, value, eventId: `${TX}:0:${nextEventIndex}` }
}

function recorded(name: keyof typeof TESTNET_TRANSACTIONS) {
  return eventsOfTransaction(
    TESTNET_TRANSACTIONS[name].hash,
    TESTNET_TRANSACTIONS[name].contractEventsXdr.map((operation) =>
      operation.map((encoded) => xdr.ContractEvent.fromXDR(encoded, 'base64'))
    )
  )
}

describe('eventsOfTransaction', () => {
  it('reads the emitting contract, topics and data of recorded testnet events', () => {
    const [threshold] = recorded('proposeThresholdChange')
    expect(threshold.contractId).toBe(TREASURY.recoveryManager)
    expect(threshold.topics[0].sym().toString()).toBe('threshp')
  })

  it('ids each event by its transaction, operation and position', () => {
    const hash = TESTNET_TRANSACTIONS.foreignOpenWithXlmTransfer.hash
    expect(
      recorded('foreignOpenWithXlmTransfer').map((each) => each.eventId)
    ).toEqual([`${hash}:0:0`, `${hash}:0:1`, `${hash}:0:2`])
  })

  it('skips system and diagnostic events, which name no contract', () => {
    const systemEvent = new xdr.ContractEvent({
      ext: new xdr.ExtensionPoint(0),
      contractId: null,
      type: xdr.ContractEventType.system(),
      body: new xdr.ContractEventBody(
        0,
        new xdr.ContractEventV0({ topics: [sym('x')], data: u32(1) })
      ),
    })
    expect(eventsOfTransaction(TX, [[systemEvent]])).toEqual([])
  })
})

describe('eventOfRpc', () => {
  it('ids an event as getTransaction does: the index after the dash', () => {
    // getEvents returned this id for the `open` event of
    // `foreignOpenWithXlmTransfer`, the second event of its operation.
    const hash = TESTNET_TRANSACTIONS.foreignOpenWithXlmTransfer.hash
    expect(
      eventOfRpc({
        id: '0027354530744242176-0000000001',
        type: 'contract',
        ledger: 6_368_973,
        ledgerClosedAt: '2026-12-21T15:55:22Z',
        transactionIndex: 33,
        operationIndex: 0,
        inSuccessfulContractCall: true,
        txHash: hash,
        contractId: new Contract(FOREIGN),
        topic: [sym('open')],
        value: map({}),
      })?.eventId
    ).toBe(recorded('foreignOpenWithXlmTransfer')[1].eventId)
  })

  it('drops an event from a call that did not succeed', () => {
    expect(
      eventOfRpc({
        id: '1',
        type: 'contract',
        ledger: 1,
        ledgerClosedAt: '2026-12-21T00:00:00Z',
        transactionIndex: 1,
        operationIndex: 0,
        inSuccessfulContractCall: false,
        txHash: 'a'.repeat(64),
        topic: [sym('paused')],
        value: map({}),
      })
    ).toBeNull()
  })
})

describe('factOfEvent', () => {
  it('reads a recorded recovery-manager threshold proposal', () => {
    const [threshold] = recorded('proposeThresholdChange')
    expect(factOfEvent(threshold, TREASURY, TOKENS)).toEqual({
      type: 'change',
      action: 'threshold_change_proposed',
      counterparty: null,
      effectiveLedger: 6_330_210,
      detail: '2',
      eventId: `${TESTNET_TRANSACTIONS.proposeThresholdChange.hash}:0:0`,
    })
  })

  it('reads a recorded policy-engine asset rule', () => {
    const [asset] = recorded('setAssetRule')
    expect(factOfEvent(asset, TREASURY, TOKENS)).toMatchObject({
      action: 'asset_rule_set',
      counterparty: USDC,
    })
  })

  it("ignores another contract's `open`, and a transfer between two others", () => {
    const events = recorded('foreignOpenWithXlmTransfer')
    expect(events.map((each) => factOfEvent(each, TREASURY, TOKENS))).toEqual([
      null,
      null,
      null,
    ])
  })

  it('reads a recorded XLM transfer as a deposit when it pays the treasury', () => {
    const [transfer] = recorded('foreignOpenWithXlmTransfer')
    const receiver = StrKey.encodeContract(
      Address.fromScVal(transfer.topics[2]).toBuffer()
    )
    expect(
      factOfEvent(transfer, { ...TREASURY, smartAccount: receiver }, TOKENS)
    ).toEqual({
      type: 'deposit',
      asset: XLM,
      from: 'CAV2E5GXKZ6EAN4DKTQECTCBC7RGKZRRL6XGGBXI65NDFLICQK7S7R3K',
      amount: 20_000_000n,
    })
  })

  it('reads a transfer to a muxed receiver, whose data is a map', () => {
    expect(
      factOfEvent(
        event(
          USDC,
          [sym('transfer'), addr(ALICE), addr(TREASURY.smartAccount), sym('x')],
          map({ amount: i128(5n), to_muxed_id: u64(9n) })
        ),
        TREASURY,
        TOKENS
      )
    ).toMatchObject({ type: 'deposit', amount: 5n })
  })

  it('ignores a `transfer` to the treasury from a contract that is not a supported token', () => {
    expect(
      factOfEvent(
        event(
          FOREIGN,
          [sym('transfer'), addr(ALICE), addr(TREASURY.smartAccount), sym('x')],
          i128(5n)
        ),
        TREASURY,
        TOKENS
      )
    ).toBeNull()
  })

  it('ignores a payment out of the treasury', () => {
    expect(
      factOfEvent(
        event(
          USDC,
          [sym('transfer'), addr(TREASURY.smartAccount), addr(ALICE), sym('x')],
          i128(5n)
        ),
        TREASURY,
        TOKENS
      )
    ).toBeNull()
  })

  it('tells the registry `cancel` from the recovery manager `cancel`', () => {
    const topics = [sym('cancel'), bytes(INTENT)]
    expect(
      factOfEvent(event(TREASURY.intentRegistry, topics), TREASURY, TOKENS)
    ).toEqual({ type: 'intent_cancelled', intentId: INTENT })
    expect(
      factOfEvent(event(TREASURY.recoveryManager, topics), TREASURY, TOKENS)
    ).toMatchObject({ action: 'recovery_cancelled', detail: INTENT })
  })

  it('ignores a treasury topic emitted by another contract', () => {
    expect(
      factOfEvent(
        event(
          FOREIGN,
          [sym('pay_ok'), addr(USDC), addr(ALICE)],
          map({ amount: i128(5n), nonce: u64(1n) })
        ),
        TREASURY,
        TOKENS
      )
    ).toBeNull()
  })

  it('reads the payment events of the smart account', () => {
    expect(
      factOfEvent(
        event(
          TREASURY.smartAccount,
          [sym('pay_ok'), addr(USDC), addr(ALICE)],
          map({ amount: i128(25n), nonce: u64(42n) })
        ),
        TREASURY,
        TOKENS
      )
    ).toEqual({
      type: 'transfer_paid',
      asset: USDC,
      destination: ALICE,
      amount: 25n,
      nonce: 42n,
    })
    expect(
      factOfEvent(
        event(
          TREASURY.smartAccount,
          [sym('splt_ok'), addr(USDC)],
          map({ recipient_count: u32(2), nonce: u64(7n) })
        ),
        TREASURY,
        TOKENS
      )
    ).toEqual({
      type: 'split_paid',
      asset: USDC,
      recipientCount: 2,
      nonce: 7n,
      // The key of the row kept when the split's terms cannot be read.
      eventId: expect.stringMatching(new RegExp(`^${TX}:0:\\d+$`)),
    })
    expect(
      factOfEvent(
        event(
          TREASURY.smartAccount,
          [sym('auto_ok'), bytes(INTENT)],
          map({
            child_sequence: u32(3),
            asset: addr(USDC),
            destination: addr(ALICE),
            amount: i128(35n),
          })
        ),
        TREASURY,
        TOKENS
      )
    ).toEqual({
      type: 'child_paid',
      intentId: INTENT,
      childSequence: 3,
      asset: USDC,
      destination: ALICE,
      amount: 35n,
    })
  })

  it('reads the registry creation event', () => {
    expect(
      factOfEvent(
        event(TREASURY.intentRegistry, [sym('intent'), bytes(INTENT)]),
        TREASURY,
        TOKENS
      )
    ).toEqual({ type: 'intent_created', intentId: INTENT })
  })

  it('reads OpenZeppelin pause events of the smart account', () => {
    expect(
      factOfEvent(
        event(TREASURY.smartAccount, [sym('paused')]),
        TREASURY,
        TOKENS
      )
    ).toMatchObject({ action: 'paused' })
  })

  it('reads a guardian added with the ledger it activates at', () => {
    expect(
      factOfEvent(
        event(
          TREASURY.recoveryManager,
          [sym('guard'), addr(BOB)],
          map({ activates_at: u32(700) })
        ),
        TREASURY,
        TOKENS
      )
    ).toMatchObject({
      type: 'change',
      action: 'guardian_added',
      counterparty: BOB,
      effectiveLedger: 700,
      detail: null,
    })
  })

  it('reads a recipient removed from the allow-list', () => {
    expect(
      factOfEvent(
        event(
          TREASURY.policyEngine,
          [sym('rcpt'), addr(ALICE)],
          map({ allowed: xdr.ScVal.scvBool(false) })
        ),
        TREASURY,
        TOKENS
      )
    ).toMatchObject({ action: 'recipient_disallowed', counterparty: ALICE })
  })

  it('ignores the policy check every payment emits', () => {
    expect(
      factOfEvent(
        event(TREASURY.policyEngine, [sym('pol_ok'), sym('transfer')]),
        TREASURY,
        TOKENS
      )
    ).toBeNull()
  })
})

describe('factsOfTransaction', () => {
  it('names an added signer from the registration the same call emitted', () => {
    const delegated = xdr.ScVal.scvVec([sym('Delegated'), addr(BOB)])
    const facts = factsOfTransaction(
      [
        event(
          TREASURY.smartAccount,
          [sym('signer_registered'), u32(4)],
          map({ signer: delegated })
        ),
        event(
          TREASURY.smartAccount,
          [sym('signer_added'), u32(0)],
          map({ signer_id: u32(4) })
        ),
      ],
      TREASURY,
      TOKENS
    )
    expect(facts).toMatchObject([
      {
        type: 'change',
        action: 'signer_added',
        counterparty: BOB,
        effectiveLedger: null,
        detail: 'rule 0, signer 4',
      },
    ])
  })

  it('sums the deposits of one asset', () => {
    const transferIn = (amount: bigint, asset = USDC) =>
      event(
        asset,
        [sym('transfer'), addr(ALICE), addr(TREASURY.smartAccount), sym('x')],
        i128(amount)
      )
    const facts = factsOfTransaction(
      [transferIn(2n), transferIn(3n), transferIn(7n, XLM)],
      TREASURY,
      TOKENS
    )
    expect(facts).toEqual([
      { type: 'deposit', asset: USDC, from: ALICE, amount: 5n },
      { type: 'deposit', asset: XLM, from: ALICE, amount: 7n },
    ])
  })

  it('keeps every change, even two of one kind in one call', () => {
    const guardianAdded = (guardian: string) =>
      event(
        TREASURY.recoveryManager,
        [sym('guard'), addr(guardian)],
        map({ activates_at: u32(700) })
      )
    const first = guardianAdded(ALICE)
    const second = guardianAdded(BOB)
    const facts = factsOfTransaction([first, second], TREASURY, TOKENS)
    expect(facts).toEqual([
      expect.objectContaining({
        action: 'guardian_added',
        counterparty: ALICE,
        eventId: first.eventId,
      }),
      expect.objectContaining({
        action: 'guardian_added',
        counterparty: BOB,
        eventId: second.eventId,
      }),
    ])
  })

  it('names each of two signers added in one call', () => {
    const delegated = (address: string) =>
      xdr.ScVal.scvVec([sym('Delegated'), addr(address)])
    const facts = factsOfTransaction(
      [
        event(
          TREASURY.smartAccount,
          [sym('signer_registered'), u32(4)],
          map({ signer: delegated(ALICE) })
        ),
        event(
          TREASURY.smartAccount,
          [sym('signer_registered'), u32(5)],
          map({ signer: delegated(BOB) })
        ),
        event(
          TREASURY.smartAccount,
          [sym('signer_added'), u32(0)],
          map({ signer_id: u32(4) })
        ),
        event(
          TREASURY.smartAccount,
          [sym('signer_added'), u32(0)],
          map({ signer_id: u32(5) })
        ),
      ],
      TREASURY,
      TOKENS
    )
    expect(
      facts.map((fact) => fact.type === 'change' && fact.counterparty)
    ).toEqual([ALICE, BOB])
  })
})
