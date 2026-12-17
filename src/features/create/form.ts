import * as z from 'zod'

import { DISPLAY_NAME_MAX, isContactAddress } from '@/lib/contactFields'

/**
 * Form model of the create-treasury wizard (react-hook-form + zodResolver).
 * Pure and framework-free. The name bounds and the strkey check come from
 * `@/lib/contactFields`, so the browser and the details API apply the same
 * rules.
 */

/** At most this many guardians can be named while creating a treasury. */
export const MAX_GUARDIANS = 3

const NAME_MESSAGE = `Name must be 1 to ${DISPLAY_NAME_MAX} characters.`

/** Trimmed 1 to 64 characters, the bounds `normalizeDisplayName` enforces. */
const displayName = z
  .string()
  .trim()
  .min(1, NAME_MESSAGE)
  .max(DISPLAY_NAME_MAX, NAME_MESSAGE)

export const guardianRow = z.object({
  name: displayName,
  address: z
    .string()
    .trim()
    .refine(isContactAddress, 'Enter a valid Stellar address (G… or C…).'),
})

/**
 * Owner-free base. A stored draft is re-validated with this one, since the
 * connected wallet may have changed since it was saved. A duplicate is
 * reported on the later row so the first occurrence stays valid.
 */
export const createTreasurySchema = z
  .object({
    name: displayName,
    guardians: z
      .array(guardianRow)
      .max(MAX_GUARDIANS, `Add at most ${MAX_GUARDIANS} guardians.`),
  })
  .superRefine((form, ctx) => {
    const seen = new Set<string>()
    form.guardians.forEach((guardian, i) => {
      if (seen.has(guardian.address)) {
        ctx.addIssue({
          code: 'custom',
          message: 'This address is already in the list.',
          path: ['guardians', i, 'address'],
        })
      }
      seen.add(guardian.address)
    })
  })

export type CreateTreasuryForm = z.infer<typeof createTreasurySchema>

/**
 * The base plus a refusal of the owner's own wallet as a guardian (a guardian
 * is someone else who can recover the treasury).
 */
export function makeCreateTreasurySchema(ownerAddress: string) {
  return createTreasurySchema.superRefine((form, ctx) => {
    form.guardians.forEach((guardian, i) => {
      if (guardian.address === ownerAddress) {
        ctx.addIssue({
          code: 'custom',
          message: "Your own wallet can't be its guardian.",
          path: ['guardians', i, 'address'],
        })
      }
    })
  })
}

/** Fields to `trigger()` before leaving each input step. */
export const STEP_FIELDS: Record<
  'name' | 'guardians',
  ReadonlyArray<'name' | 'guardians'>
> = {
  name: ['name'],
  guardians: ['guardians'],
}
