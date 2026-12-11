/** What `next dev` serves on when nothing says otherwise. */
const DEVELOPMENT_HOST = 'localhost:3000'

/** A bare host, optionally with a port: what the sign-in message can carry. */
const HOST_PATTERN = /^[a-z0-9.-]+(:\d+)?$/

/**
 * The host the sign-in message names, and the only one a session accepts:
 * the first entry of `AUTH_ALLOWED_HOSTS` (server-only, comma separated).
 *
 * Configuration, never the request. In production the request reaches this
 * deployment through the marketing proxy, under a host nobody sees, and a
 * caller relaying a victim's sign-in shapes the URL and forwarding headers a
 * handler is given. Taken from there, the host would say whatever the relay
 * wanted and the check on the way back would compare it with itself.
 *
 * Only the first entry is used today. The rest list the other hosts this
 * deployment answers on (the proxy target, say); nothing enforces them.
 *
 * Returns null when there is no usable host: unset or empty in production,
 * where no fallback would be right, or any first entry that is not a bare
 * `host[:port]` -- a URL or a path would be issued fine and then fail every
 * sign-in on the way back. Outside production an unset value means the dev
 * server.
 */
export function readSignInHost(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const [first] = (env.AUTH_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean)

  if (first === undefined) {
    return env.NODE_ENV === 'production' ? null : DEVELOPMENT_HOST
  }
  return HOST_PATTERN.test(first) ? first : null
}
