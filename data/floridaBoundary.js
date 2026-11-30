export const FLORIDA_BOUNDS = {
  minLat: 24.25,
  maxLat: 31.10,
  minLon: -87.65,
  maxLon: -79.70,
};

export const FLORIDA_BOUNDARY_POLYGONS = [
  [
    [-87.63, 31.00],
    [-84.89, 31.00],
    [-81.00, 31.00],
    [-80.88, 30.70],
    [-81.18, 30.28],
    [-81.45, 29.82],
    [-81.05, 29.57],
    [-80.67, 28.68],
    [-80.55, 27.90],
    [-80.17, 26.97],
    [-80.09, 26.24],
    [-80.12, 25.78],
    [-80.20, 25.12],
    [-80.32, 25.05],
    [-80.90, 24.76],
    [-81.25, 24.55],
    [-81.78, 24.55],
    [-81.98, 25.12],
    [-82.15, 26.10],
    [-82.50, 26.95],
    [-82.80, 27.45],
    [-82.66, 27.88],
    [-82.84, 28.20],
    [-82.74, 28.56],
    [-83.05, 29.12],
    [-83.56, 29.38],
    [-83.95, 29.72],
    [-84.38, 29.89],
    [-84.82, 29.94],
    [-85.18, 29.70],
    [-85.55, 29.76],
    [-85.95, 30.05],
    [-86.48, 30.30],
    [-87.12, 30.38],
    [-87.43, 30.68],
    [-87.63, 31.00],
  ],
  [
    [-81.78, 24.55],
    [-81.40, 24.55],
    [-81.10, 24.65],
    [-80.82, 24.75],
    [-80.55, 24.98],
    [-80.35, 25.10],
    [-80.22, 25.12],
    [-80.10, 25.30],
    [-80.25, 25.45],
    [-80.55, 25.40],
    [-80.85, 25.20],
    [-81.20, 24.92],
    [-81.78, 24.55],
  ],
];

export function pointInPolygon(point, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const cross =
      (point.lon - xi) * (yj - yi) -
      (point.lat - yi) * (xj - xi);
    const onSegment =
      Math.abs(cross) < 1e-10 &&
      point.lon >= Math.min(xi, xj) - 1e-10 &&
      point.lon <= Math.max(xi, xj) + 1e-10 &&
      point.lat >= Math.min(yi, yj) - 1e-10 &&
      point.lat <= Math.max(yi, yj) + 1e-10;
    if (onSegment) return true;
  }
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
