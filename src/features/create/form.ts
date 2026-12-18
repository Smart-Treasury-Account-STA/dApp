import type { UseFormReturn } from 'react-hook-form'
import * as z from 'zod'

import { validateAssetRuleDraft } from '@/features/treasury/writeDrafts'
import { DISPLAY_NAME_MAX, isContactAddress } from '@/lib/contactFields'
import { errorMessage } from '@/lib/errorMessage'
import { MAX_GUARDIANS } from '@/lib/guardians'
import { supportedTokens } from '@/lib/tokens'

/**
 * Form model of the create-treasury wizard (react-hook-form + zodResolver).
 * Pure and framework-free (react-hook-form is imported for a type only). The
 * name bounds and the strkey check come from `@/lib/contactFields`, so the
 * browser and the details API apply the same rules.
 */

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

/** The largest amount a contract's `i128` holds. */
const I128_MAX = (1n << 127n) - 1n

/**
 * Why `maxSingleTransfer` cannot be a payment limit, or null when it can. A
 * limit is a positive whole number of the token's base units, as the amount
 * field writes it.
 */
export function limitProblem(maxSingleTransfer: string): string | null {
  // Plain digits only: BigInt would also read "0x10" and " 5 ".
  if (!/^\d+$/.test(maxSingleTransfer)) return 'Enter a limit.'
  const units = BigInt(maxSingleTransfer)
  if (units > I128_MAX) return 'This limit is too large.'
  // policy_engine::set_asset_rule refuses an enabled rule with a zero cap.
  if (units === 0n) return 'The limit must be more than 0.'
  return null
}

/**
 * One token's limit per payment. The asset must be a token the app supports,
 * and the cap passes what `set_asset_rule` is checked with before signing.
 */
export const limitRow = z
  .object({ asset: z.string(), maxSingleTransfer: z.string() })
  .superRefine((row, ctx) => {
    if (!supportedTokens().some((token) => token.contractId === row.asset)) {
      ctx.addIssue({
        code: 'custom',
        message: 'This token is not supported.',
        path: ['asset'],
      })
      return
    }
    let message = limitProblem(row.maxSingleTransfer)
    if (message === null) {
      // The check the Security page runs before it signs the same write.
      try {
        validateAssetRuleDraft({ ...row, enabled: true })
      } catch (error) {
        message = errorMessage(error)
      }
    }
    if (message !== null) {
      ctx.addIssue({
        code: 'custom',
        message,
        path: ['maxSingleTransfer'],
      })
    }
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
    // Only the tokens that get a limit; a token left out stays not enabled.
    // A draft stored before limits existed has no such field: none.
    limits: z.array(limitRow).default([]),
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
    const assets = new Set<string>()
    form.limits.forEach((limit, i) => {
      if (assets.has(limit.asset)) {
        ctx.addIssue({
          code: 'custom',
          message: 'This token already has a limit.',
          path: ['limits', i, 'asset'],
        })
      }
      assets.add(limit.asset)
    })
  })

/** The parsed form: what is stored, reviewed and signed. */
export type CreateTreasuryForm = z.infer<typeof createTreasurySchema>

/** What the fields hold before parsing: `limits` may be absent. */
export type CreateTreasuryFormInput = z.input<typeof createTreasurySchema>

/** The wizard's form handle, as its steps receive it. */
export type CreateFormApi = UseFormReturn<
  CreateTreasuryFormInput,
  unknown,
  CreateTreasuryForm
>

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
  'name' | 'guardians' | 'limits',
  ReadonlyArray<'name' | 'guardians' | 'limits'>
> = {
  name: ['name'],
  guardians: ['guardians'],
  limits: ['limits'],
}
