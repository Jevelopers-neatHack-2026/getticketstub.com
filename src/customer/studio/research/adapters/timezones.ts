import { isValidTimeZone } from "../dates";

const US_REGION_CODES: Record<string, string> = {
  CALIFORNIA: "CA", WASHINGTON: "WA", COLORADO: "CO", UTAH: "UT", "NEW MEXICO": "NM",
  ILLINOIS: "IL", MINNESOTA: "MN", WISCONSIN: "WI", MISSOURI: "MO", LOUISIANA: "LA",
  "NEW YORK": "NY", MASSACHUSETTS: "MA", PENNSYLVANIA: "PA", "NEW JERSEY": "NJ",
  CONNECTICUT: "CT", "DISTRICT OF COLUMBIA": "DC", GEORGIA: "GA", VIRGINIA: "VA",
  "NORTH CAROLINA": "NC", MARYLAND: "MD", OHIO: "OH", HAWAII: "HI",
  DELAWARE: "DE",
};

const US_REGION_TZ: Record<string, string> = {
  CA: "America/Los_Angeles",
  WA: "America/Los_Angeles",
  CO: "America/Denver",
  UT: "America/Denver",
  NM: "America/Denver",
  IL: "America/Chicago",
  MN: "America/Chicago",
  WI: "America/Chicago",
  MO: "America/Chicago",
  LA: "America/Chicago",
  NY: "America/New_York",
  MA: "America/New_York",
  DE: "America/New_York",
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
    CHATTANOOGA: "America/New_York",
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
  ACT: "Australia/Sydney",
  VIC: "Australia/Melbourne",
  VICTORIA: "Australia/Melbourne",
  QLD: "Australia/Brisbane",
  QUEENSLAND: "Australia/Brisbane",
  SA: "Australia/Adelaide",
  TAS: "Australia/Hobart",
  TASMANIA: "Australia/Hobart",
};

const NSW_CITY_TZ: Record<string, string> = {
  SYDNEY: "Australia/Sydney",
  "BROKEN HILL": "Australia/Broken_Hill",
  "LORD HOWE ISLAND": "Australia/Lord_Howe",
};

const WESTERN_AUSTRALIA_CITY_TZ: Record<string, string> = {
  PERTH: "Australia/Perth",
  EUCLA: "Australia/Eucla",
};

const AU_CITY_TZ: Record<string, string> = {
  // Only list localities that identify a zone without a state. Perth is in both WA and TAS.
  SYDNEY: NSW_CITY_TZ.SYDNEY,
  "BROKEN HILL": NSW_CITY_TZ["BROKEN HILL"],
  "LORD HOWE ISLAND": NSW_CITY_TZ["LORD HOWE ISLAND"],
  EUCLA: WESTERN_AUSTRALIA_CITY_TZ.EUCLA,
  MELBOURNE: "Australia/Melbourne",
  BRISBANE: "Australia/Brisbane",
};

function australianTimeZone(region?: string, city?: string): string | undefined {
  if (!region) return lookup(AU_CITY_TZ, city);
  const state = region.replace(/^AU-([A-Z]{2,3})$/, "$1");
  if (state === "NSW" || state === "NEW SOUTH WALES") return lookup(NSW_CITY_TZ, city);
  if (state === "WA" || state === "WESTERN AUSTRALIA") return lookup(WESTERN_AUSTRALIA_CITY_TZ, city);
  return lookup(AU_REGION_TZ, state);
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
  "REPUBLIC OF KOREA": "KR",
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
  GB: "Europe/London",
  DE: "Europe/Berlin",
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
  CHICAGO: { country: "US", zone: "America/Chicago" },
  MINNEAPOLIS: { country: "US", zone: "America/Chicago" },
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

function frenchPlaceKey(place: string): string {
  return place.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[-\s]+/g, " ");
}

const REIMS_REGION = /^(GES|GRAND EST|51|MARNE)$/;

function frenchRegionKey(region: string): string {
  return frenchPlaceKey(region.replace(/^FR-/, ""));
}

function frenchRegionTimeZone(region: string): string | undefined {
  const key = frenchRegionKey(region);
  if (/^(GP|GUA|971|GUADELOUPE)$/.test(key)) return "America/Guadeloupe";
  if (/^(MQ|MAR|972|MARTINIQUE)$/.test(key)) return "America/Martinique";
  if (/^(GF|GUY|973|GUYANE( FRANCAISE)?|FRENCH GUIANA)$/.test(key)) return "America/Cayenne";
  if (/^(RE|LRE|974|(LA )?REUNION)$/.test(key)) return "Indian/Reunion";
  if (/^(YT|MAY|976|MAYOTTE)$/.test(key)) return "Indian/Mayotte";
  if (/^(IDF|ILE DE FRANCE|75|PARIS)$/.test(key)) return "Europe/Paris";
  if (REIMS_REGION.test(key)) return "Europe/Paris";
  if (/^(ARA|AUVERGNE RHONE ALPES|69|RHONE|69M|METROPOLE DE LYON)$/.test(key)) return "Europe/Paris";
  if (/^(PACA?|PROVENCE ALPES COTE D['’ ]AZUR|13|BOUCHES DU RHONE)$/.test(key)) return "Europe/Paris";
  return undefined;
}

function frenchCityTimeZone(city: string): string | undefined {
  const key = frenchPlaceKey(city);
  if (key === "POINTE A PITRE") return "America/Guadeloupe";
  if (key === "FORT DE FRANCE") return "America/Martinique";
  if (key === "CAYENNE") return "America/Cayenne";
  if (key === "MAMOUDZOU") return "Indian/Mayotte";
  return lookup(CITY_TZ, key)?.country === "FR" ? "Europe/Paris" : undefined;
}

// France spans multiple zones. Require a known place and reject conflicting evidence.
function frenchTimeZone(region?: string, city?: string): string | undefined {
  const cityZone = city ? frenchCityTimeZone(city) : undefined;
  if (!region) return cityZone;
  const regionZone = frenchRegionTimeZone(region);
  return cityZone && cityZone !== regionZone ? undefined : regionZone;
}

function lookup<T>(table: Record<string, T>, key: string | undefined): T | undefined {
  return key && Object.hasOwn(table, key) ? table[key] : undefined;
}

export function normalizeEventCountry(country: string | undefined): string | undefined {
  return lookup(COUNTRY_ALIASES, country?.trim().toUpperCase());
}

export function isUSCountry(country: string): boolean {
  return normalizeEventCountry(country) === "US";
}

/** Resolve an IANA timezone from explicit tz, PostalAddress country/region/city, or undefined if ambiguous. */
export function resolveEventTimeZone(opts: {
  explicit?: string;
  country?: string;
  region?: string;
  city?: string;
  /** City extracted alongside the postal code, independent of the structured locality. */
  postalCity?: string;
  postalCode?: string;
}): string | undefined {
  if (opts.explicit && isValidTimeZone(opts.explicit)) return opts.explicit;
  const countryInput = opts.country?.trim().toUpperCase();
  const country = normalizeEventCountry(countryInput);
  const region = opts.region?.trim().toUpperCase();
  const postalCity = opts.postalCity?.trim().toUpperCase();
  const city = opts.city?.trim().toUpperCase();

  // An unrecognized country still constrains the address.
  if (countryInput && !country) return undefined;
  if (!country && postalCity) {
    // A description-derived postal city needs a verified pair and compatible address fields.
    if (opts.postalCode !== "51100" || postalCity !== "REIMS" || (city && city !== postalCity)) return undefined;
    if (region && !REIMS_REGION.test(frenchRegionKey(region))) return undefined;
    return "Europe/Paris";
  }

  const locality = city ?? postalCity;
  if (country === "FR") return frenchTimeZone(region, locality);
  if (country === "AU") return australianTimeZone(region, locality);
  if (country === "NZ" && (region === "CHATHAM ISLANDS" || locality === "CHATHAM ISLANDS")) {
    return "Pacific/Chatham";
  }

  if (country === "US" || !country) {
    const match = lookup(CITY_TZ, locality);
    // DE and IN can be country codes instead of US state abbreviations.
    if (!country && region === "DE") return match?.country === "US" ? undefined : match?.zone;
    if (!country && region === "IN" && match?.country === "IN") return match.zone;

    if (region) {
      const state = region.replace(/^US-([A-Z]{2})$/, "$1");
      if (SPLIT_US_STATES.has(state)) {
        return locality ? lookup(QUALIFIED_US_CITIES, `${locality}|${state}`) : undefined;
      }
      const zone = lookup(US_REGION_TZ, lookup(US_REGION_CODES, state) ?? state);
      if (country === "US" || zone) {
        // Without a country, a bare state code can describe a place abroad (e.g. WA).
        return country === "US" || region.length > 2 || (match?.country === "US" && match.zone === zone)
          ? zone
          : undefined;
      }
    }
  }

  for (const place of [locality, region]) {
    const match = lookup(CITY_TZ, place);
    // US city names can refer to places in different time zones. Use the state evidence above.
    if (match?.country === "US") continue;
    if (match && (country ? match.country === country : match.country !== "FR")) return match.zone;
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
    if (region === "NSW" || region === "NEW SOUTH WALES") return lookup(NSW_CITY_TZ, city);
    if (region === "WA" || region === "WESTERN AUSTRALIA") {
      const zone = lookup(WESTERN_AUSTRALIA_CITY_TZ, city);
      if (zone || australia) return zone;
    }
  }
  if (australia) return lookup(AU_REGION_TZ, region);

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
