export declare const RESTRICTED_PROVIDER_IDS: readonly [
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
];

export type RestrictedProviderId = (typeof RESTRICTED_PROVIDER_IDS)[number];

export declare const RESEARCH_PROVIDER_IDS: readonly [
  ...typeof RESTRICTED_PROVIDER_IDS,
  "unknown",
];

export type ProviderId = (typeof RESEARCH_PROVIDER_IDS)[number];
