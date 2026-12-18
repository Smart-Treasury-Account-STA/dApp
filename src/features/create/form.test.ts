import { zodResolver } from '@hookform/resolvers/zod'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { createFormControl } from 'react-hook-form'
import { describe, expect, it } from 'vitest'

import { supportedTokens } from '@/lib/tokens'

import {
  type CreateTreasuryForm,
  type CreateTreasuryFormInput,
  STEP_FIELDS,
  createTreasurySchema,
  limitProblem,
  makeCreateTreasurySchema,
} from './form'

const OWNER = Keypair.random().publicKey()
const G1 = Keypair.random().publicKey()
const G2 = Keypair.random().publicKey()
const C1 = StrKey.encodeContract(Buffer.alloc(32, 7))

const schema = makeCreateTreasurySchema(OWNER)
const g = (name: string, address: string) => ({ name, address })
const [USDC, XLM] = supportedTokens().map((token) => token.contractId)
const limit = (asset: string, maxSingleTransfer: string) => ({
  asset,
  maxSingleTransfer,
})
const I128_MAX = (1n << 127n) - 1n

function issues(input: unknown) {
  const r = schema.safeParse(input)
  return r.success ? [] : r.error.issues
}

describe('createTreasurySchema', () => {
  it('accepts a name with no guardians', () => {
    expect(
      schema.safeParse({ name: 'Acme Payroll', guardians: [] }).success
    ).toBe(true)
  })

  it('trims the name', () => {
    const r = schema.safeParse({ name: '  Acme  ', guardians: [] })
    expect(r.success && r.data.name).toBe('Acme')
  })

  it('rejects an empty or over-long name with the shared message', () => {
    for (const name of ['', '   ', 'x'.repeat(65)]) {
      const i = issues({ name, guardians: [] })
      expect(i).toHaveLength(1)
      expect(i[0].path).toEqual(['name'])
      expect(i[0].message).toBe('Name must be 1 to 64 characters.')
    }
  })

  it('accepts G and C guardians', () => {
    expect(
      schema.safeParse({
        name: 'A',
        guardians: [g('Ann', G1), g('Vault', C1)],
      }).success
    ).toBe(true)
  })

  it('trims the row address, so a pasted space is not an invalid address', () => {
    const r = schema.safeParse({
      name: 'A',
      guardians: [g('Ann', `  ${G1}\n`)],
    })
    expect(r.success && r.data.guardians[0].address).toBe(G1)
    // The trimmed value is what duplicates are compared on.
    const dup = issues({
      name: 'A',
      guardians: [g('A', G1), g('B', ` ${G1} `)],
    })
    expect(dup[0].message).toBe('This address is already in the list.')
  })

  it('rejects a lower-case strkey on the row address', () => {
    const i = issues({ name: 'A', guardians: [g('Ann', G1.toLowerCase())] })
    expect(i).toHaveLength(1)
    expect(i[0].path).toEqual(['guardians', 0, 'address'])
    expect(i[0].message).toBe('Enter a valid Stellar address (G… or C…).')
  })

  it('rejects a guardian row name that is blank or too long', () => {
    for (const name of ['  ', 'x'.repeat(65)]) {
      const i = issues({ name: 'A', guardians: [g(name, G1)] })
      expect(i).toHaveLength(1)
      expect(i[0].path).toEqual(['guardians', 0, 'name'])
      expect(i[0].message).toBe('Name must be 1 to 64 characters.')
    }
  })

  it('flags the later duplicate only', () => {
    const i = issues({
      name: 'A',
      guardians: [g('Ann', G1), g('Bob', G2), g('Ann again', G1)],
    })
    expect(i).toHaveLength(1)
    expect(i[0].path).toEqual(['guardians', 2, 'address'])
    expect(i[0].message).toBe('This address is already in the list.')
  })

  it("rejects the owner's own address", () => {
    const i = issues({ name: 'A', guardians: [g('Me', OWNER)] })
    expect(i).toHaveLength(1)
    expect(i[0].path).toEqual(['guardians', 0, 'address'])
    expect(i[0].message).toBe("Your own wallet can't be its guardian.")
  })

  it('rejects four guardians on the array path', () => {
    const four = [G1, G2, Keypair.random().publicKey(), C1].map((a, n) =>
      g(`G${n}`, a)
    )
    const i = issues({ name: 'A', guardians: four })
    expect(i).toHaveLength(1)
    expect(i[0].path).toEqual(['guardians'])
  })

  it('the owner-free base accepts the owner as a guardian', () => {
    expect(
      createTreasurySchema.safeParse({ name: 'A', guardians: [g('Me', OWNER)] })
        .success
    ).toBe(true)
  })

  it('STEP_FIELDS maps each step to its fields', () => {
    expect(STEP_FIELDS.name).toEqual(['name'])
    expect(STEP_FIELDS.guardians).toEqual(['guardians'])
    expect(STEP_FIELDS.limits).toEqual(['limits'])
  })

  it('is accepted by the react-hook-form zod resolver', async () => {
    const resolver = zodResolver(schema)
    const ok = await resolver(
      { name: 'Acme', guardians: [g('Ann', G1)] },
      undefined,
      { fields: {}, shouldUseNativeValidation: false }
    )
    expect(ok.errors).toEqual({})
    expect(ok.values).toEqual({
      name: 'Acme',
      guardians: [g('Ann', G1)],
      limits: [],
    })

    const bad = await resolver(
      { name: '', guardians: [g('Me', OWNER)] },
      undefined,
      { fields: {}, shouldUseNativeValidation: false }
    )
    expect(bad.errors.name?.message).toBe('Name must be 1 to 64 characters.')
    expect(bad.errors.guardians?.[0]?.address?.message).toBe(
      "Your own wallet can't be its guardian."
    )
  })
})

describe('payment limits', () => {
  const withLimits = (limits: unknown) => ({
    name: 'A',
    guardians: [],
    limits,
  })

  it('reads a form without limits as no limits', () => {
    const r = schema.safeParse({ name: 'A', guardians: [] })
    expect(r.success && r.data.limits).toEqual([])
  })

  it('accepts one limit per supported token, in base units', () => {
    const limits = [limit(USDC, '5000000000'), limit(XLM, '1')]
    const r = schema.safeParse(withLimits(limits))
    expect(r.success && r.data.limits).toEqual(limits)
  })

  it('rejects a token the app does not support', () => {
    const i = issues(withLimits([limit(C1, '10')]))
    expect(i).toHaveLength(1)
    expect(i[0].path).toEqual(['limits', 0, 'asset'])
    expect(i[0].message).toBe('This token is not supported.')
  })

  it('flags the later row of a token listed twice', () => {
    const i = issues(withLimits([limit(USDC, '10'), limit(USDC, '20')]))
    expect(i).toHaveLength(1)
    expect(i[0].path).toEqual(['limits', 1, 'asset'])
    expect(i[0].message).toBe('This token already has a limit.')
  })

  it('rejects a limit of zero', () => {
    const i = issues(withLimits([limit(USDC, '0')]))
    expect(i).toHaveLength(1)
    expect(i[0].path).toEqual(['limits', 0, 'maxSingleTransfer'])
    expect(i[0].message).toBe('The limit must be more than 0.')
  })

  it('rejects anything but plain digits of base units', () => {
    for (const value of ['', ' ', '-5', '1.5', '0x10', ' 5 ', '1e3']) {
      const i = issues(withLimits([limit(USDC, value)]))
      expect(i).toHaveLength(1)
      expect(i[0].path).toEqual(['limits', 0, 'maxSingleTransfer'])
      expect(i[0].message).toBe('Enter a limit.')
    }
  })

  it('accepts the largest amount a contract can hold and rejects one more', () => {
    expect(
      schema.safeParse(withLimits([limit(USDC, I128_MAX.toString())])).success
    ).toBe(true)
    const i = issues(withLimits([limit(USDC, (I128_MAX + 1n).toString())]))
    expect(i).toHaveLength(1)
    expect(i[0].path).toEqual(['limits', 0, 'maxSingleTransfer'])
    expect(i[0].message).toBe('This limit is too large.')
  })

  it('limitProblem gives the same answers for one amount', () => {
    expect(limitProblem('1')).toBeNull()
    expect(limitProblem('0')).toBe('The limit must be more than 0.')
    expect(limitProblem('')).toBe('Enter a limit.')
  })
})

// The limits step never registers a field: it writes `limits` with setValue
// and the wizard reads and validates it. This pins that those three agree.
describe('limits written with setValue, as the limits step does', () => {
  // A subscription marks the control mounted, as `useForm` does on screen;
  // until then getValues answers with the default values.
  const control = () => {
    const form = createFormControl<
      CreateTreasuryFormInput,
      unknown,
      CreateTreasuryForm
    >({
      resolver: zodResolver(schema),
      defaultValues: { name: 'Acme', guardians: [], limits: [] },
    })
    form.subscribe({ formState: { values: true }, callback: () => undefined })
    return form
  }

  it('are what getValues returns and pass trigger when valid', async () => {
    const form = control()
    form.setValue('limits', [limit(USDC, '5000000000')], { shouldDirty: true })
    expect(form.getValues().limits).toEqual([limit(USDC, '5000000000')])
    expect(await form.trigger(STEP_FIELDS.limits)).toBe(true)
  })

  it('fail trigger on a limit of zero', async () => {
    const form = control()
    form.setValue('limits', [limit(USDC, '0')], { shouldDirty: true })
    expect(await form.trigger(STEP_FIELDS.limits)).toBe(false)
  })

  it('do not fail trigger for an invalid guardian row left behind a skip', async () => {
    const form = control()
    form.setValue('guardians', [g('', 'nope')])
    form.setValue('limits', [limit(XLM, '1')])
    expect(await form.trigger(STEP_FIELDS.limits)).toBe(true)
  })
})
