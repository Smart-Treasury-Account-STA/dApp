import type { ReactNode } from 'react'

/**
 * The site's home page: the landing at the root of the origin.
 *
 * On smarttreasury.io hosts the marketing site owns `/` and proxies `/app`
 * to this app, so `/` is the landing. On this app's own vercel.app host `/`
 * redirects back to `/app` (`next.config.ts`), so the link is never dead.
 */
export const SITE_HOME_HREF = '/'

/**
 * The documentation's home, which the marketing site proxies under `/docs`
 * on the same origin (ADR 0004). Link to it with a plain anchor too.
 */
export const DOCS_HOME_HREF = '/docs/'

/**
 * The STA logos link here. A plain anchor, not `next/link`, which would
 * prefix the `/app` base path and land back in the app.
 */
export function SiteHomeLink({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <a
      aria-label="Smart Treasury Account home"
      className={className}
      href={SITE_HOME_HREF}
    >
      {children}
    </a>
  )
}
