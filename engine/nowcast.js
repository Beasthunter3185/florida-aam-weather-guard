function distanceNm(a, b) {
  const lat1 = a.lat * Math.PI / 180;
  const lat2 = b.lat * Math.PI / 180;
  const dLat = lat2 - lat1;
  const dLon = (b.lon - a.lon) * Math.PI / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 3440.065 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function bearingDeg(a, b) {
  const lat1 = a.lat * Math.PI / 180;
  const lat2 = b.lat * Math.PI / 180;
  const dLon = (b.lon - a.lon) * Math.PI / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function timestampMs(value) {
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function geometryCenterAndRadius(record) {
  const pairs = [];
  const visit = (value) => {
    if (
      Array.isArray(value) &&
      value.length >= 2 &&
      Number.isFinite(Number(value[0])) &&
      Number.isFinite(Number(value[1]))
    ) {
      pairs.push([Number(value[0]), Number(value[1])]);
      return;
    }
    if (Array.isArray(value)) value.forEach(visit);
  };
  visit(record?.geometry?.coordinates);
  if (!pairs.length) return null;
  const center = {
    lon: pairs.reduce((sum, pair) => sum + pair[0], 0) / pairs.length,
    lat: pairs.reduce((sum, pair) => sum + pair[1], 0) / pairs.length,
  };
  return {
    lat: center.lat,
    lon: center.lon,
    radiusNm: Math.max(
      1,
      ...pairs.map(([lon, lat]) => distanceNm(center, { lat, lon }))
    ),
  };
}

function motionKey(record) {
  const id = record?.sourceId || record?.id;
  if (id) return `${record.product || ""}:${id}`;
  return [
    record?.product || "",
    record?.hazardType || "",
    record?.minAltFt ?? "",
    record?.maxAltFt ?? "",
  ].join(":");
}

export function snapshotAdvisories(records, fetchedAt = new Date().toISOString()) {
  const sampledAt = timestampMs(fetchedAt) ?? Date.now();
  return (records || [])
    .map((record) => {
      const center = geometryCenterAndRadius(record);
      return center
        ? {
            key: motionKey(record),
            sampledAt,
            lat: center.lat,
            lon: center.lon,
            radiusNm: center.radiusNm,
            product: record.product,
            sourceId: record.sourceId || null,
            hazardType: record.hazardType || null,
            geometry: record.geometry || null,
            validFrom: record.validFrom || null,
            validTo: record.validTo || null,
          }
        : null;
    })
    .filter(Boolean);
}

export function buildAdvisoryNowcast(zones, history = [], now = Date.now()) {
  const recent = (history || []).filter(
    (sample) => now - Number(sample.sampledAt) <= 90 * 60000
  );
  return (zones || []).map((zone) => {
    const center =
      Number.isFinite(zone.lat) && Number.isFinite(zone.lon)
        ? { lat: zone.lat, lon: zone.lon, radiusNm: zone.radiusNm }
        : geometryCenterAndRadius(zone);
    if (!center) return zone;
    const key = motionKey(zone);
    const samples = recent
      .filter((sample) => sample.key === key)
      .sort((a, b) => a.sampledAt - b.sampledAt);
    const previous = samples.at(-1);
    if (!previous || now <= previous.sampledAt) {
      return {
        ...zone,
        motionConfidence: 0,
        motionStatus: "single snapshot",
        projected: false,
      };
    }
    const elapsedHours = Math.max(
      1 / 60,
      (now - previous.sampledAt) / 3600000
    );
    const speedKt = Math.min(
      60,
      Math.max(0, distanceNm(previous, center) / elapsedHours)
    );
    const headingDeg = bearingDeg(previous, center);
    const growthRateNmPerHour = Math.max(
      -8,
      Math.min(
        8,
        (center.radiusNm - previous.radiusNm) / elapsedHours
      )
    );
    const snapshotCount = samples.length + 1;
    const displacementConsistency =
      snapshotCount >= 3
        ? samples.slice(1).every((sample, index) => {
            const prior = samples[index];
            const hours =
              Math.max(1 / 60, (sample.sampledAt - prior.sampledAt) / 3600000);
            return distanceNm(prior, sample) / hours <= 60;
          })
        : snapshotCount >= 2;
    const confidence =
      snapshotCount >= 4 && displacementConsistency
        ? 0.85
        : snapshotCount >= 2 && displacementConsistency
          ? 0.6
          : 0.25;
    const oldestProjection =
      samples.length >= 2 ? samples[samples.length - 2] : null;
    let validationPositionErrorNm = null;
    if (oldestProjection && samples.length >= 3) {
      const prior = samples[samples.length - 3];
      const hours =
        (now - oldestProjection.sampledAt) / 3600000;
      const calibrationHours = Math.max(
        1 / 60,
        (oldestProjection.sampledAt - prior.sampledAt) / 3600000
      );
      const calibrationSpeed =
        distanceNm(prior, oldestProjection) / calibrationHours;
      const calibrationHeading =
        bearingDeg(prior, oldestProjection);
      const projected = projectPoint(
        oldestProjection,
        calibrationSpeed,
        calibrationHeading,
        hours
      );
      validationPositionErrorNm = Number(
        distanceNm(projected, center).toFixed(1)
      );
    }
    return {
      ...zone,
      headingDeg,
      speedKt,
      growthRateNmPerHour: Number(growthRateNmPerHour.toFixed(2)),
      motionConfidence: Number(confidence.toFixed(2)),
      motionStatus:
        growthRateNmPerHour > 0.5
          ? "growing"
          : growthRateNmPerHour < -0.5
            ? "weakening"
            : "steady",
      projected: confidence >= 0.6 && displacementConsistency,
      historySamples: snapshotCount,
      historyTrack: samples
        .slice(-6)
        .map((sample) => ({
          lat: sample.lat,
          lon: sample.lon,
          sampledAt: new Date(sample.sampledAt).toISOString(),
        })),
      uncertaintyNmAt60:
        Number((Math.max(3, 90 * 0.2 * (1 - confidence))).toFixed(1)),
      validationPositionErrorNm,
      confidenceReason:
        confidence >= 0.6
          ? `${samples.length} consistent samples`
          : "insufficient consistent samples",
    };
  });
}

function projectPoint(origin, speedKt, headingDeg, elapsedHours) {
  const heading = (Number(headingDeg) || 0) * Math.PI / 180;
  const movedNm = Math.max(0, Number(speedKt) || 0) * elapsedHours;
  return {
    lat: origin.lat + (Math.cos(heading) * movedNm) / 60,
    lon:
      origin.lon +
      (Math.sin(heading) * movedNm) /
        (60 * Math.cos(origin.lat * Math.PI / 180)),
  };
}

export function applyAdvisoryNowcastAtMinute(zone, minute = 0) {
  const elapsedHours = Math.max(0, Number(minute) || 0) / 60;
  const speedKt = Math.max(0, Number(zone?.speedKt) || 0);
  const point = projectPoint(
    zone,
    speedKt,
    Number(zone?.headingDeg) || 0,
    elapsedHours
  );
  return {
    lat: point.lat,
    lon: point.lon,
    radiusNm: Math.max(
      2,
      (Number(zone?.radiusNm) || 8) +
        (Number(zone?.growthRateNmPerHour) || 0) * elapsedHours
    ),
    uncertaintyNm:
      (Number(zone?.uncertaintyNmAt60) || 3) *
      Math.max(0.25, elapsedHours),
  };
}

export function corroborateAdvisoryNowcast(
  zones,
  { metars = [], pireps = [], now = Date.now() } = {}
) {
  const observedMetars = metars.filter((metar) =>
    typeof metar?.lat === "number" &&
    typeof metar?.lon === "number" &&
    now - (timestampMs(metar.observedAt) ?? now) <= 30 * 60000
  );
  const observedPireps = pireps.filter((pirep) =>
    typeof pirep?.lat === "number" &&
    typeof pirep?.lon === "number" &&
    now - (timestampMs(pirep.observedAt) ?? now) <= 30 * 60000
  );
  return (zones || []).map((zone) => {
    const nearbyMetars = observedMetars.filter((metar) => {
      const text = String(
        `${metar.rawOb || ""} ${metar.weather?.wxString || ""}`
      ).toUpperCase();
      return /TS|VCTS|CB|SQ|\+RA/.test(text) &&
        distanceNm(zone, metar) <= 30;
    });
    const nearbyPireps = observedPireps.filter((pirep) =>
      distanceNm(zone, pirep) <= 35 &&
      ["turbulence", "icing"].includes(pirep.hazardType)
    );
    const baseConfidence = Number(zone.motionConfidence) || 0;
    const corroborationBonus =
      Math.min(0.1, nearbyMetars.length * 0.04) +
      Math.min(0.1, nearbyPireps.length * 0.05);
    const corroboratedConfidence = Math.min(
      0.95,
      baseConfidence + corroborationBonus
    );
    return {
      ...zone,
      corroboration: {
        metar_count: nearbyMetars.length,
        pirep_count: nearbyPireps.length,
        status:
          nearbyMetars.length + nearbyPireps.length > 0
            ? "corroborated"
            : baseConfidence >= 0.6
              ? "trajectory-only"
              : "unconfirmed",
      },
      motionConfidence: Number(corroboratedConfidence.toFixed(2)),
    };
  });
}

export function summarizeNowcastValidation(zones = []) {
  const errors = zones
    .map((zone) => zone.validationPositionErrorNm)
    .filter(Number.isFinite);
  if (!errors.length) return null;
  return {
    samples: errors.length,
    mean_position_error_nm: Number(
      (errors.reduce((sum, value) => sum + value, 0) / errors.length).toFixed(1)
    ),
    max_position_error_nm: Number(Math.max(...errors).toFixed(1)),
  };
}
