// Solar position & sunrise/sunset calculations.
// Based on the astronomical formulas from https://aa.quae.nl/en/reken/zonpositie.html
// (the same approach used by the SunCalc library). Accuracy is well within
// what a phone's compass and gyroscope can resolve (~0.1–0.3°).

const PI = Math.PI;
const rad = PI / 180;
const dayMs = 86400000;
const J1970 = 2440588;
const J2000 = 2451545;
const e = rad * 23.4397; // obliquity of the Earth

const toJulian = (date) => date.valueOf() / dayMs - 0.5 + J1970;
const fromJulian = (j) => new Date((j + 0.5 - J1970) * dayMs);
const toDays = (date) => toJulian(date) - J2000;

const rightAscension = (l, b) =>
  Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l));
const declination = (l, b) =>
  Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l));

// Azimuth measured from SOUTH, westward positive (converted below).
const azimuthS = (H, phi, dec) =>
  Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
const altitude = (H, phi, dec) =>
  Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));

const siderealTime = (d, lw) => rad * (280.16 + 360.9856235 * d) - lw;
const solarMeanAnomaly = (d) => rad * (357.5291 + 0.98560028 * d);

function eclipticLongitude(M) {
  const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const P = rad * 102.9372; // perihelion of the Earth
  return M + C + P + PI;
}

function sunCoords(d) {
  const M = solarMeanAnomaly(d);
  const L = eclipticLongitude(M);
  return { dec: declination(L, 0), ra: rightAscension(L, 0) };
}

// Atmospheric refraction (Sæmundsson), altitude in radians -> correction in radians.
function refraction(h) {
  if (h < -0.08) h = -0.08; // formula breaks down well below horizon
  return 0.0002967 / Math.tan(h + 0.00312536 / (h + 0.08901179));
}

/**
 * Sun position for a moment and place.
 * @returns {{azimuth:number, altitude:number}} degrees; azimuth is a compass
 *   bearing (0 = north, 90 = east), altitude is apparent (refraction applied).
 */
export function getSunPosition(date, lat, lon) {
  const lw = rad * -lon;
  const phi = rad * lat;
  const d = toDays(date);
  const c = sunCoords(d);
  const H = siderealTime(d, lw) - c.ra;
  let h = altitude(H, phi, c.dec);
  h += refraction(h);
  const az = azimuthS(H, phi, c.dec) / rad + 180;
  return { azimuth: ((az % 360) + 360) % 360, altitude: h / rad };
}

// ---- Sunrise / sunset ----
const J0 = 0.0009;
const julianCycle = (d, lw) => Math.round(d - J0 - lw / (2 * PI));
const approxTransit = (Ht, lw, n) => J0 + (Ht + lw) / (2 * PI) + n;
const solarTransitJ = (ds, M, L) => J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
const hourAngle = (h, phi, d) =>
  Math.acos((Math.sin(h) - Math.sin(phi) * Math.sin(d)) / (Math.cos(phi) * Math.cos(d)));

function getSetJ(h, lw, phi, dec, n, M, L) {
  const w = hourAngle(h, phi, dec);
  const a = approxTransit(w, lw, n);
  return solarTransitJ(a, M, L);
}

const validDate = (d) => (isNaN(d.valueOf()) ? null : d);

/**
 * Key times for the (local) day containing `date`.
 * Values are Date objects, or null when the event doesn't happen
 * (polar day / polar night).
 */
export function getSunTimes(date, lat, lon) {
  // Use local noon so we always describe the calendar day the user picked.
  const noonLocal = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
  const lw = rad * -lon;
  const phi = rad * lat;
  const d = toDays(noonLocal);
  const n = julianCycle(d, lw);
  const ds = approxTransit(0, lw, n);
  const M = solarMeanAnomaly(ds);
  const L = eclipticLongitude(M);
  const dec = declination(L, 0);
  const Jnoon = solarTransitJ(ds, M, L);

  const at = (deg) => {
    const Jset = getSetJ(deg * rad, lw, phi, dec, n, M, L);
    const Jrise = Jnoon - (Jset - Jnoon);
    return { rise: validDate(fromJulian(Jrise)), set: validDate(fromJulian(Jset)) };
  };

  const sun = at(-0.833);
  const golden = at(6);
  const civil = at(-6);
  return {
    solarNoon: fromJulian(Jnoon),
    sunrise: sun.rise,
    sunset: sun.set,
    goldenHourEnd: golden.rise,
    goldenHourStart: golden.set,
    dawn: civil.rise,
    dusk: civil.set,
  };
}
