import { isValidTimeZone } from "../dates";

const US_REGION_TZ: Record<string, string> = {
  CA: "America/Los_Angeles",
  CALIFORNIA: "America/Los_Angeles",
  WA: "America/Los_Angeles",
  WASHINGTON: "America/Los_Angeles",
  CO: "America/Denver",
  COLORADO: "America/Denver",
  UT: "America/Denver",
  NM: "America/Denver",
  IL: "America/Chicago",
  ILLINOIS: "America/Chicago",
  MN: "America/Chicago",
  MINNESOTA: "America/Chicago",
  WI: "America/Chicago",
  MO: "America/Chicago",
  LA: "America/Chicago",
  NY: "America/New_York",
  "NEW YORK": "America/New_York",
  MA: "America/New_York",
  MASSACHUSETTS: "America/New_York",
  DE: "America/New_York",
  DELAWARE: "America/New_York",
  PA: "America/New_York",
  NJ: "America/New_York",
  CT: "America/New_York",
  DC: "America/New_York",
  GA: "America/New_York",
  VA: "America/New_York",
  NC: "America/New_York",
  MD: "America/New_York",
  OH: "America/New_York",
  HI: "Pacific/Honolulu",
};

const QUALIFIED_US_CITIES: Record<string, string> = {
  "SEATTLE|WA": "America/Los_Angeles",
  "MILWAUKEE|WI": "America/Chicago",
  "MORROW|GA": "America/New_York",
};

const US_REGION_ALIASES = new Map<string, string>();

function addRegionAliases(aliases: Map<string, string>, names: string[]) {
  const [code, fullName = code] = names;
  for (const name of names) aliases.set(name, fullName);
}

// A split state alone cannot establish the local date. Register both spellings
// for each supported city and keep states without known cities ambiguous.
const SPLIT_US_STATES = new Set<string>();
for (const [regions, cities] of Object.entries({
  "AK|ALASKA": { ANCHORAGE: "America/Anchorage" },
  "AZ|ARIZONA": { PHOENIX: "America/Phoenix", TUCSON: "America/Phoenix" },
  "FL|FLORIDA": {
    MIAMI: "America/New_York",
    ORLANDO: "America/New_York",
    TAMPA: "America/New_York",
    JACKSONVILLE: "America/New_York",
    PENSACOLA: "America/Chicago",
  },
  "ID|IDAHO": {},
  "IN|INDIANA": {},
  "KS|KANSAS": {},
  "KY|KENTUCKY": {},
  "MI|MICHIGAN": { DETROIT: "America/Detroit" },
  "NE|NEBRASKA": {},
  "NV|NEVADA": { "LAS VEGAS": "America/Los_Angeles", RENO: "America/Los_Angeles" },
  "ND|NORTH DAKOTA": {},
  "OR|OREGON": { PORTLAND: "America/Los_Angeles", EUGENE: "America/Los_Angeles" },
  "SD|SOUTH DAKOTA": {},
  "TN|TENNESSEE": {
    NASHVILLE: "America/Chicago",
    MEMPHIS: "America/Chicago",
    KNOXVILLE: "America/New_York",
  },
  "TX|TEXAS": {
    AUSTIN: "America/Chicago",
    DALLAS: "America/Chicago",
    "EL PASO": "America/Denver",
    "FORT WORTH": "America/Chicago",
    HOUSTON: "America/Chicago",
    "SAN ANTONIO": "America/Chicago",
  },
})) {
  const names = regions.split("|");
  addRegionAliases(US_REGION_ALIASES, names);
  for (const region of names) {
    SPLIT_US_STATES.add(region);
    for (const [city, zone] of Object.entries(cities)) {
      QUALIFIED_US_CITIES[`${city}|${region}`] = zone;
    }
  }
}

export function isSplitUSState(region: string | undefined): boolean {
  return !!region && SPLIT_US_STATES.has(region.trim().toUpperCase());
}

const AU_REGION_TZ: Record<string, string> = {
  NSW: "Australia/Sydney",
  "NEW SOUTH WALES": "Australia/Sydney",
  ACT: "Australia/Sydney",
  VIC: "Australia/Melbourne",
  VICTORIA: "Australia/Melbourne",
  QLD: "Australia/Brisbane",
  QUEENSLAND: "Australia/Brisbane",
  SA: "Australia/Adelaide",
  WA: "Australia/Perth",
  TAS: "Australia/Hobart",
};

function australianException(region: string | undefined, city: string | undefined): string | undefined {
  if (region === "NSW" || region === "NEW SOUTH WALES") {
    if (city === "BROKEN HILL") return "Australia/Broken_Hill";
    if (city === "LORD HOWE ISLAND") return "Australia/Lord_Howe";
  }
  if ((region === "WA" || region === "WESTERN AUSTRALIA") && city === "EUCLA") return "Australia/Eucla";
  return undefined;
}

const COUNTRY_ALIASES: Record<string, string> = {
  US: "US",
  USA: "US",
  "UNITED STATES": "US",
  "UNITED STATES OF AMERICA": "US",
  CA: "CA",
  CAN: "CA",
  CANADA: "CA",
  NZ: "NZ",
  NZL: "NZ",
  "NEW ZEALAND": "NZ",
  AU: "AU",
  AUS: "AU",
  AUSTRALIA: "AU",
  GB: "GB",
  GBR: "GB",
  UK: "GB",
  "UNITED KINGDOM": "GB",
  DE: "DE",
  DEU: "DE",
  GERMANY: "DE",
  FR: "FR",
  FRA: "FR",
  FRANCE: "FR",
  BR: "BR",
  BRA: "BR",
  BRAZIL: "BR",
  KR: "KR",
  KOR: "KR",
  "SOUTH KOREA": "KR",
  JP: "JP",
  JPN: "JP",
  JAPAN: "JP",
  IN: "IN",
  IND: "IN",
  INDIA: "IN",
  AE: "AE",
  ARE: "AE",
  UAE: "AE",
  "UNITED ARAB EMIRATES": "AE",
  SG: "SG",
  SINGAPORE: "SG",
  ZA: "ZA",
  "SOUTH AFRICA": "ZA",
};

const COUNTRY_TZ: Record<string, string> = {
  NZ: "Pacific/Auckland",
  GB: "Europe/London",
  DE: "Europe/Berlin",
  FR: "Europe/Paris",
  KR: "Asia/Seoul",
  JP: "Asia/Tokyo",
  IN: "Asia/Kolkata",
  AE: "Asia/Dubai",
};

const CITY_TZ: Record<string, { country: string; zone: string }> = {
  "LOS ANGELES": { country: "US", zone: "America/Los_Angeles" },
  "SAN FRANCISCO": { country: "US", zone: "America/Los_Angeles" },
  SEATTLE: { country: "US", zone: "America/Los_Angeles" },
  "NEW YORK": { country: "US", zone: "America/New_York" },
  BROOKLYN: { country: "US", zone: "America/New_York" },
  CHICAGO: { country: "US", zone: "America/Chicago" },
  AUSTIN: { country: "US", zone: "America/Chicago" },
  MINNEAPOLIS: { country: "US", zone: "America/Chicago" },
  DENVER: { country: "US", zone: "America/Denver" },
  TORONTO: { country: "CA", zone: "America/Toronto" },
  MONTREAL: { country: "CA", zone: "America/Toronto" },
  OTTAWA: { country: "CA", zone: "America/Toronto" },
  VANCOUVER: { country: "CA", zone: "America/Vancouver" },
  AUCKLAND: { country: "NZ", zone: "Pacific/Auckland" },
  WELLINGTON: { country: "NZ", zone: "Pacific/Auckland" },
  SYDNEY: { country: "AU", zone: "Australia/Sydney" },
  MELBOURNE: { country: "AU", zone: "Australia/Melbourne" },
  BRISBANE: { country: "AU", zone: "Australia/Brisbane" },
  LONDON: { country: "GB", zone: "Europe/London" },
  MANCHESTER: { country: "GB", zone: "Europe/London" },
  INVERNESS: { country: "GB", zone: "Europe/London" },
  EDINBURGH: { country: "GB", zone: "Europe/London" },
  GLASGOW: { country: "GB", zone: "Europe/London" },
  BIRMINGHAM: { country: "GB", zone: "Europe/London" },
  BERLIN: { country: "DE", zone: "Europe/Berlin" },
  PARIS: { country: "FR", zone: "Europe/Paris" },
  REIMS: { country: "FR", zone: "Europe/Paris" },
  LYON: { country: "FR", zone: "Europe/Paris" },
  MARSEILLE: { country: "FR", zone: "Europe/Paris" },
  RIO: { country: "BR", zone: "America/Sao_Paulo" },
  "RIO DE JANEIRO": { country: "BR", zone: "America/Sao_Paulo" },
  SEOUL: { country: "KR", zone: "Asia/Seoul" },
  TOKYO: { country: "JP", zone: "Asia/Tokyo" },
  "NEW DELHI": { country: "IN", zone: "Asia/Kolkata" },
  DELHI: { country: "IN", zone: "Asia/Kolkata" },
  MUMBAI: { country: "IN", zone: "Asia/Kolkata" },
  BENGALURU: { country: "IN", zone: "Asia/Kolkata" },
  BANGALORE: { country: "IN", zone: "Asia/Kolkata" },
  HYDERABAD: { country: "IN", zone: "Asia/Kolkata" },
  PUNE: { country: "IN", zone: "Asia/Kolkata" },
  CHENNAI: { country: "IN", zone: "Asia/Kolkata" },
  KOLKATA: { country: "IN", zone: "Asia/Kolkata" },
  GURUGRAM: { country: "IN", zone: "Asia/Kolkata" },
  NOIDA: { country: "IN", zone: "Asia/Kolkata" },
  DUBAI: { country: "AE", zone: "Asia/Dubai" },
  "ABU DHABI": { country: "AE", zone: "Asia/Dubai" },
};

function lookup<T>(table: Record<string, T>, key: string | undefined): T | undefined {
  return key && Object.hasOwn(table, key) ? table[key] : undefined;
}

export function normalizeEventCountry(country: string | undefined): string | undefined {
  return lookup(COUNTRY_ALIASES, country?.trim().toUpperCase());
}

/** Resolve an IANA timezone from explicit tz, PostalAddress country/region/city, or undefined if ambiguous. */
export function resolveEventTimeZone(opts: {
  explicit?: string;
  country?: string;
  region?: string;
  city?: string;
}): string | undefined {
  if (opts.explicit && isValidTimeZone(opts.explicit)) return opts.explicit;
  const countryInput = opts.country?.trim().toUpperCase();
  const country = normalizeEventCountry(countryInput);
  const region = opts.region?.trim().toUpperCase();
  const city = opts.city?.trim().toUpperCase();

  // An unrecognized country still constrains the address: do not infer another one.
  if (countryInput && !country) return undefined;

  if (!country || country === "US") {
    // DE and IN can be country codes instead of US state abbreviations.
    if (!country && (region === "DE" || region === "IN")) {
      const match = lookup(CITY_TZ, city);
      if (region === "DE") return match?.zone;
      if (match?.country === "IN") return match.zone;
    }
    if (isSplitUSState(region)) {
      return city ? lookup(QUALIFIED_US_CITIES, `${city}|${region}`) : undefined;
    }
    const zone = lookup(US_REGION_TZ, region);
    if (zone) return zone;
  }
  if (country === "NZ" && (region === "CHATHAM ISLANDS" || city === "CHATHAM ISLANDS")) {
    return "Pacific/Chatham";
  }
  if (country === "AU") {
    const exception = australianException(region, city);
    if (exception) return exception;
    const zone = lookup(AU_REGION_TZ, region);
    if (zone) return zone;
  }
  for (const locality of [city, region]) {
    const match = lookup(CITY_TZ, locality);
    if (match && (!country || match.country === country)) return match.zone;
  }
  return lookup(COUNTRY_TZ, country);
}

// Ticketbud addresses do not reliably identify a zone. Only use state-wide
// zones and explicitly qualified cities; a bare city can have namesakes.
const UNAMBIGUOUS_US_STATES: Record<string, string> = {};
for (const [zone, states] of Object.entries({
  "America/Los_Angeles": ["CA|CALIFORNIA", "WA|WASHINGTON"],
  "America/Denver": ["CO|COLORADO", "MT|MONTANA", "NM|NEW MEXICO", "UT|UTAH", "WY|WYOMING"],
  "America/Chicago": ["AL|ALABAMA", "AR|ARKANSAS", "IA|IOWA", "IL|ILLINOIS", "LA|LOUISIANA", "MN|MINNESOTA", "MO|MISSOURI", "MS|MISSISSIPPI", "OK|OKLAHOMA", "WI|WISCONSIN"],
  "America/New_York": ["CT|CONNECTICUT", "DE|DELAWARE", "DC|DISTRICT OF COLUMBIA", "GA|GEORGIA", "MA|MASSACHUSETTS", "MD|MARYLAND", "ME|MAINE", "NC|NORTH CAROLINA", "NH|NEW HAMPSHIRE", "NJ|NEW JERSEY", "NY|NEW YORK", "OH|OHIO", "PA|PENNSYLVANIA", "RI|RHODE ISLAND", "SC|SOUTH CAROLINA", "VA|VIRGINIA", "VT|VERMONT", "WV|WEST VIRGINIA"],
  "Pacific/Honolulu": ["HI|HAWAII"],
})) {
  for (const state of states) {
    const names = state.split("|");
    addRegionAliases(US_REGION_ALIASES, names);
    for (const name of names) UNAMBIGUOUS_US_STATES[name] = zone;
  }
}

const REGION_ALIASES = new Map([["US", US_REGION_ALIASES]]);
for (const [country, regions] of Object.entries({
  AU: ["ACT|AUSTRALIAN CAPITAL TERRITORY", "NSW|NEW SOUTH WALES", "QLD|QUEENSLAND", "SA|SOUTH AUSTRALIA",
    "TAS|TASMANIA", "VIC|VICTORIA", "WA|WESTERN AUSTRALIA"],
  CA: ["AB|ALBERTA", "BC|BRITISH COLUMBIA", "ON|ONTARIO", "QC|QUEBEC|QUÉBEC"],
  NZ: ["AUK|AUCKLAND", "WGN|WELLINGTON"],
})) {
  const aliases = new Map<string, string>();
  for (const region of regions) addRegionAliases(aliases, region.split("|"));
  REGION_ALIASES.set(country, aliases);
}

/** Compare region identities, retaining unknown names and codes with multiple meanings. */
export function normalizeEventRegion(region: string, country?: string): string {
  const key = region.trim().toUpperCase();
  if (country) return REGION_ALIASES.get(country)?.get(key) ?? key;
  let match: string | undefined;
  for (const aliases of REGION_ALIASES.values()) {
    const name = aliases.get(key);
    if (!name) continue;
    if (match && match !== name) return key;
    match = name;
  }
  return match ?? key;
}

export function isUsOrAustralianRegion(region: string): boolean {
  return Object.hasOwn(US_REGION_TZ, region) || Object.hasOwn(UNAMBIGUOUS_US_STATES, region) ||
    Object.hasOwn(AU_REGION_TZ, region) || isSplitUSState(region);
}

/** Resolve only locations whose supplied geography supports the zone. */
export function resolveTicketbudTimeZone(opts: { country?: string; region?: string; city?: string }): string | undefined {
  const country = opts.country?.trim().toUpperCase();
  const region = opts.region?.trim().toUpperCase();
  const city = opts.city?.trim().toUpperCase();
  const australia = country === "AU" || country === "AUSTRALIA";
  // NSW and Western Australia each span multiple zones.
  if (region && (australia || !country)) {
    const exception = australianException(region, city);
    if (exception) return exception;
    if (region === "NSW" || region === "NEW SOUTH WALES") {
      if (city === "SYDNEY") return "Australia/Sydney";
      return undefined;
    }
    if (region === "WA" || region === "WESTERN AUSTRALIA") {
      if (city === "PERTH") return "Australia/Perth";
      if (australia) return undefined;
    }
  }
  if (australia) return region ? AU_REGION_TZ[region] : undefined;

  if (!country || country === "US" || country === "USA" || country === "UNITED STATES" || country === "UNITED STATES OF AMERICA") {
    if (!region) return undefined;
    // Short codes can refer to regions in other countries, e.g. WA.
    if (country || region.length > 2) {
      const zone = UNAMBIGUOUS_US_STATES[region];
      if (zone) return zone;
    }
    return city ? QUALIFIED_US_CITIES[`${city}|${region}`] : undefined;
  }
  const singleZoneCountries: Record<string, string> = {
    GB: "Europe/London", UK: "Europe/London", "UNITED KINGDOM": "Europe/London",
    DE: "Europe/Berlin", GERMANY: "Europe/Berlin",
    IN: "Asia/Kolkata", INDIA: "Asia/Kolkata",
    JP: "Asia/Tokyo", JAPAN: "Asia/Tokyo",
    KR: "Asia/Seoul", "SOUTH KOREA": "Asia/Seoul",
    AE: "Asia/Dubai", UAE: "Asia/Dubai", "UNITED ARAB EMIRATES": "Asia/Dubai",
  };
  return singleZoneCountries[country];
}
