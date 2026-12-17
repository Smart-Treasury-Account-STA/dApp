import { zodResolver } from '@hookform/resolvers/zod'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import {
  STEP_FIELDS,
  createTreasurySchema,
  makeCreateTreasurySchema,
} from './form'

const OWNER = Keypair.random().publicKey()
const G1 = Keypair.random().publicKey()
const G2 = Keypair.random().publicKey()
const C1 = StrKey.encodeContract(Buffer.alloc(32, 7))

const schema = makeCreateTreasurySchema(OWNER)
const g = (name: string, address: string) => ({ name, address })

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
  })

  it('is accepted by the react-hook-form zod resolver', async () => {
    const resolver = zodResolver(schema)
    const ok = await resolver(
      { name: 'Acme', guardians: [g('Ann', G1)] },
      undefined,
      { fields: {}, shouldUseNativeValidation: false }
    )
    expect(ok.errors).toEqual({})
    expect(ok.values).toEqual({ name: 'Acme', guardians: [g('Ann', G1)] })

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
