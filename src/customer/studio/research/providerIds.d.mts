export declare const RESTRICTED_PROVIDER_IDS: readonly [
  "axs",
  "seatgeek",
  "stubhub",
  "ra",
  "eventim",
  "see_tickets",
  "shotgun",
  "etix",
  "tixr",
  "skiddle",
  "fienta",
  "puntoticket",
  "ticketbud",
  "eventbee",
];

export type RestrictedProviderId = (typeof RESTRICTED_PROVIDER_IDS)[number];

export declare const RESEARCH_PROVIDER_IDS: readonly [
  ...typeof RESTRICTED_PROVIDER_IDS,
  "unknown",
];

export type ProviderId = (typeof RESEARCH_PROVIDER_IDS)[number];
