export const FLORIDA_BOUNDARY_POLYGONS = [
  [
    [-87.63, 30.99],
    [-84.55, 30.99],
    [-84.55, 29.65],
    [-87.63, 29.65],
    [-87.63, 30.99],
  ],
  [
    [-82.95, 30.75],
    [-81.05, 30.75],
    [-80.05, 28.40],
    [-80.00, 27.15],
    [-80.20, 25.70],
    [-80.75, 24.55],
    [-81.45, 24.55],
    [-81.90, 25.60],
    [-82.85, 27.30],
    [-83.15, 29.20],
    [-82.95, 30.75],
  ],
  [
    [-80.45, 25.12],
    [-80.30, 24.90],
    [-80.20, 24.65],
    [-80.35, 24.45],
    [-80.55, 24.25],
    [-81.20, 24.55],
    [-81.60, 24.90],
    [-81.30, 25.15],
    [-80.45, 25.12],
  ],
  [
    [-81.20, 25.30],
    [-80.55, 26.10],
    [-80.00, 26.10],
    [-80.00, 24.45],
    [-81.20, 24.45],
    [-81.20, 25.30],
  ],
];

export function pointInPolygon(point, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects =
      yi > point.lat !== yj > point.lat &&
      point.lon <
        ((xj - xi) * (point.lat - yi)) /
          ((yj - yi) || Number.EPSILON) +
          xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function pointInFloridaBoundary(lat, lon) {
  const point = { lat, lon };
  return FLORIDA_BOUNDARY_POLYGONS.some((polygon) =>
    pointInPolygon(point, polygon)
  );
}
