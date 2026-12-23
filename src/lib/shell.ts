import { shortAddress } from '@/lib/display'
import type { ContextRule } from '@/types'

/**
 * Routing, theme and naming rules for the new shell (sign in, My
 * treasuries, the per-treasury sidebar). Pure, so the active nav item, the
 * theme switcher's state and the roles shown can be checked without
 * rendering.
 */

/** The per-treasury pages, as the sidebar and the breadcrumbs name them. */
export type TreasuryPage = 'overview' | 'payments' | 'members' | 'security'

export const TREASURY_PAGE_LABEL: Record<TreasuryPage, string> = {
  overview: 'Overview',
  payments: 'Payments',
  members: 'Members',
  security: 'Security',
}

const SUB_PAGES: ReadonlySet<string> = new Set([
  'payments',
  'members',
  'security',
])

/** The pages below Overview: the sidebar keeps Overview active, the
 * breadcrumb adds the page (`… / Overview / Upcoming payments`). */
export type OverviewSubPage = 'upcoming' | 'activity'

export const OVERVIEW_SUBPAGE_LABEL: Record<OverviewSubPage, string> = {
  upcoming: 'Upcoming payments',
  activity: 'Activity',
}

const OVERVIEW_SUBPAGES: readonly OverviewSubPage[] = ['upcoming', 'activity']

function treasurySection(pathname: string | null) {
  if (!pathname) return null
  const segments = pathname.split('/').filter(Boolean)
  if (segments[0] !== 'treasuries' || segments.length < 2) return null
  return { section: segments[2] }
}

/** Which page below Overview `pathname` shows, or null. */
export function overviewSubPageFromPath(
  pathname: string | null
): OverviewSubPage | null {
  const section = treasurySection(pathname)?.section
  return OVERVIEW_SUBPAGES.find((sub) => sub === section) ?? null
}

/** The route of a page below Overview. */
export function overviewSubPageHref(
  smartAccountId: string,
  sub: OverviewSubPage
) {
  return `/treasuries/${smartAccountId}/${sub}`
}

/**
 * Which treasury page `pathname` shows, or null when it is not one.
 *
 * Takes the pathname as `usePathname()` returns it: without the `/app`
 * base path. The treasury root is Overview, and so are the pages below
 * it (Upcoming, Activity); anything below a section (`/security/…`) still
 * belongs to that section.
 */
export function treasuryPageFromPath(
  pathname: string | null
): TreasuryPage | null {
  const found = treasurySection(pathname)
  if (!found) return null
  const { section } = found
  if (section === undefined || overviewSubPageFromPath(pathname) !== null) {
    return 'overview'
  }
  return SUB_PAGES.has(section) ? (section as TreasuryPage) : null
}

/** The route of one treasury page. */
export function treasuryHref(smartAccountId: string, page: TreasuryPage) {
  const root = `/treasuries/${smartAccountId}`
  return page === 'overview' ? root : `${root}/${page}`
}

export type Theme = 'light' | 'dark'

/**
 * What the theme switcher offers from the theme in force (next-themes'
 * `resolvedTheme`): the other theme, and the label naming that action.
 * Anything but "dark", an unread theme included, counts as light, the
 * default.
 */
export function themeToggle(current: string | undefined): {
  next: Theme
  label: string
} {
  return current === 'dark'
    ? { next: 'light', label: 'Switch to light theme' }
    : { next: 'dark', label: 'Switch to dark theme' }
}

export type MemberRole = 'Owner' | 'Signer' | 'Guardian'

/**
 * The connected wallet's roles on one treasury, in the order the mockups
 * list them. A role is claimed only once its read has answered: an unread
 * rule list or guardian check (`undefined`) adds nothing.
 *
 * - Owner: the wallet is the treasury's registered owner.
 * - Signer: the wallet is a delegated signer on any context rule.
 * - Guardian: the recovery manager says the wallet is a guardian.
 */
export function memberRoles({
  walletAddress,
  ownerAddress,
  rules,
  isGuardian,
}: {
  walletAddress: string | null
  ownerAddress: string | null | undefined
  rules: ContextRule[] | undefined
  isGuardian: boolean | undefined
}): MemberRole[] {
  if (!walletAddress) return []
  const roles: MemberRole[] = []
  if (ownerAddress === walletAddress) roles.push('Owner')
  if (rules?.some((rule) => rule.signerAddresses.includes(walletAddress))) {
    roles.push('Signer')
  }
  if (isGuardian === true) roles.push('Guardian')
  return roles
}

/**
 * A treasury's line in the sidebar switcher, as `Main.dc.html`: its roles,
 * then its status when it is not active ("Signer · Paused"). A status not
 * read yet adds nothing.
 */
export function treasuryAccessLine(
  roles: readonly MemberRole[],
  status: 'Active' | 'Paused' | 'Frozen' | null
): string {
  return [...roles, ...(status && status !== 'Active' ? [status] : [])].join(
    ' · '
  )
}

type ShellRead<T> = {
  status: 'pending' | 'error' | 'success'
  data: T | undefined
}

const ALL_PAGES: readonly TreasuryPage[] = [
  'overview',
  'payments',
  'members',
  'security',
]
const GUARDIAN_PAGES: readonly TreasuryPage[] = ['overview', 'security']

/**
 * The sections a wallet gets in a treasury's sidebar. A wallet that is only
 * a guardian gets Overview and Security, as `SecurityGuardian.dc.html`: it
 * has no say on payments or members. Only once both reads have answered:
 * a rule list or guardian check still pending, or failed, never takes a
 * page away from a signer. The creator keeps every page (Members holds its
 * contacts), and so does a wallet with no role at all.
 */
export function treasuryNavPages({
  walletAddress,
  creatorAddress,
  rules,
  isGuardian,
}: {
  walletAddress: string | null
  creatorAddress: string | null | undefined
  rules: ShellRead<ContextRule[]>
  isGuardian: ShellRead<boolean>
}): readonly TreasuryPage[] {
  if (!walletAddress || walletAddress === creatorAddress) return ALL_PAGES
  if (rules.status !== 'success' || isGuardian.status !== 'success') {
    return ALL_PAGES
  }
  const signs = (rules.data ?? []).some((rule) =>
    rule.signerAddresses.includes(walletAddress)
  )
  return isGuardian.data === true && !signs ? GUARDIAN_PAGES : ALL_PAGES
}

/**
 * The wallets the chooser offers, by the kit id `connectWallet` stores as
 * `walletName`. Keep in step with `walletModules()` in `lib/wallet.ts`,
 * which decides what is offered.
 */
const WALLET_NAMES: ReadonlyArray<readonly [id: string, name: string]> = [
  ['freighter', 'Freighter'],
  ['xbull', 'xBull'],
  ['albedo', 'Albedo'],
  ['lobstr', 'LOBSTR'],
  ['rabet', 'Rabet'],
  ['hana', 'Hana'],
  ['klever', 'Klever'],
]

const GENERIC_WALLET = 'a Stellar wallet'

/** The name to print after "Connected with". */
export function walletDisplayName(walletId: string | null): string {
  if (!walletId || walletId === 'Stellar wallet') return GENERIC_WALLET
  const known = WALLET_NAMES.find(([id]) => id === walletId)
  return known ? known[1] : walletId
}

/** The wallets the chooser offers, in the order it lists them. */
export function offeredWallets(): ReadonlyArray<{ id: string; name: string }> {
  return WALLET_NAMES.map(([id, name]) => ({ id, name }))
}

/** The sign-in page's list of compatible wallets, as one sentence. */
export function offeredWalletsText(): string {
  const names = WALLET_NAMES.map(([, name]) => name)
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * What a treasury is called on screen: its name when one is known, else its
 * short address. Names are off-chain and readable only through the wallet
 * session, so without one the address stands in.
 */
export function treasuryLabel(
  name: string | null | undefined,
  smartAccountId: string
): string {
  return name ? name : shortAddress(smartAccountId)
}

/**
 * Whether a probed relayer session is live for `address`. A session is
 * proof for one address only: another wallet's cookie, or no read yet,
 * counts as no session.
 */
export function sessionActiveFor(
  state: { active: boolean; subject: string | null } | undefined,
  address: string | null
): boolean {
  return Boolean(
    state && address !== null && state.active && state.subject === address
  )
}
