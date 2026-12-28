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
  DE: "America/New_York",
  DELAWARE: "America/New_York",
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

const COUNTRY_ALIASES: Record<string, string> = {
  US: "US",
  USA: "US",
  "UNITED STATES": "US",
  CA: "CA",
  CANADA: "CA",
  NZ: "NZ",
  "NEW ZEALAND": "NZ",
  AU: "AU",
  AUSTRALIA: "AU",
  GB: "GB",
  UK: "GB",
  "UNITED KINGDOM": "GB",
  DE: "DE",
  FR: "FR",
  FRANCE: "FR",
  BR: "BR",
  KR: "KR",
  JP: "JP",
  IN: "IN",
  INDIA: "IN",
  AE: "AE",
  UAE: "AE",
  "UNITED ARAB EMIRATES": "AE",
};

const COUNTRY_TZ: Record<string, string> = {
  NZ: "Pacific/Auckland",
  AU: "Australia/Sydney",
  GB: "Europe/London",
  DE: "Europe/Berlin",
  FR: "Europe/Paris",
  BR: "America/Sao_Paulo",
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

/** Resolve an IANA timezone from explicit tz, PostalAddress country/region/city, or undefined if ambiguous. */
export function resolveEventTimeZone(opts: {
  explicit?: string;
  country?: string;
  region?: string;
  city?: string;
}): string | undefined {
  if (opts.explicit && isValidTimeZone(opts.explicit)) return opts.explicit;
  const countryInput = opts.country?.trim().toUpperCase();
  const country = lookup(COUNTRY_ALIASES, countryInput);
  const region = opts.region?.trim().toUpperCase();
  const city = opts.city?.trim().toUpperCase();

  // An unrecognized country still constrains the address: do not infer another one.
  if (countryInput && !country) return undefined;

  if (!country || country === "US") {
    const zone = lookup(US_REGION_TZ, region);
    if (zone) return zone;
  }
  if (country === "AU") {
    const zone = lookup(AU_REGION_TZ, region);
    if (zone) return zone;
  }
  for (const locality of [city, region]) {
    const match = lookup(CITY_TZ, locality);
    if (match && (!country || match.country === country)) return match.zone;
  }
  return lookup(COUNTRY_TZ, country);
}
