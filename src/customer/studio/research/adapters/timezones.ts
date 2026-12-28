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

const TENNESSEE_CITY_TZ: Record<string, string> = {
  NASHVILLE: "America/Chicago",
  MEMPHIS: "America/Chicago",
  KNOXVILLE: "America/New_York",
  CHATTANOOGA: "America/New_York",
};

const CITY_TZ: Record<string, string> = {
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
  SYDNEY: "Australia/Sydney",
  MELBOURNE: "Australia/Melbourne",
  BRISBANE: "Australia/Brisbane",
  LONDON: "Europe/London",
  MANCHESTER: "Europe/London",
  INVERNESS: "Europe/London",
  EDINBURGH: "Europe/London",
  GLASGOW: "Europe/London",
  BIRMINGHAM: "Europe/London",
  BERLIN: "Europe/Berlin",
  PARIS: "Europe/Paris",
  REIMS: "Europe/Paris",
  LYON: "Europe/Paris",
  MARSEILLE: "Europe/Paris",
  RIO: "America/Sao_Paulo",
  "RIO DE JANEIRO": "America/Sao_Paulo",
  SEOUL: "Asia/Seoul",
  TOKYO: "Asia/Tokyo",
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
  DUBAI: "Asia/Dubai",
  "ABU DHABI": "Asia/Dubai",
};

// Country-only fallbacks must not share keys with city or region names.
// Countries with multiple time zones are deliberately omitted.
const COUNTRY_TZ: Record<string, string> = {
  GB: "Europe/London",
  UK: "Europe/London",
  "UNITED KINGDOM": "Europe/London",
  DE: "Europe/Berlin",
  FR: "Europe/Paris",
  FRANCE: "Europe/Paris",
  KR: "Asia/Seoul",
  JP: "Asia/Tokyo",
  IN: "Asia/Kolkata",
  INDIA: "Asia/Kolkata",
  AE: "Asia/Dubai",
  UAE: "Asia/Dubai",
  "UNITED ARAB EMIRATES": "Asia/Dubai",
};

// City and region names are not globally unique. Only use these fallbacks
// with a supplied country when the table's zone is known to belong there.
const ZONE_COUNTRIES: Record<string, string[]> = {
  "America/Los_Angeles": ["US", "USA", "UNITED STATES", "UNITED STATES OF AMERICA"],
  "America/New_York": ["US", "USA", "UNITED STATES", "UNITED STATES OF AMERICA"],
  "America/Chicago": ["US", "USA", "UNITED STATES", "UNITED STATES OF AMERICA"],
  "America/Denver": ["US", "USA", "UNITED STATES", "UNITED STATES OF AMERICA"],
  "America/Toronto": ["CA", "CAN", "CANADA"],
  "America/Vancouver": ["CA", "CAN", "CANADA"],
  "Pacific/Auckland": ["NZ", "NZL", "NEW ZEALAND"],
  "Australia/Sydney": ["AU", "AUS", "AUSTRALIA"],
  "Australia/Melbourne": ["AU", "AUS", "AUSTRALIA"],
  "Australia/Brisbane": ["AU", "AUS", "AUSTRALIA"],
  "Europe/London": ["GB", "GBR", "UK", "UNITED KINGDOM"],
  "Europe/Berlin": ["DE", "DEU", "GERMANY"],
  "Europe/Paris": ["FR", "FRA", "FRANCE"],
  "America/Sao_Paulo": ["BR", "BRA", "BRAZIL"],
  "Asia/Seoul": ["KR", "KOR", "SOUTH KOREA", "REPUBLIC OF KOREA"],
  "Asia/Tokyo": ["JP", "JPN", "JAPAN"],
  "Asia/Kolkata": ["IN", "IND", "INDIA"],
  "Asia/Dubai": ["AE", "ARE", "UAE", "UNITED ARAB EMIRATES"],
};

/** Resolve an IANA timezone from explicit tz, PostalAddress country/region/city, or undefined if ambiguous. */
export function resolveEventTimeZone(opts: {
  explicit?: string;
  country?: string;
  region?: string;
  city?: string;
  /** City extracted alongside a postal code when structured locality is absent. */
  postalCity?: string;
}): string | undefined {
  if (opts.explicit && isValidTimeZone(opts.explicit)) return opts.explicit;
  const country = opts.country?.trim().toUpperCase();
  const region = opts.region?.trim().toUpperCase();
  const city = (opts.city ?? opts.postalCity)?.trim().toUpperCase();

  if (!country) {
    return !region && !opts.city && city ? CITY_TZ[city] : undefined;
  }

  if (region && (country === "US" || country === "USA" || country === "UNITED STATES" || country === "UNITED STATES OF AMERICA")) {
    // A city in a split or unknown state needs a match within that state.
    if (region === "TN" || region === "TENNESSEE") return city ? TENNESSEE_CITY_TZ[city] : undefined;
    if ((region === "TX" || region === "TEXAS") && city === "AUSTIN") return CITY_TZ[city];
    return US_REGION_TZ[region];
  }
  if (region && (country === "AU" || country === "AUSTRALIA")) {
    if (AU_REGION_TZ[region]) return AU_REGION_TZ[region];
  }
  for (const place of [city, region]) {
    const zone = place && CITY_TZ[place];
    if (zone && ZONE_COUNTRIES[zone]?.includes(country)) return zone;
  }
  // Only countries with a reliable country-wide zone have a fallback.
  return COUNTRY_TZ[country];
}
