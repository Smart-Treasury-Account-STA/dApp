import { xdr } from '@stellar/stellar-sdk'
import { describe, expect, it, vi } from 'vitest'

// stellarClient reads the deployment's configuration at module scope. The
// helper under test never touches it, so a stand-in is enough to import the
// module without a configured environment.
vi.mock('@/config', () => ({
  STELLAR_CONFIG: {
    rpcUrl: 'https://rpc.invalid',
    networkPassphrase: 'Test SDF Network ; September 2015',
    contracts: {},
  },
  NETWORK: { id: 'testnet', name: 'testnet', label: 'Stellar testnet' },
  toNetworkConfig: () => ({}),
}))

const server = vi.hoisted(() => ({
  getLedgerEntries: vi.fn(),
  sendTransaction: vi.fn(),
}))
vi.mock('sta-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('sta-sdk')>()),
  serverFor: () => server,
}))

const {
  SubmissionRejectedError,
  describeSubmissionRejection,
  loadAssetRule,
  submitSignedTransaction,
} = await import('@/lib/stellarClient')
const { assetRuleLedgerKey } = await import('@/lib/assetRule')

function rejection(result: xdr.TransactionResultResult) {
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString('100'),
    result,
    ext: new xdr.TransactionResultExt(0),
  })
}

describe('describeSubmissionRejection', () => {
  it('names the result code the network rejected the transaction with', () => {
    expect(
      describeSubmissionRejection(
        rejection(xdr.TransactionResultResult.txBadAuth())
      )
    ).toBe('txBadAuth')
  })

  it('tells the fee case apart from the balance case', () => {
    // These two are the pair that "Submission failed: ERROR" used to hide,
    // and they call for opposite responses: raise the fee, or fund the
    // account.
    expect(
      describeSubmissionRejection(
        rejection(xdr.TransactionResultResult.txInsufficientFee())
      )
    ).toBe('txInsufficientFee')
    expect(
      describeSubmissionRejection(
        rejection(xdr.TransactionResultResult.txInsufficientBalance())
      )
    ).toBe('txInsufficientBalance')
  })

  it('reads a result that arrived as base64, the way the RPC sends it', () => {
    const encoded = rejection(
      xdr.TransactionResultResult.txSorobanInvalid()
    ).toXDR('base64')

    expect(
      describeSubmissionRejection(
        xdr.TransactionResult.fromXDR(encoded, 'base64')
      )
    ).toBe('txSorobanInvalid')
  })

  it('says the code is missing rather than inventing one', () => {
    // The RPC schema marks errorResult optional, and a server with
    // diagnostics disabled can answer ERROR without it.
    expect(describeSubmissionRejection(undefined)).toBe(
      'ERROR (the RPC gave no result code)'
    )
  })
})

describe('loadAssetRule', () => {
  const POLICY_ENGINE =
    'CCOP7NRMST5K6TL7FBDMX25LDEPW3DSFBOGBIKVFIDNAAZY7GBMVP3M4'
  const ASSET = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'

  it("asks the ledger for the asset's rule entry and decodes it", async () => {
    const key = assetRuleLedgerKey(POLICY_ENGINE, ASSET)
    const val = xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: new xdr.ExtensionPoint(0),
        contract: key.contractData().contract(),
        key: key.contractData().key(),
        durability: xdr.ContractDataDurability.persistent(),
        val: xdr.ScVal.scvMap([
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvSymbol('enabled'),
            val: xdr.ScVal.scvBool(true),
          }),
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvSymbol('max_single_transfer'),
            val: xdr.ScVal.scvI128(
              new xdr.Int128Parts({
                hi: xdr.Int64.fromString('0'),
                lo: xdr.Uint64.fromString('10000000'),
              })
            ),
          }),
        ]),
      })
    )
    server.getLedgerEntries.mockResolvedValueOnce({
      entries: [{ key, val }],
      latestLedger: 1,
    })

    await expect(loadAssetRule(POLICY_ENGINE, ASSET)).resolves.toEqual({
      enabled: true,
      maxSingleTransfer: 10_000_000n,
    })
    const [requested] = server.getLedgerEntries.mock.calls[0]
    expect(requested.toXDR('base64')).toBe(key.toXDR('base64'))
  })

  it('reads an absent entry as no rule', async () => {
    server.getLedgerEntries.mockResolvedValueOnce({
      entries: [],
      latestLedger: 1,
    })

    await expect(loadAssetRule(POLICY_ENGINE, ASSET)).resolves.toBeNull()
  })
})

describe('submitSignedTransaction', () => {
  const signedTx = {} as never

  it.each(['ERROR', 'TRY_AGAIN_LATER'])(
    'throws SubmissionRejectedError when the RPC answers %s',
    async (status) => {
      server.sendTransaction.mockResolvedValue({ status })

      await expect(submitSignedTransaction(signedTx)).rejects.toBeInstanceOf(
        SubmissionRejectedError
      )
    }
  )

  it('keeps DUPLICATE a plain error: the transaction may well land', async () => {
    server.sendTransaction.mockResolvedValue({ status: 'DUPLICATE' })

    const failure = await submitSignedTransaction(signedTx).catch(
      (error: unknown) => error
    )

    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toBeInstanceOf(SubmissionRejectedError)
  })
})
