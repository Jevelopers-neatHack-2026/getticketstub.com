import { isValidTimeZone } from "../dates";

const US_REGION_CODES: Record<string, string> = {
  CALIFORNIA: "CA", WASHINGTON: "WA", COLORADO: "CO", UTAH: "UT", "NEW MEXICO": "NM",
  ILLINOIS: "IL", MINNESOTA: "MN", WISCONSIN: "WI", MISSOURI: "MO", LOUISIANA: "LA",
  "NEW YORK": "NY", MASSACHUSETTS: "MA", PENNSYLVANIA: "PA", "NEW JERSEY": "NJ",
  CONNECTICUT: "CT", "DISTRICT OF COLUMBIA": "DC", GEORGIA: "GA", VIRGINIA: "VA",
  "NORTH CAROLINA": "NC", MARYLAND: "MD", OHIO: "OH", HAWAII: "HI",
  TENNESSEE: "TN", TEXAS: "TX", FLORIDA: "FL",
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

const TENNESSEE_CITY_TZ: Record<string, string> = {
  NASHVILLE: "America/Chicago",
  MEMPHIS: "America/Chicago",
  KNOXVILLE: "America/New_York",
  CHATTANOOGA: "America/New_York",
};

const CITY_TZ: Record<string, string> = {
  TORONTO: "America/Toronto",
  MONTREAL: "America/Toronto",
  OTTAWA: "America/Toronto",
  VANCOUVER: "America/Vancouver",
  AUCKLAND: "Pacific/Auckland",
  WELLINGTON: "Pacific/Auckland",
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
  return CITY_TZ[key] === "Europe/Paris" ? "Europe/Paris" : undefined;
}

// France spans multiple zones. Require a known place and reject conflicting evidence.
function frenchTimeZone(region?: string, city?: string): string | undefined {
  const cityZone = city ? frenchCityTimeZone(city) : undefined;
  if (!region) return cityZone;
  const regionZone = frenchRegionTimeZone(region);
  return cityZone && cityZone !== regionZone ? undefined : regionZone;
}

// Country-only fallbacks must not share keys with city or region names.
// Countries with multiple time zones are deliberately omitted.
const COUNTRY_TZ: Record<string, string> = {
  GB: "Europe/London",
  UK: "Europe/London",
  "UNITED KINGDOM": "Europe/London",
  DE: "Europe/Berlin",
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
  "America/Toronto": ["CA", "CAN", "CANADA"],
  "America/Vancouver": ["CA", "CAN", "CANADA"],
  "Pacific/Auckland": ["NZ", "NZL", "NEW ZEALAND"],
  "Europe/London": ["GB", "GBR", "UK", "UNITED KINGDOM"],
  "Europe/Berlin": ["DE", "DEU", "GERMANY"],
  "Europe/Paris": ["FR", "FRA", "FRANCE"],
  "America/Sao_Paulo": ["BR", "BRA", "BRAZIL"],
  "Asia/Seoul": ["KR", "KOR", "SOUTH KOREA", "REPUBLIC OF KOREA"],
  "Asia/Tokyo": ["JP", "JPN", "JAPAN"],
  "Asia/Kolkata": ["IN", "IND", "INDIA"],
  "Asia/Dubai": ["AE", "ARE", "UAE", "UNITED ARAB EMIRATES"],
};

export function isUSCountry(value: string): boolean {
  const country = value.trim().toUpperCase();
  return country === "US" || country === "USA" || country === "UNITED STATES" || country === "UNITED STATES OF AMERICA";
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
  const country = opts.country?.trim().toUpperCase();
  const region = opts.region?.trim().toUpperCase();
  const postalCity = opts.postalCity?.trim().toUpperCase();
  const city = opts.city?.trim().toUpperCase() ?? postalCity;

  if (!country) {
    // Require a verified postal pair and agreement with any structured address fields.
    if (opts.postalCode !== "51100" || postalCity !== "REIMS" || city !== postalCity) return undefined;
    if (region && !REIMS_REGION.test(frenchRegionKey(region))) return undefined;
    return CITY_TZ.REIMS;
  }

  if (isUSCountry(country)) {
    if (!region) return undefined;
    const state = US_REGION_CODES[region] ?? region.replace(/^US-([A-Z]{2})$/, "$1");
    // A city in a split or unknown state needs a match within that state.
    if (state === "TN") return city ? TENNESSEE_CITY_TZ[city] : undefined;
    if (state === "TX" && city === "AUSTIN") return "America/Chicago";
    if (state === "FL" && city === "MIAMI") return "America/New_York";
    return US_REGION_TZ[state];
  }
  if (country === "AU" || country === "AUS" || country === "AUSTRALIA") {
    if (!region) return city ? AU_CITY_TZ[city] : undefined;
    const state = region.replace(/^AU-/, "");
    if (state === "NSW" || state === "NEW SOUTH WALES") return city ? NSW_CITY_TZ[city] : undefined;
    if (state === "WA" || state === "WESTERN AUSTRALIA") return city ? WESTERN_AUSTRALIA_CITY_TZ[city] : undefined;
    return AU_REGION_TZ[state];
  }
  if (ZONE_COUNTRIES["Europe/Paris"].includes(country)) return frenchTimeZone(region, city);
  for (const place of [city, region]) {
    const zone = place && CITY_TZ[place];
    if (zone && ZONE_COUNTRIES[zone]?.includes(country)) return zone;
  }
  return COUNTRY_TZ[country];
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
