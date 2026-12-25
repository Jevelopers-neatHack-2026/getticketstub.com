# Showpass Offline Fixtures (`#189`)

All fixtures in this directory are **synthetic** HTML documents modeled on the verified Showpass (`showpass.com`) page structure documented in `#189` (Organization-only JSON-LD + embedded page data with `addressLocality`, `addressCountry`, `timezone`, and UTC timestamps; and the `"Create Amazing Experiences"` home page):

- `calgary-event.synthetic.html`: Calgary event (`America/Edmonton`, `addressCountry: "CAN"`) with a UTC `Z` timestamp crossing midnight (`2026-10-16T02:00:00Z` -> `2026-10-15` local date).
- `us-event.synthetic.html`: US event (`Seattle`, `America/Los_Angeles`, `addressCountry: "US"`) with a UTC `Z` timestamp crossing midnight (`2026-11-08T03:30:00Z` -> `2026-11-07` local date).
- `dateless-title.synthetic.html`: Showpass event page carrying only `og:title` / `<title>` with no embedded date or Event JSON-LD, verifying low-confidence title fallback and that no date is invented.
- `home.synthetic.html`: Showpass home page (`"Create Amazing Experiences | Showpass"`), verifying it never yields a stub.

Live verification in Preview live mode with owner authorization remains pending before closing `#189`.
