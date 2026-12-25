# Fienta research fixtures (#195)

- `ai-accelerator.html` — sanitized live HTTP 200 capture from `https://fienta.com/ai-accelerator-pre-application-masterclass-with-mentors` (2026-12-24).
- `home.html` — sanitized live HTTP 200 capture from `https://fienta.com/` (2026-12-24).
- `organizer-redirect.html` — sanitized live HTTP 200 capture from `https://fienta.com/o/3147` after 301 from `/boston-arimissioon` (2026-12-24).
- `boston.synthetic.html` — synthetic regression fixture based on #195 verified facts (2026-10-14): city-only `Place` `"Boston"` maps to `city: "Boston"` without `venue`.
- `online.synthetic.html` — synthetic `OnlineEventAttendanceMode` regression fixture (verifies weather lookup is suppressed).
