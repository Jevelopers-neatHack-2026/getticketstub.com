// Shared research provider IDs for blocked-site fallback and telemetry allow-lists.
// Pure ESM with zero imports so plain-Node scripts (e.g. scripts/smoke-server.mjs) can load
// src/server/events.ts and src/server/observability/schema.ts directly without a TypeScript loader.

export const RESTRICTED_PROVIDER_IDS = Object.freeze([
  "axs",
  "seatgeek",
  "stubhub_na",
  "stubhub_intl",
  "ra",
  "eventim",
  "see_tickets",
  "shotgun",
  "etix",
  "tixr",
  "skiddle",
  "eplus",
  "thaiticketmajor",
  "oztix",
  "ticketco",
  "ticketpass",
  "sistic",
  "sympla",
  "showpass",
  "ticketpia",
  "ticketmelon",
]);

export const RESEARCH_PROVIDER_IDS = Object.freeze([...RESTRICTED_PROVIDER_IDS, "unknown"]);
