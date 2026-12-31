/**
 * The company's public client hub sign-in page and the prompt shown for an expired portal link.
 * See docs/features/client-hub-sign-in.md.
 */
export type SignInPage = { companyName: string; hasLogo: boolean; brandColor: string | null };

export const signInPath = (key: string) => `/client-hub/${encodeURIComponent(key)}`;

/** The sign-in page key that the refusal of an expired or replaced portal link carries; an unknown link has none. */
export function expiredLinkKey(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const { status, body } = error as { status?: unknown; body?: unknown };
  if (status !== 401 || !body || typeof body !== 'object') return null;
  const { code, signIn } = body as { code?: unknown; signIn?: unknown };
  return code === 'PORTAL_LINK_EXPIRED' && typeof signIn === 'string' && /^[0-9a-f]{32}$/.test(signIn) ? signIn : null;
}

/** The access code in the address of a private portal link ("#token=..."), or null. */
export const portalLinkCode = (hash: string) => new URLSearchParams(hash.replace(/^#/, '')).get('token') || null;

/**
 * Another portal link opened in the same tab changes only the end of the address, and the browser keeps the page. It
 * has to start again, so that nothing of the link before stays on the screen. Returns how to stop watching.
 */
export function onNextPortalLink(page: Window, open: () => void) {
  const changed = () => {
    if (portalLinkCode(page.location.hash)) open();
  };
  page.addEventListener('hashchange', changed);
  return () => page.removeEventListener('hashchange', changed);
}

/** A quick check before sending; the API decides. */
export function emailProblem(value: string) {
  const email = value.trim();
  if (!email) return 'Enter your email address.';
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Enter a valid email address.';
  return '';
}
