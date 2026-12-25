# Blocked event pages and manual entry

Application scope: getticketstub.com #144. Reviewed 2026-10-21. This is the customer application's support matrix and producer handoff for event-intelligence #7/#9, not a claim that those service contracts have shipped. The service's `ACCESS_RESTRICTED` outcome maps to the application's `access_restricted` error code.

## Runtime behavior

`src/customer/studio/research/access.ts` owns exact provider roots, boundary-aware subdomain matching, the manual fallback descriptor and challenge markers. The registry currently covers AXS, SeatGeek, StubHub, Resident Advisor, EVENTIM, See Tickets, Shotgun, Etix, Tixr and Skiddle. It is for recognition and copy; it does not grant access.

- In live mode, numeric event links on `ra.co`, `www.ra.co`, `residentadvisor.net`, `www.residentadvisor.net`, `de.ra.co` and `ja.ra.co` return a manual fallback without a page request. Other paths on these RA hosts are refused as non-event input. The locale hosts were verified from their official terms pages on 2026-10-21; other unverified RA subdomains are not recognised as RA.
- Other public URLs retain the existing validated, address-pinned fetch path. A response with a known Cloudflare, DataDome, Akamai, AWS WAF or Vercel challenge marker is refused before event extraction, with no retry or alternative transport. Ordinary timeouts and non-challenge errors retain their existing outcomes. A challenge served with HTTP 200 or 202 cannot become a title-only stub.
- A recognised provider is named in the fallback. Unknown blocked hosts use generic copy. Any prefilled event title is only a suggestion derived from an AXS or StubHub URL slug; customers confirm it. RA numeric IDs carry no title suggestion.
- Both the shared landing/`/make` desk and `/new?url=...` render the same form. Event name and a real calendar date are required; venue and city are optional. Limits are 200 characters for name/venue, 100 for city and 8 KiB for the request. Validation runs on both client and server. Credentialed, private or non-HTTP(S) source links still fail the existing intake boundary.
- Submitted facts use `customer` provenance, displayed as **Entered by you**, never `live`. Weather uses the entered city/date and existing Open-Meteo configuration and supported date window. Missing/disabled/failed weather remains pending. No event-page fetch or LLM call occurs when submitting manual details.
- **Open event in your browser** is an optional user-initiated link, not a promise of access. It carries neither referrer access through `window.opener` nor automatic navigation. It may show a challenge in the user's browser too. Query strings and fragments are removed from fallback links and stored manual source references.
- Preview/demo research remains `demo_only` for non-fixture links. A manually submitted event can be built without upstream calls in preview mode; no preview result claims live enrichment.
- Operational telemetry records only the fixed provider ID, `access_restricted`, the manual fallback and counters. It excludes event URLs, page bodies, entered details, query strings and challenge tokens.

## Access assessment and implementation decision

These are bounded technical assessments from official sources checked on 2026-10-21, not legal clearance or confirmation of an account's entitlements. **Decision for this change: fallback only for every provider below; no new API, credential, partnership or contract is activated.** A future adapter needs owner authorization, current provider terms and verified arbitrary-event coverage. Existing provider issues retain that work.

| Provider / tracked issue | Official evidence | Arbitrary public event lookup and decision |
| --- | --- | --- |
| AXS #153 | [Terms URL](https://www.axs.com/terms-of-use) was inaccessible to the research reader; [official purchase agreement](https://www.axs.com/about-purchase-agreement_US_v6.html) discusses automated-software restrictions. | Public arbitrary-event API entitlement not established. Fallback only; no inference of permission from a readable page. |
| SeatGeek #182 | [Platform documentation](https://seatgeek.github.io/) describes event-by-ID lookup; [API terms](https://seatgeek.com/api-terms) require authorized API use. | Documented API capability exists; current client authorization and keepsake use are unverified. Fallback only; evaluate adapter in #182. |
| StubHub #183/#184 | [Official Catalog API](https://developer.stubhub.com/api-reference/catalog/) documents event lookup and OAuth2; [authentication](https://developer.stubhub.com/docs/authentication/) distinguishes application and user access. | Documented lookup exists; credentials, territory/platform mapping and content rights are unverified. Fallback only; adapters remain in provider issues. |
| Resident Advisor #155 | [Website terms](https://ra.co/terms), sections 4.4(a) and 4.4(f), restrict commercial extraction and unapproved automated access. [German terms](https://de.ra.co/terms) identify the same operator; [Japanese terms](https://ja.ra.co/terms), general condition 3, prohibit automated collection. No official public arbitrary-event API was established. | Fallback only, with no fetch for recognised numeric event links. Owner may separately request official access; private API/GraphQL is excluded. |
| EVENTIM / See Tickets #178 | [EVENTIM](https://www.eventim.com/) currently links See Tickets migration information; [See Tickets ticketing](https://group.seetickets.com/ticketing/) describes integrations, not an open arbitrary-event contract. | Public lookup permission and coverage unverified. Fallback only; migration aliases and API access remain in #178. |
| Shotgun #159 | [Official integrations help](https://support-pro.shotgun.live/hc/en-us/sections/28745449411218-APIs) documents organizer IDs/tokens for authorized organizer data. | Organizer access is not evidence of arbitrary-event access. Fallback only; no organizer token requested. |
| Etix #164 | [API Partner Terms](https://www.etix.com/ticket/online3/apiPartnerTerms.jsp) require an API Partner Agreement; [integration page](https://hello.etix.com/clients/integrations-partnerships) describes partner access. | Entitlement and arbitrary-event coverage unverified. Fallback only; no agreement accepted. |
| Tixr #154 | [Official integrations](https://creators.tixr.com/products/integrations) and [terms](https://www.tixr.com/termsofservice) establish the platform; partner-scoped data is not public arbitrary-event authorization. | Public lookup permission and coverage unverified. Fallback only. |
| Skiddle #145 | [Official API portal](https://www.skiddle.com/api/) is the existing separate commercial-access workstream. | Keep #145's authorization gate; this change only handles blocked HTML. |

Historical block observations are retained in #144 (2026-10-14) and the [attributed RA report](https://github.com/Jevelopers-neatHack-2026/getticketstub.com/issues/155#issuecomment-6308518867) (test time 2026-10-20). Browser automation in that report covered the RA homepage only. A normal user browser's success remains unverified. This work does not depend on or call Herald.

## Verification and closure evidence

The fixtures in `fixtures/research/access-challenges.json` are **synthetic**, authored 2026-10-21 from the reported/documented markers, not captured provider pages. `tests/research-access.test.mjs` exercises the real route with offline transport: provider roots/lookalikes, RA no-fetch behavior, challenge refusal before parsing, retry suppression, unknown-provider copy, manual input and URL boundaries, safe telemetry, and weather isolation.

Run the pinned Node 22.23.3 toolchain: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`. The browser check `node scripts/check-manual-entry.mjs` uses the production build and locally intercepted API fixtures at phone and desktop sizes; it does not contact providers. Record these results with the PR and final revision. Hosted Preview/production and paid providers are separate acceptance surfaces and are not claimed by local or CI checks.

## Dedicated Schema.org Adapters (Batch B1: #142 Luma, #146 Eventbrite, #147 DICE)

Registered in `src/customer/studio/research/adapters/index.ts` alongside `ticketino.ts` (PR #222 / #151), using safe public HTTP fetching (`fetchPublic` with SSRF checks and 3-hop redirect ceiling) and shared JSON-LD parsing (`jsonLd.ts`, `adapters/schemaOrg.ts`):

- **Luma (#142 — `luma.ts`, `fixtures/research/luma/`, `scripts/smoke-luma.mjs`):**
  - Exact hosts `luma.com`, `www.luma.com`, `lu.ma`, `www.lu.ma`; query strings/fragments stripped and `lu.ma` / `/e/evt-*` canonicalized to `https://luma.com/...` before fetching so redirects remain within 3 hops.
  - Pre-fetch refusal for `/join/...` and personal short-links (`luma.link`, `o.lu.ma`), plus directory/calendar/user/create paths (`discover`, `user/...`, `create`, `home`). Post-fetch `ItemList` / multi-event pages also refuse rather than falling back to title-only stubs.
  - Online events (`OnlineEventAttendanceMode` or `location: "Online"` seen on live capture `online-neathack.html`, 2026-12-24) suppress weather geocoding and map `Hosted by`, `date_range`, `offers`, `eventStatus`, and unverified cover image `ReviewAsset` (`status: "unknown"`).
  - **Owner terms gate:** Before enabling live Luma ingestion in production, complete owner review of `https://luma.com/terms` for automated page reading and cover-image policy; if restricted, remove/gate `lumaAdapter` in `adapters/index.ts`.
- **Eventbrite (#146 — `eventbrite.ts`, `fixtures/research/eventbrite/`):**
  - Recognizes official bare/`www` hosts across 26 verified Eventbrite country TLDs (`.com`, `.co.uk`, `.ie`, `.ca`, `.com.au`, `.co.nz`, `.de`, `.at`, `.ch`, `.fr`, `.be`, `.nl`, `.es`, `.pt`, `.it`, `.dk`, `.se`, `.fi`, `.com.br`, `.com.ar`, `.com.mx`, `.cl`, `.com.co`, `.com.pe`, `.hk`, `.sg`), canonicalizing event URLs to `https://www.eventbrite.com/e/{id}` and deduplicating via `normalizeIntakeUrlKey`.
  - Pre-fetch refusal for `/o/` organizer pages, `/d/` discovery/city directories, `/b/`, `/ttd/`, and `/search`.
  - **API spike recorded:** Eventbrite retired public event search (`GET /v3/events/search/`) in Dec 2019 and scopes `GET /v3/events/{id}/` to authorized organizer tokens, while public event pages serve HTTP 200 Schema.org JSON-LD (`BusinessEvent` verified 2026-12-24 in `brooklyn-tech-expo.html`). Page parsing is primary without requiring an API key.
- **DICE (#147 — `dice.ts`, `fixtures/research/dice/`):**
  - Recognizes `dice.fm`, `www.dice.fm`, and verified short-link host `link.dice.fm` (single polite probe on 2026-12-24 observed `307 Temporary Redirect` -> `https://dice.fm`; `dice.fm/event/{hex24}` observed `308` 1-hop -> canonical slug URL in `free-single-artist.html`). Redirects leaving `dice.fm` or landing on browse/artist/venue pages are refused.
  - Maps `MusicEvent` performers (`lineup`, headliner first), `doorTime` (`doors`), venue/city/country, `AggregateOffer`/`Offer` pricing/sold-out state, and `eventStatus`, refusing missing JSON-LD or non-event pages without title fallback.


## Dedicated Schema.org & Title Adapters (Batch B2: #148 Meetup, #149 Posh, #156 Partiful)

- **Meetup (#148 — `meetup.ts`, `fixtures/research/meetup/`):**
  - Recognizes `meetup.com` and `www.meetup.com` event paths `/{group}/events/{id}/` (canonicalized with trailing slash to avoid the `308` hop; query strings stripped). Refuses home, group, `/find`, `/cities`, and topic URLs pre-fetch, and rejects multi-node `Event` homepage listings (`homepage-listing.html` live capture 2026-12-24) rather than picking an arbitrary first event.
  - Maps `FoodEvent`/`Event` JSON-LD (`american-sign-museum.html` live capture 2026-12-24), online attendance (no weather lookup), organizer `"Hosted by"`, and cancelled/past status. `meetu.ps` short links remain unverified and unmapped.
  - **API decision recorded:** Meetup GraphQL API (`event(id:)`) requires registered OAuth bearer credentials and terms review; page JSON-LD is the primary path.
- **Posh (#149 — `posh.ts`, `fixtures/research/posh/`):**
  - Recognizes `posh.vip` and `www.posh.vip` `/e/{slug}` event URLs and refuses `/explore` and non-event paths pre-fetch.
  - Parses Posh's pipe-separated `<title>` / `og:title` pattern (`Name | Host | Date | Address`, verified 2026-12-24 in `impact-nye.html`, cross-checked against `description`) with documented `0.75` confidence, degrades gracefully to generic title parsing on unrecognized formats, and rejects private/password-protected pages with manual fallback copy.
- **Partiful (#156 — `partiful.ts`, `fixtures/research/partiful/`):**
  - Recognizes `partiful.com` / `www.partiful.com` `/e/{id}` (canonicalized to `https://partiful.com/e/{id}`), refusing `/u/` profiles and home/marketing pages pre-fetch.
  - Resolves UTC (`Z`) timestamps to event-local dates using explicit/region/city IANA timezones (`America/Los_Angeles`, `America/New_York`, etc.), falling back to ambiguous-day confirmation (`alternatives`) when timezone is unknown.
  - **Privacy redaction:** `streetAddress` and street-like `location.name` values are omitted from facts and stub fields by default; city/region and non-address venue names are kept.
  - **Unverified private-invite note & terms gate:** Private/invite-only and `404` responses return Partiful's `"This Partiful invite is private. Ask the host for the details or enter them yourself."` message with a manual-details fallback; live private/invite-only behavior remains unverified without host-provided private links. Partiful stays excluded from FAQ advertising pending owner review of `https://partiful.com/terms`.

## Dedicated Schema.org & Header Adapters (Batch B3: #160 Ticket Tailor, #161 Humanitix, #163 Tito)

- **Ticket Tailor (#160 — `tickettailor.ts`, `fixtures/research/tickettailor/`):**
  - Recognizes `tickettailor.com`, `www.tickettailor.com`, `buytickets.at`, and `www.buytickets.at`; locally canonicalizes `buytickets.at/{org}/{id}` (live 301 verified 2026-12-24) -> `https://www.tickettailor.com/events/{org}/{id}` so `#141` deduplication shares one canonical key and redirects stay within `INTAKE_LIMITS.redirects`.
  - Refuses `/events/{org}` and `buytickets.at/{org}` organiser pages with `"This is the organiser's page. Pick an event and copy its link."` rather than creating `"Buy tickets"` stubs. Resolves `@graph` organizer `@id` references (`minetymusic.html` live capture 2026-12-24).
- **Humanitix (#161 — `humanitix.ts`, `fixtures/research/humanitix/`):**
  - Recognizes `events.humanitix.com/{slug}` and `/{slug}/tickets` (canonicalized to `/{slug}`), refusing country landing pages (`humanitix.com/us`, `.com.au`, `.co.nz`, `.co.uk`, etc.) pre-fetch.
  - Resolves UTC timestamps into event-local calendar dates (or marks timezone-ambiguous UTC dates for confirmation with adjacent-day `alternatives`), suppresses weather geocoding on `VirtualLocation`/`Online` events, and maps in-person `Place`/host/offers (`ernest-aines.html` live capture 2026-12-24).
- **Tito (#163 — `tito.ts`, `fixtures/research/tito/`):**
  - Recognizes `ti.to/{account}/{event}` and drops `/with/{ticket}` + query strings; refuses `ti.to/{account}`, `/home`, and checkout/registration sub-paths pre-fetch as well as `Events for ...` account pages post-fetch.
  - Live verification (2026-12-24): `{account}.tito.page` (`scipy.tito.page`, `scipy2026.tito.page`) returned HTTP 404 (optional Pro custom domains are disabled for standard `ti.to` events and remain unmapped).
  - Extracts conference title, `.tito-event-homepage--basic-info-cal` date/date-range (via `guessDateRangeFromText`), and `.tito-event-homepage--basic-info-location` city/venue at documented `0.75` confidence (`scipy2026.html` and `black-is-tech.html` live captures 2026-12-24).
