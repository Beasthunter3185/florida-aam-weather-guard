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
];

const roleHintsByType = {
  major: ["origin", "destination", "alternate", "precautionary_field"],
  regional: ["origin", "destination", "alternate", "precautionary_field"],
  general_aviation: ["origin", "destination", "alternate", "precautionary_field"],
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
        ...(type === "general_aviation"
          ? { unmodeled_checks_required: smallFieldChecks }
          : {}),
      },
    ]
  )
);

export function getAirport(icao) {
  return FLORIDA_AIRPORTS[String(icao || "").toUpperCase()] || null;
}
