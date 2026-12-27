const REGIONS = new Map<string, string>([
  ["NSW", "Australia/Sydney"],
  ["NEW SOUTH WALES", "Australia/Sydney"],
  ["ACT", "Australia/Sydney"],
  ["AUSTRALIAN CAPITAL TERRITORY", "Australia/Sydney"],
  ["VIC", "Australia/Melbourne"],
  ["VICTORIA", "Australia/Melbourne"],
  ["QLD", "Australia/Brisbane"],
  ["QUEENSLAND", "Australia/Brisbane"],
  ["SA", "Australia/Adelaide"],
  ["SOUTH AUSTRALIA", "Australia/Adelaide"],
  ["WA", "Australia/Perth"],
  ["WESTERN AUSTRALIA", "Australia/Perth"],
  ["TAS", "Australia/Hobart"],
  ["TASMANIA", "Australia/Hobart"],
  ["NT", "Australia/Darwin"],
  ["NORTHERN TERRITORY", "Australia/Darwin"],
]);

export function australianTimeZone(region: string | undefined): string | undefined {
  return region ? REGIONS.get(region.trim().toUpperCase()) : undefined;
}
