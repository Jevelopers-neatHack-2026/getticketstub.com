/** The one public origin (www redirects here, see next.config.ts). Preview copies point search engines at it too. */
export const SITE_ORIGIN = "https://getticketstub.com";

/** Public pages worth finding in search. Device-local, link-holder, account and review pages stay out. */
export const PUBLIC_PATHS = ["/", "/make", "/search", "/organizer", "/help", "/privacy", "/terms"] as const;

/** The absolute address search engines should keep for a public page, without its query. */
export const canonical = (path: (typeof PUBLIC_PATHS)[number]) => ({ canonical: `${SITE_ORIGIN}${path === "/" ? "" : path}` });
