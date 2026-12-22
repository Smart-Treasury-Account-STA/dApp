import { treasuryHref } from '@/lib/shell'

/**
 * A link that opens Members with an Add window already open:
 * `?add=guardian` (the Security banner "Add guardians") or
 * `?add=beneficiary` (the payment picker's "Add a new beneficiary").
 *
 * The window opens once, when the viewer may use it, and the parameter is
 * then removed with `router.replace`, so a refresh or Back does not open it
 * again. Signers have no such link, so no request names them.
 */
export type AddRequest = 'guardian' | 'beneficiary'

const ADD_PARAM = 'add'

const REQUESTS: readonly AddRequest[] = ['guardian', 'beneficiary']

/** The Add window the URL asks for, or null. Exact values only. */
export function parseAddRequest(value: string | null): AddRequest | null {
  return REQUESTS.find((request) => request === value) ?? null
}

/** Members of `smartAccountId`, opening the Add window for `request`. */
export function membersAddHref(
  smartAccountId: string,
  request: AddRequest
): string {
  const query = new URLSearchParams({ [ADD_PARAM]: request })
  return `${treasuryHref(smartAccountId, 'members')}?${query.toString()}`
}

/** The same page without the request, every other parameter kept. */
export function withoutAddRequest(
  pathname: string,
  params: { toString: () => string }
): string {
  const rest = new URLSearchParams(params.toString())
  rest.delete(ADD_PARAM)
  const query = rest.toString()
  return query ? `${pathname}?${query}` : pathname
}

/**
 * Whether a requested Add window can open now (`open`), may still open once
 * the page knows more (`wait`), or never will for this viewer (`closed`).
 *
 * For the windows only the treasury creator uses, guardians and
 * beneficiaries: the same gate as their Add button. Before a wallet is
 * connected and before the creator signs in, the request waits, so signing
 * in from the card then opens the window. `ready` is the card's own
 * condition: its reads loaded and the button enabled.
 */
export type AddGate = 'open' | 'wait' | 'closed'

export function creatorAddGate({
  access,
  sessionActive,
  ready,
}: {
  access: 'connect' | 'creator' | 'read-only'
  sessionActive: boolean
  ready: 'yes' | 'loading' | 'no'
}): AddGate {
  if (access === 'read-only') return 'closed'
  if (access === 'connect' || !sessionActive) return 'wait'
  if (ready === 'yes') return 'open'
  return ready === 'loading' ? 'wait' : 'closed'
}

/**
 * What to do with a request on this render. `consumed` marks one already
 * opened or dropped: its parameter stays in the URL until `router.replace`
 * lands, and closing the window meanwhile must not open it again.
 */
export function addRequestStep({
  requested,
  consumed,
  gate,
}: {
  requested: boolean
  consumed: boolean
  gate: AddGate
}): 'idle' | 'wait' | 'open' | 'drop' {
  if (!requested || consumed) return 'idle'
  if (gate === 'open') return 'open'
  return gate === 'wait' ? 'wait' : 'drop'
}
