const airportRows = [
  ["KTPA", "Tampa International", "Tampa", 27.9755, -82.5332, 26, true, "KTPA", "major"],
  ["KMCO", "Orlando International", "Orlando", 28.4312, -81.3081, 96, true, "KMCO", "major"],
  ["KFLL", "Fort Lauderdale-Hollywood International", "Fort Lauderdale", 26.0726, -80.1527, 9, true, "KFLL", "major"],
  ["KMIA", "Miami International", "Miami", 25.7959, -80.2870, 8, true, "KMIA", "major"],
  ["KJAX", "Jacksonville International", "Jacksonville", 30.4941, -81.6879, 30, true, "KJAX", "major"],
  ["KMLB", "Melbourne Orlando International", "Melbourne", 28.1028, -80.6458, 33, true, "KMLB", "regional"],
  ["KLAL", "Lakeland Linder International", "Lakeland", 27.9889, -82.0186, 142, true, "KLAL", "regional"],
  ["KDAB", "Daytona Beach International", "Daytona Beach", 29.1799, -81.0581, 34, true, "KDAB", "regional"],
  ["KVRB", "Vero Beach Regional", "Vero Beach", 27.6556, -80.4179, 24, true, "KVRB", "regional"],
  ["KPIE", "St. Pete-Clearwater International", "St. Petersburg", 27.9102, -82.6874, 10, true, "KPIE", "regional"],
  ["KRSW", "Southwest Florida International", "Fort Myers", 26.5362, -81.7552, 30, true, "KRSW", "regional"],
  ["KPBI", "Palm Beach International", "West Palm Beach", 26.6832, -80.0956, 19, true, "KPBI", "regional"],
  ["KCOI", "Merritt Island Airport", "Merritt Island", 28.3416, -80.6855, 6, false, "KMLB", "general_aviation"],
  ["KTIX", "Space Coast Regional Airport", "Titusville", 28.5148, -80.7992, 34, true, "KTIX", "regional"],
  ["KOBE", "Okeechobee County Airport", "Okeechobee", 27.2628, -80.8498, 34, true, "KOBE", "general_aviation"],
  ["KIMM", "Immokalee Regional Airport", "Immokalee", 26.4332, -81.4010, 37, true, "KIMM", "general_aviation"],
  ["KSEF", "Sebring Regional Airport", "Sebring", 27.4564, -81.3424, 62, true, "KSEF", "regional"],
  ["KBOW", "Bartow Executive Airport", "Bartow", 27.9434, -81.7834, 125, true, "KBOW", "general_aviation"],
  ["KSPG", "Albert Whitted Airport", "St. Petersburg", 27.7651, -82.6269, 7, true, "KSPG", "general_aviation"],
  ["X26", "Wauchula Municipal Airport", "Wauchula", 27.5149, -81.8806, 110, false, "KLAL", "general_aviation"],
  ["KISM", "Kissimmee Gateway Airport", "Kissimmee", 28.2898, -81.4371, 82, true, "KISM", "general_aviation"],
  ["KAVO", "Avon Park Executive Airport", "Avon Park", 27.5912, -81.5278, 160, true, "KAVO", "general_aviation"],
  ["KAPF", "Naples Municipal Airport", "Naples", 26.1526, -81.7753, 8, true, "KAPF", "general_aviation"],
  ["KSRQ", "Sarasota-Bradenton International", "Sarasota", 27.3954, -82.5544, 30, true, "KSRQ", "regional"],
  ["KOCF", "Ocala International Airport", "Ocala", 29.1726, -82.2242, 90, true, "KOCF", "general_aviation"],
  ["KLEE", "Leesburg International Airport", "Leesburg", 28.8231, -81.8087, 76, true, "KLEE", "general_aviation"],
  ["KDED", "Deland Municipal Airport", "DeLand", 29.0669, -81.2839, 79, true, "KDED", "general_aviation"],
  ["KXFL", "Flagler County Airport", "Bunnell", 29.4674, -81.2063, 33, true, "KXFL", "general_aviation"],
  ["KFXE", "Fort Lauderdale Executive Airport", "Fort Lauderdale", 26.1973, -80.1707, 13, true, "KFXE", "general_aviation"],
  ["KSFB", "Orlando Sanford International", "Sanford", 28.7776, -81.2375, 55, true, "KSFB", "regional"],
  ["KORL", "Orlando Executive Airport", "Orlando", 28.5455, -81.3329, 113, true, "KORL", "general_aviation"],
  ["KEVB", "New Smyrna Beach Municipal Airport", "New Smyrna Beach", 29.0557, -80.9489, 10, true, "KEVB", "general_aviation"],
  ["KOMN", "Ormond Beach Municipal Airport", "Ormond Beach", 29.3011, -81.1138, 29, false, "KDAB", "general_aviation"],
  ["KSGJ", "Northeast Florida Regional Airport", "St. Augustine", 29.9593, -81.3397, 10, true, "KSGJ", "regional"],
  ["KGNV", "Gainesville Regional Airport", "Gainesville", 29.6901, -82.2718, 152, true, "KGNV", "regional"],
  ["KTLH", "Tallahassee International", "Tallahassee", 30.3965, -84.3503, 81, true, "KTLH", "major"],
  ["KPNS", "Pensacola International Airport", "Pensacola", 30.4734, -87.1866, 121, true, "KPNS", "major"],
  ["KECP", "Northwest Florida Beaches International", "Panama City", 30.3571, -85.7956, 69, true, "KECP", "regional"],
  ["KVPS", "Destin-Fort Walton Beach Airport", "Valparaiso", 30.4832, -86.5254, 87, true, "KVPS", "regional"],
  ["KPGD", "Punta Gorda Airport", "Punta Gorda", 26.9202, -81.9905, 23, true, "KPGD", "regional"],
  ["KEYW", "Key West International", "Key West", 24.5561, -81.7596, 3, true, "KEYW", "regional"],
  ["KMTH", "Florida Keys Marathon International", "Marathon", 24.7261, -81.0514, 5, true, "KMTH", "general_aviation"],
  ["KFMY", "Page Field", "Fort Myers", 26.5866, -81.8633, 17, true, "KFMY", "general_aviation"],
  ["KOPF", "Miami-Opa Locka Executive Airport", "Opa-locka", 25.9070, -80.2784, 8, true, "KOPF", "regional"],
  ["KTMB", "Miami Executive Airport", "Miami", 25.6479, -80.4328, 8, true, "KTMB", "regional"],
  ["KPMP", "Pompano Beach Airpark", "Pompano Beach", 26.2471, -80.1111, 21, true, "KPMP", "general_aviation"],
  ["KBCT", "Boca Raton Airport", "Boca Raton", 26.3785, -80.1077, 13, true, "KBCT", "general_aviation"],
  ["KMCF", "MacDill AFB", "Tampa", 27.8493, -82.5212, 14, false, "KTPA", "military"],
  ["KCGC", "Crystal River-Captain Tom Davis Field", "Crystal River", 28.8676, -82.5713, 9, false, "KGNV", "general_aviation"],
  ["KINF", "Inverness Airport", "Inverness", 28.8036, -82.3183, 63, false, "KOCF", "general_aviation"],
  ["KGIF", "Winter Haven Regional Airport", "Winter Haven", 28.0634, -81.7541, 145, true, "KGIF", "general_aviation"],
  ["KTPF", "Peter O. Knight Airport", "Tampa", 27.9156, -82.4493, 8, true, "KTPF", "general_aviation"],
];

const roleHintsByType = {
  major: ["origin", "destination", "alternate", "precautionary_field"],
  regional: ["origin", "destination", "alternate", "precautionary_field"],
  general_aviation: ["origin", "destination", "alternate", "precautionary_field"],
  military: ["alternate"],
};

const smallFieldChecks = [
  "runway_length_and_surface",
  "NOTAMs",
  "lighting",
  "vertiport_or_charging_availability",
];

export const FLORIDA_AIRPORTS = Object.fromEntries(
  airportRows.map(
    ([icao, name, city, lat, lon, elevation_ft, has_metar_sensor, metar_station_id, type]) => [
      icao,
      {
        icao,
        name,
        city,
        lat,
        lon,
        elevation_ft,
        has_metar_sensor,
        metar_station_id,
        role_hints: roleHintsByType[type],
        facility_size: type === "major"
          ? "large"
          : type === "regional" || type === "military"
            ? "medium"
            : "small",
        facility_type: type,
        ...(type === "general_aviation" || type === "military"
          ? { unmodeled_checks_required: smallFieldChecks }
          : {}),
      },
    ]
  )
);

export function getAirport(icao) {
  return FLORIDA_AIRPORTS[String(icao || "").toUpperCase()] || null;
}
