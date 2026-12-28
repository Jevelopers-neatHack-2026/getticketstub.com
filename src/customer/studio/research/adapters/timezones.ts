import { isValidTimeZone } from "../dates";

const US_REGION_TZ: Record<string, string> = {
  CA: "America/Los_Angeles",
  CALIFORNIA: "America/Los_Angeles",
  OR: "America/Los_Angeles",
  OREGON: "America/Los_Angeles",
  WA: "America/Los_Angeles",
  WASHINGTON: "America/Los_Angeles",
  NV: "America/Los_Angeles",
  NEVADA: "America/Los_Angeles",
  CO: "America/Denver",
  COLORADO: "America/Denver",
  AZ: "America/Phoenix",
  ARIZONA: "America/Phoenix",
  UT: "America/Denver",
  NM: "America/Denver",
  IL: "America/Chicago",
  ILLINOIS: "America/Chicago",
  TX: "America/Chicago",
  TEXAS: "America/Chicago",
  MN: "America/Chicago",
  MINNESOTA: "America/Chicago",
  WI: "America/Chicago",
  MO: "America/Chicago",
  LA: "America/Chicago",
  TN: "America/Chicago",
  NY: "America/New_York",
  "NEW YORK": "America/New_York",
  MA: "America/New_York",
  MASSACHUSETTS: "America/New_York",
  PA: "America/New_York",
  NJ: "America/New_York",
  CT: "America/New_York",
  DC: "America/New_York",
  FL: "America/New_York",
  FLORIDA: "America/New_York",
  GA: "America/New_York",
  VA: "America/New_York",
  NC: "America/New_York",
  MD: "America/New_York",
  OH: "America/New_York",
  MI: "America/New_York",
  HI: "Pacific/Honolulu",
  AK: "America/Anchorage",
};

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

const CITY_OR_COUNTRY_TZ: Record<string, string> = {
  "LOS ANGELES": "America/Los_Angeles",
  "SAN FRANCISCO": "America/Los_Angeles",
  SEATTLE: "America/Los_Angeles",
  "NEW YORK": "America/New_York",
  BROOKLYN: "America/New_York",
  CHICAGO: "America/Chicago",
  AUSTIN: "America/Chicago",
  MINNEAPOLIS: "America/Chicago",
  DENVER: "America/Denver",
  TORONTO: "America/Toronto",
  MONTREAL: "America/Toronto",
  OTTAWA: "America/Toronto",
  VANCOUVER: "America/Vancouver",
  AUCKLAND: "Pacific/Auckland",
  WELLINGTON: "Pacific/Auckland",
  NZ: "Pacific/Auckland",
  "NEW ZEALAND": "Pacific/Auckland",
  SYDNEY: "Australia/Sydney",
  MELBOURNE: "Australia/Melbourne",
  BRISBANE: "Australia/Brisbane",
  AU: "Australia/Sydney",
  AUSTRALIA: "Australia/Sydney",
  LONDON: "Europe/London",
  MANCHESTER: "Europe/London",
  INVERNESS: "Europe/London",
  EDINBURGH: "Europe/London",
  GLASGOW: "Europe/London",
  BIRMINGHAM: "Europe/London",
  GB: "Europe/London",
  UK: "Europe/London",
  "UNITED KINGDOM": "Europe/London",
  BERLIN: "Europe/Berlin",
  DE: "Europe/Berlin",
  PARIS: "Europe/Paris",
  REIMS: "Europe/Paris",
  LYON: "Europe/Paris",
  MARSEILLE: "Europe/Paris",
  FR: "Europe/Paris",
  FRANCE: "Europe/Paris",
  RIO: "America/Sao_Paulo",
  "RIO DE JANEIRO": "America/Sao_Paulo",
  BR: "America/Sao_Paulo",
  SEOUL: "Asia/Seoul",
  KR: "Asia/Seoul",
  TOKYO: "Asia/Tokyo",
  JP: "Asia/Tokyo",
  "NEW DELHI": "Asia/Kolkata",
  DELHI: "Asia/Kolkata",
  MUMBAI: "Asia/Kolkata",
  BENGALURU: "Asia/Kolkata",
  BANGALORE: "Asia/Kolkata",
  HYDERABAD: "Asia/Kolkata",
  PUNE: "Asia/Kolkata",
  CHENNAI: "Asia/Kolkata",
  KOLKATA: "Asia/Kolkata",
  GURUGRAM: "Asia/Kolkata",
  NOIDA: "Asia/Kolkata",
  IN: "Asia/Kolkata",
  INDIA: "Asia/Kolkata",
  DUBAI: "Asia/Dubai",
  "ABU DHABI": "Asia/Dubai",
  AE: "Asia/Dubai",
  UAE: "Asia/Dubai",
  "UNITED ARAB EMIRATES": "Asia/Dubai",
};

/** Resolve an IANA timezone from explicit tz, PostalAddress country/region/city, or undefined if ambiguous. */
export function resolveEventTimeZone(opts: {
  explicit?: string;
  country?: string;
  region?: string;
  city?: string;
}): string | undefined {
  if (opts.explicit && isValidTimeZone(opts.explicit)) return opts.explicit;
  const country = opts.country?.trim().toUpperCase();
  const region = opts.region?.trim().toUpperCase();
  const city = opts.city?.trim().toUpperCase();

  if (region && (!country || country === "US" || country === "USA" || country === "UNITED STATES")) {
    if (US_REGION_TZ[region]) return US_REGION_TZ[region];
  }
  if (region && (country === "AU" || country === "AUSTRALIA")) {
    if (AU_REGION_TZ[region]) return AU_REGION_TZ[region];
  }
  if (city && CITY_OR_COUNTRY_TZ[city]) return CITY_OR_COUNTRY_TZ[city];
  if (region && CITY_OR_COUNTRY_TZ[region]) return CITY_OR_COUNTRY_TZ[region];
  if (country && CITY_OR_COUNTRY_TZ[country]) return CITY_OR_COUNTRY_TZ[country];
  return undefined;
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
  for (const state of states) for (const name of state.split("|")) UNAMBIGUOUS_US_STATES[name] = zone;
}

export function isUsOrAustralianRegion(region: string): boolean {
  return Object.hasOwn(US_REGION_TZ, region) || Object.hasOwn(UNAMBIGUOUS_US_STATES, region) ||
    Object.hasOwn(AU_REGION_TZ, region);
}

const QUALIFIED_US_CITIES: Record<string, string> = {
  "SEATTLE|WA": "America/Los_Angeles",
  "MILWAUKEE|WI": "America/Chicago",
  "MORROW|GA": "America/New_York",
  "AUSTIN|TX": "America/Chicago",
  "AUSTIN|TEXAS": "America/Chicago",
};

/** Resolve only locations whose supplied geography supports the zone. */
export function resolveTicketbudTimeZone(opts: { country?: string; region?: string; city?: string }): string | undefined {
  const country = opts.country?.trim().toUpperCase();
  const region = opts.region?.trim().toUpperCase();
  const city = opts.city?.trim().toUpperCase();
  const australia = country === "AU" || country === "AUSTRALIA";
  // NSW and Western Australia each span multiple zones.
  if (region && (australia || !country)) {
    if (region === "NSW" || region === "NEW SOUTH WALES") {
      if (city === "BROKEN HILL") return "Australia/Broken_Hill";
      if (city === "LORD HOWE ISLAND") return "Australia/Lord_Howe";
      if (city === "SYDNEY") return "Australia/Sydney";
      return undefined;
    }
    if (region === "WA" || region === "WESTERN AUSTRALIA") {
      if (city === "PERTH") return "Australia/Perth";
      if (city === "EUCLA") return "Australia/Eucla";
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
