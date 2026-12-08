import { getSunPosition, getSunTimes } from './sun.js';

// ============================================================================
// Coordinate conventions
//   World frame (ENU): +X = East, +Y = North, +Z = Up.
//   Device frame (W3C DeviceOrientation): +X = right of screen, +Y = top of
//   screen, +Z = out of the screen towards the user. The back camera looks
//   along -Z.
//   A quaternion `view` maps screen-frame vectors to world vectors.
// ============================================================================

const APP_VERSION = '1.9';
const DEG = Math.PI / 180;
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrap360 = (a) => ((a % 360) + 360) % 360;
const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

// ---------- Quaternion helpers ({w,x,y,z}) ----------
const qAxis = (ax, ay, az, angle) => {
  const s = Math.sin(angle / 2);
  return { w: Math.cos(angle / 2), x: ax * s, y: ay * s, z: az * s };
};
const qMul = (a, b) => ({
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
});
const qConj = (q) => ({ w: q.w, x: -q.x, y: -q.y, z: -q.z });
const qNorm = (q) => {
  const n = Math.hypot(q.w, q.x, q.y, q.z) || 1;
  return { w: q.w / n, x: q.x / n, y: q.y / n, z: q.z / n };
};
function qRotate(q, v) {
  // v' = q * v * q^-1 (optimised form)
  const { w, x, y, z } = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}
// Angle (degrees) of the rotation between two orientations.
function qAngleDeg(a, b) {
  const d = Math.abs(a.w * b.w + a.x * b.x + a.y * b.y + a.z * b.z);
  return (2 * Math.acos(Math.min(1, d))) / DEG;
}

function qSlerp(a, b, t) {
  let { w, x, y, z } = b;
  let cos = a.w * w + a.x * x + a.y * y + a.z * z;
  if (cos < 0) { cos = -cos; w = -w; x = -x; y = -y; z = -z; }
  if (cos > 0.9995) {
    return qNorm({ w: a.w + (w - a.w) * t, x: a.x + (x - a.x) * t, y: a.y + (y - a.y) * t, z: a.z + (z - a.z) * t });
  }
  const th = Math.acos(cos);
  const s = Math.sin(th);
  const ka = Math.sin((1 - t) * th) / s;
  const kb = Math.sin(t * th) / s;
  return { w: a.w * ka + w * kb, x: a.x * ka + x * kb, y: a.y * ka + y * kb, z: a.z * ka + z * kb };
}

// W3C device orientation (intrinsic Z-X'-Y'') -> device->world quaternion
function qFromEuler(alpha, beta, gamma) {
  return qMul(qMul(qAxis(0, 0, 1, alpha * DEG), qAxis(1, 0, 0, beta * DEG)), qAxis(0, 1, 0, gamma * DEG));
}

const dirFromAzAlt = (az, alt) => {
  const a = az * DEG, h = alt * DEG;
  return [Math.sin(a) * Math.cos(h), Math.cos(a) * Math.cos(h), Math.sin(h)];
};
const azAltFromDir = (v) => ({
  az: wrap360(Math.atan2(v[0], v[1]) / DEG),
  alt: Math.asin(clamp(v[2], -1, 1)) / DEG,
});

// ---------- Persistent settings ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('sun.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sun.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// ---------- App state ----------
const state = {
  lat: store.get('lat', null),
  lon: store.get('lon', null),
  live: true,
  playing: false,
  date: new Date(),
  mode: 'drag', // 'sensor' | 'drag'
  sensorQ: null, // latest target orientation from sensors (device->world)
  sensorSource: '',
  view: qAxis(1, 0, 0, Math.PI / 2), // smoothed camera->world
  dragHeading: 180,
  dragPitch: 20,
  compassFix: 0, // iOS: relative-alpha -> true compass (deg about world Z)
  compassFixReady: false,
  headingOffset: store.get('offset', 0), // user calibration (deg)
  fov: store.get('fov', 65), // camera field of view across the long edge
  layers: Object.assign(
    { path: true, hours: true, solstice: true, horizon: true, grid: true, crosshair: true },
    store.get('layers', {})
  ),
  ui: Object.assign({ hud: true, controls: true, layers: false }, store.get('ui', {}), { settings: false }),
  forceDrag: store.get('forceDrag', false),
  cameraOn: false,
  lastSensorTime: 0,
};

const els = {
  video: $('#camera'),
  canvas: $('#overlay'),
  start: $('#start'),
  startBtn: $('#startBtn'),
  noCamBtn: $('#noCamBtn'),
  startError: $('#startError'),
  startHint: $('#startHint'),
  hud: $('#hud'),
  controls: $('#controls'),
  sunAz: $('#sunAz'),
  sunAlt: $('#sunAlt'),
  facing: $('#facing'),
  status: $('#status'),
  sunrise: $('#sunrise'),
  noon: $('#noon'),
  sunset: $('#sunset'),
  daylen: $('#daylen'),
  dateSlider: $('#dateSlider'),
  timeSlider: $('#timeSlider'),
  dateLabel: $('#dateLabel'),
  timeLabel: $('#timeLabel'),
  monthTicks: $('#monthTicks'),
  nowBtn: $('#nowBtn'),
  playBtn: $('#playBtn'),
  settings: $('#settings'),
  settingsBtn: $('#settingsBtn'),
  latInput: $('#latInput'),
  lonInput: $('#lonInput'),
  applyLoc: $('#applyLoc'),
  gpsLoc: $('#gpsLoc'),
  locHint: $('#locHint'),
  alignBtn: $('#alignBtn'),
  resetCal: $('#resetCal'),
  offsetSlider: $('#offsetSlider'),
  offsetLabel: $('#offsetLabel'),
  adjustBtn: $('#adjustBtn'),
  calibBar: $('#calibBar'),
  calibDone: $('#calibDone'),
  fovSlider: $('#fovSlider'),
  fovLabel: $('#fovLabel'),
  layers: $('#layers'),
  toolbar: $('#toolbar'),
  toolTime: $('#toolTime'),
  dragToggle: $('#dragToggle'),
  toast: $('#toast'),
};
const ctx = els.canvas.getContext('2d');

// ---------- Utilities ----------
let toastTimer;
function toast(msg, ms = 2600) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), ms);
}

const fmtTime = (d) => (d ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—');
const fmtDate = (d) => d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const compassName = (az) => COMPASS[Math.round(wrap360(az) / 22.5) % 16];
const hasLocation = () => state.lat != null && state.lon != null;

function dayOfYear(d) {
  return Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(d.getFullYear(), 0, 0)) / 86400000);
}
const daysInYear = (y) => ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 366 : 365);

// ============================================================================
// Time & date sliders
// ============================================================================
function buildMonthTicks() {
  const names = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
  els.monthTicks.innerHTML = names.map((n) => `<i>${n}</i>`).join('');
}

function syncSlidersFromDate() {
  const d = state.date;
  els.dateSlider.max = daysInYear(d.getFullYear());
  els.dateSlider.value = dayOfYear(d);
  els.timeSlider.value = d.getHours() * 60 + d.getMinutes();
  updateLabels();
}

function dateFromSliders() {
  const year = state.date.getFullYear();
  const doy = +els.dateSlider.value;
  const mins = +els.timeSlider.value;
  return new Date(year, 0, doy, Math.floor(mins / 60), mins % 60);
}

function setLive(on) {
  state.live = on;
  els.nowBtn.classList.toggle('active', on);
  els.nowBtn.textContent = on ? '● Live now' : '↺ Now';
  updateLabels();
  if (on) {
    setPlaying(false);
    state.date = new Date();
    syncSlidersFromDate();
  }
}

function setPlaying(on) {
  state.playing = on;
  els.playBtn.classList.toggle('active', on);
  els.playBtn.textContent = on ? '❚❚ Pause' : '▶ Play day';
  if (on && state.live) {
    state.live = false;
    els.nowBtn.classList.remove('active');
    els.nowBtn.textContent = '↺ Now';
  }
}

function onSliderInput() {
  if (state.live) setLive(false);
  state.date = dateFromSliders();
  updateLabels();
}

function updateLabels() {
  const d = state.date;
  els.dateLabel.textContent = fmtDate(d);
  els.timeLabel.textContent = fmtTime(d);
  els.toolTime.textContent = state.live ? 'Live' : fmtTime(d);
  if (!hasLocation()) return;
  const t = getSunTimes(d, state.lat, state.lon);
  els.sunrise.textContent = fmtTime(t.sunrise);
  els.noon.textContent = fmtTime(t.solarNoon);
  els.sunset.textContent = fmtTime(t.sunset);
  if (t.sunrise && t.sunset) {
    const mins = Math.round((t.sunset - t.sunrise) / 60000);
    els.daylen.textContent = `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
  } else {
    const noonAlt = getSunPosition(t.solarNoon, state.lat, state.lon).altitude;
    els.daylen.textContent = noonAlt > 0 ? '24h' : '0h';
    if (!t.sunrise) els.sunrise.textContent = noonAlt > 0 ? 'none' : '—';
    if (!t.sunset) els.sunset.textContent = noonAlt > 0 ? 'none' : '—';
  }
}

// ============================================================================
// Location
// ============================================================================
function setLocation(lat, lon, source) {
  state.lat = lat;
  state.lon = lon;
  store.set('lat', lat);
  store.set('lon', lon);
  els.latInput.value = lat.toFixed(4);
  els.lonInput.value = lon.toFixed(4);
  els.locHint.textContent = `Using ${source}: ${lat.toFixed(4)}°, ${lon.toFixed(4)}°`;
  pathCache.key = '';
  updateLabels();
  updateStatus();
  updateLocSummary();
}

async function permissionState(name) {
  try { return (await navigator.permissions.query({ name })).state; } catch { return 'unknown'; }
}

// Live location: follow the phone's position while the app is open.
// Only moves of more than ~50 m update the sky (saves battery & redraws).
let geoWatch = null;
const distM = (la1, lo1, la2, lo2) => {
  const R = 6371000, dLa = (la2 - la1) * DEG, dLo = (lo2 - lo1) * DEG;
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(la1 * DEG) * Math.cos(la2 * DEG) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
};

function followGPS(announce = false) {
  store.set('manualLoc', false);
  if (!('geolocation' in navigator)) {
    toast('GPS not available — enter your location in Settings');
    if (!hasLocation()) setLocation(51.4779, -0.0015, 'default (Greenwich)');
    return;
  }
  if (geoWatch != null) navigator.geolocation.clearWatch(geoWatch);
  els.locHint.textContent = 'Locating…';
  let first = true;
  geoWatch = navigator.geolocation.watchPosition(
    (p) => {
      const { latitude: la, longitude: lo, accuracy } = p.coords;
      state.gpsAccuracy = accuracy;
      state.gpsLive = true;
      if (first || !hasLocation() || distM(state.lat, state.lon, la, lo) > 50) {
        setLocation(la, lo, 'live GPS');
        store.set('locTime', Date.now());
        if (first && announce) toast('📍 Following your location');
      }
      first = false;
      updateLocSummary();
    },
    (err) => {
      state.gpsLive = false;
      const msg = err.code === 1
        ? 'Location access is off — using your saved location'
        : 'Waiting for GPS — using your saved location';
      els.locHint.textContent = msg;
      if (announce || !hasLocation()) toast(msg, 3500);
      if (!hasLocation()) setLocation(51.4779, -0.0015, 'default (Greenwich)');
      updateLocSummary();
    },
    { enableHighAccuracy: false, maximumAge: 30000, timeout: 30000 }
  );
}

function stopGPS() {
  if (geoWatch != null) navigator.geolocation.clearWatch(geoWatch);
  geoWatch = null;
  state.gpsLive = false;
}

function updateLocSummary() {
  const el = document.getElementById('locSummary');
  if (!el) return;
  if (!hasLocation()) { el.textContent = 'not set'; return; }
  const src = state.gpsLive ? `GPS ±${Math.round(state.gpsAccuracy || 0)} m` : store.get('manualLoc', false) ? 'manual' : 'saved';
  el.textContent = `${state.lat.toFixed(3)}, ${state.lon.toFixed(3)} · ${src}`;
}

// ============================================================================
// Camera
// ============================================================================
async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera API not available (the page must be served over HTTPS).');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  els.video.srcObject = stream;
  await els.video.play().catch(() => {});
  state.cameraOn = true;
}

// ============================================================================
// Motion sensors
// ============================================================================
const screenAngle = () => (screen.orientation && typeof screen.orientation.angle === 'number'
  ? screen.orientation.angle
  : typeof window.orientation === 'number' ? window.orientation : 0);

async function requestSensorPermission() {
  // iOS 13+ requires an explicit permission prompt triggered by a user gesture.
  const DOE = window.DeviceOrientationEvent;
  if (DOE && typeof DOE.requestPermission === 'function') {
    const res = await DOE.requestPermission();
    if (res === 'denied') throw new Error('Motion sensor permission was denied.');
  }
}

function forwardOf(q) {
  return azAltFromDir(qRotate(q, [0, 0, -1]));
}

function handleOrientation(e, absoluteEvent) {
  if (e.alpha == null || e.beta == null || e.gamma == null) return;
  let q = qFromEuler(e.alpha, e.beta, e.gamma);

  const iosHeading = typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading) ? e.webkitCompassHeading : null;
  if (iosHeading != null) {
    // iOS: alpha is relative to an arbitrary start; webkitCompassHeading is a
    // tilt-compensated compass heading. When the phone is flat it describes the
    // top edge; when upright it describes where the back camera points.
    // Work out the rotation about the vertical axis that maps our relative
    // orientation onto the compass, and low-pass it to kill jitter.
    //
    // The compass lags behind the gyroscope while the phone turns. Feeding
    // those lagging readings into the correction made the whole overlay
    // slowly slide sideways after each turn, so only learn from the compass
    // while the phone is held fairly still, and only when it is accurate.
    const now = performance.now();
    // Compare with the reading ~0.3 s ago (single-event rates are dominated
    // by sensor jitter and the compass's stepwise updates).
    const hist = (state.compassHist ||= []);
    hist.push({ t: now, q, h: iosHeading });
    while (hist.length > 2 && now - hist[1].t > 300) hist.shift();
    const old = hist[0];
    const dt = Math.max(0.05, (now - old.t) / 1000);
    const turnRate = qAngleDeg(old.q, q) / dt;
    const headRate = Math.abs(wrap180(iosHeading - old.h)) / dt;
    // "Settled" = phone still AND compass no longer catching up, for 0.4 s.
    if (now - old.t < 150 || turnRate > 12 || headRate > 15) state.unsettledAt = now;
    const settled = now - (state.unsettledAt || 0) > 400;
    const acc = typeof e.webkitCompassAccuracy === 'number' ? e.webkitCompassAccuracy : null;
    state.compassAcc = acc;
    const trustworthy = acc == null || (acc >= 0 && acc <= 25);

    const flat = Math.abs(e.beta) < 35 && Math.abs(e.gamma) < 35;
    const upright = Math.abs(e.beta) > 55 || Math.abs(e.gamma) > 55;
    if (flat || upright) {
      const ref = flat ? azAltFromDir(qRotate(q, [0, 1, 0])) : forwardOf(q);
      const fix = wrap180(ref.az - iosHeading);
      if (!state.compassFixReady) {
        state.compassFix = fix;
        state.compassFixReady = true;
      } else if (trustworthy && settled) {
        // Big disagreement (e.g. after calibration): converge faster.
        const err = wrap180(fix - state.compassFix);
        state.compassFix += err * (Math.abs(err) > 10 ? 0.05 : 0.015);
      }
    }
    q = qMul(qAxis(0, 0, 1, state.compassFix * DEG), q);
    state.sensorSource = 'iOS compass';
  } else if (absoluteEvent || e.absolute) {
    state.sensorSource = 'absolute compass';
  } else {
    state.sensorSource = 'relative (no compass) — calibrate to the sun';
  }

  const first = !state.sensorQ;
  state.sensorQ = q;
  state.lastSensorTime = performance.now();
  if (first && state.mode === 'drag' && !state.forceDrag && sensorsWanted) setMode('sensor');
}

let sensorsListening = false;
let sensorsWanted = false;
function listenSensors() {
  if (sensorsListening) return;
  sensorsListening = true;
  // Listen to both: Android Chrome gives true-north data on the "absolute"
  // event, iOS only fires the plain one (with webkitCompassHeading).
  let lastAbs = -1e9;
  window.addEventListener('deviceorientationabsolute', (e) => {
    if (e.alpha == null) return;
    lastAbs = performance.now();
    handleOrientation(e, true);
  });
  window.addEventListener('deviceorientation', (e) => {
    if (performance.now() - lastAbs < 1000) return; // prefer the absolute stream
    handleOrientation(e, false);
  });
}

// Resolves true as soon as real orientation data arrives, false after `ms`.
async function startSensors(ms = 1500) {
  listenSensors();
  const t0 = performance.now();
  while (!state.sensorQ && performance.now() - t0 < ms) await new Promise((r) => setTimeout(r, 100));
  return !!state.sensorQ;
}

const needsMotionPermission = () => typeof window.DeviceOrientationEvent?.requestPermission === 'function';

// Full view orientation: world-yaw calibration * device * screen rotation.
function targetView() {
  if (state.mode === 'sensor' && state.sensorQ) {
    const cal = qAxis(0, 0, 1, state.headingOffset * DEG);
    const scr = qAxis(0, 0, 1, -screenAngle() * DEG);
    return qMul(qMul(cal, state.sensorQ), scr);
  }
  // Drag mode: heading h, pitch p (equivalent to alpha=-h, beta=90+p, gamma=0)
  return qMul(qAxis(0, 0, 1, -state.dragHeading * DEG), qAxis(1, 0, 0, (90 + state.dragPitch) * DEG));
}

function setMode(mode) {
  state.mode = mode;
  updateStatus();
}

// ---------- Drag / touch look (desktop, or manual mode) ----------
function setupDrag() {
  const pointers = new Map();
  let pinchDist = 0;

  els.canvas.addEventListener('pointerdown', (e) => {
    els.canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
  });
  els.canvas.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev || state.mode !== 'drag') { if (prev) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); return; }
    if (pointers.size === 1) {
      const f = focalLength();
      state.dragHeading = wrap360(state.dragHeading - Math.atan2(e.clientX - prev.x, f) / DEG);
      state.dragPitch = clamp(state.dragPitch + Math.atan2(e.clientY - prev.y, f) / DEG, -85, 85);
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist) setFov(state.fov * (pinchDist / d));
      pinchDist = d;
    }
  });
  const end = (e) => { pointers.delete(e.pointerId); pinchDist = 0; };
  els.canvas.addEventListener('pointerup', end);
  els.canvas.addEventListener('pointercancel', end);
  els.canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (state.mode === 'drag') setFov(state.fov * Math.exp(e.deltaY * 0.001));
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (state.mode !== 'drag' || e.target.tagName === 'INPUT') return;
    const step = e.shiftKey ? 10 : 2;
    if (e.key === 'ArrowLeft') state.dragHeading = wrap360(state.dragHeading - step);
    else if (e.key === 'ArrowRight') state.dragHeading = wrap360(state.dragHeading + step);
    else if (e.key === 'ArrowUp') state.dragPitch = clamp(state.dragPitch + step, -85, 85);
    else if (e.key === 'ArrowDown') state.dragPitch = clamp(state.dragPitch - step, -85, 85);
  });
}

function setFov(v) {
  state.fov = clamp(v, 40, 110);
  els.fovSlider.value = Math.round(state.fov);
  els.fovLabel.textContent = `${Math.round(state.fov)}°`;
  store.set('fov', state.fov);
  const fs = document.getElementById('fovSummary');
  if (fs) fs.textContent = `${Math.round(state.fov)}° FOV${state.forceDrag ? ' · manual' : ''}`;
}

// ============================================================================
// Projection
// ============================================================================
let W = 0, H = 0, DPR = 1;
function isStandalone() {
  // Installed app. (A browser tab that went full screen also matches
  // display-mode: fullscreen, so that alone doesn't count.)
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true ||
    (window.matchMedia('(display-mode: fullscreen)').matches && !(document.fullscreenElement || document.webkitFullscreenElement));
}

// Probe element measuring the *large* viewport (area behind browser bars).
const lvhProbe = Object.assign(document.createElement('div'), {
  style: 'position:fixed;top:0;left:0;width:0;height:100vh;height:100lvh;visibility:hidden;pointer-events:none',
});
document.body.appendChild(lvhProbe);

// Size #app (camera + overlay) to everything the page may draw on. In a
// browser tab that includes the area behind collapsing toolbars (large
// viewport); an installed Home Screen app gets exactly its window.
function sizeApp() {
  const w = window.innerWidth;
  const h = isStandalone()
    ? window.innerHeight
    : Math.max(window.innerHeight, lvhProbe.getBoundingClientRect().height, document.documentElement.clientHeight);
  const app = document.getElementById('app');
  app.style.width = `${w}px`;
  app.style.height = `${h}px`;
}

function resize() {
  sizeApp();
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  const r = els.canvas.getBoundingClientRect();
  W = Math.round(r.width) || window.innerWidth;
  H = Math.round(r.height) || window.innerHeight;
  els.canvas.width = Math.round(W * DPR);
  els.canvas.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}

// Focal length in CSS pixels. `state.fov` is the camera's FOV across the long
// edge of the *video frame*; object-fit: cover then scales/crops it to screen.
function focalLength() {
  const v = els.video;
  if (state.cameraOn && v.videoWidth && v.videoHeight) {
    const s = Math.max(W / v.videoWidth, H / v.videoHeight);
    const long = Math.max(v.videoWidth, v.videoHeight);
    return ((long / 2) / Math.tan((state.fov / 2) * DEG)) * s;
  }
  return (Math.max(W, H) / 2) / Math.tan((state.fov / 2) * DEG);
}

let viewInv = qConj(state.view);
let F = 1;
function toCam(v) {
  const c = qRotate(viewInv, v);
  return { x: c[0], y: c[1], fwd: -c[2] };
}
function project(v, minFwd = 0.02) {
  const c = toCam(v);
  if (c.fwd < minFwd) return null;
  return { x: W / 2 + (c.x / c.fwd) * F, y: H / 2 - (c.y / c.fwd) * F, fwd: c.fwd };
}

// Draws a polyline through world directions, breaking where points go behind
// the camera or jump implausibly far across the screen.
function strokeWorldPath(dirs, maxJump = Math.max(W, H) * 1.5) {
  ctx.beginPath();
  let pen = false, last = null;
  for (const d of dirs) {
    const p = d && project(d);
    if (!p) { pen = false; last = null; continue; }
    if (pen && last && Math.hypot(p.x - last.x, p.y - last.y) > maxJump) pen = false;
    if (pen) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y);
    pen = true;
    last = p;
  }
  ctx.stroke();
}

// ============================================================================
// Sun path cache
// ============================================================================
const pathCache = { key: '', today: [], hours: [], summer: [], winter: [] };

function computePath(y, m, d) {
  const pts = [];
  for (let min = 0; min <= 1440; min += 5) {
    const t = new Date(y, m, d, 0, min);
    const p = getSunPosition(t, state.lat, state.lon);
    pts.push({ dir: dirFromAzAlt(p.azimuth, p.altitude), alt: p.altitude, min });
  }
  return pts;
}

function ensurePaths() {
  const d = state.date;
  const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}|${state.lat}|${state.lon}`;
  if (pathCache.key === key) return;
  pathCache.key = key;
  pathCache.today = computePath(d.getFullYear(), d.getMonth(), d.getDate());
  pathCache.hours = [];
  for (let h = 0; h < 24; h++) {
    const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h);
    const p = getSunPosition(t, state.lat, state.lon);
    pathCache.hours.push({ h, dir: dirFromAzAlt(p.azimuth, p.altitude), alt: p.altitude });
  }
  pathCache.summer = computePath(d.getFullYear(), 5, 21);
  pathCache.winter = computePath(d.getFullYear(), 11, 21);
}

// ============================================================================
// Rendering
// ============================================================================
function skyColor(alt) {
  // Background used when the camera is off: a sky that follows the sun.
  if (alt > 10) return ['#3a8bd6', '#9fd3ff'];
  if (alt > 0) return ['#38549a', '#f6a96b'];
  if (alt > -6) return ['#1d2552', '#c46a6a'];
  if (alt > -12) return ['#0e1433', '#3b3263'];
  return ['#050816', '#101a3a'];
}

function drawBackground(sunAlt) {
  if (state.cameraOn) {
    // Paint the camera frame ourselves: always edge-to-edge and pixel-aligned
    // with the overlay, and immune to iOS resizing the <video> layer.
    const v = els.video;
    if (v.readyState >= 2 && v.videoWidth) {
      const s = Math.max(W / v.videoWidth, H / v.videoHeight);
      const dw = v.videoWidth * s, dh = v.videoHeight * s;
      ctx.drawImage(v, (W - dw) / 2, (H - dh) / 2, dw, dh);
    } else {
      ctx.clearRect(0, 0, W, H);
    }
    return;
  }
  const [top, bottom] = skyColor(sunAlt);
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, top);
  sky.addColorStop(1, bottom);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);

  // Ground: the horizon projects to a straight line (pinhole camera), so take
  // two points on it and fill the half-plane on the ground side.
  const look = forwardOf(state.view);
  const a = project(dirFromAzAlt(look.az - 20, 0), 0.01);
  const b = project(dirFromAzAlt(look.az + 20, 0), 0.01);
  ctx.fillStyle = 'rgba(20, 28, 22, 0.92)';
  if (!a || !b) {
    if (look.alt < 0) ctx.fillRect(0, 0, W, H); // looking straight down
    return;
  }
  let dx = b.x - a.x, dy = b.y - a.y;
  const n = Math.hypot(dx, dy) || 1;
  dx /= n; dy /= n;
  // Normal pointing towards the ground: test with a point below the horizon.
  const g = project(dirFromAzAlt(look.az, -30), 0.01) || project(dirFromAzAlt(look.az, -5), 0.01);
  let nx = -dy, ny = dx;
  if (g && (g.x - a.x) * nx + (g.y - a.y) * ny < 0) { nx = -nx; ny = -ny; }
  else if (!g && ny < 0) { nx = -nx; ny = -ny; }
  const L = (W + H) * 2;
  ctx.beginPath();
  ctx.moveTo(a.x - dx * L, a.y - dy * L);
  ctx.lineTo(a.x + dx * L, a.y + dy * L);
  ctx.lineTo(a.x + dx * L + nx * L, a.y + dy * L + ny * L);
  ctx.lineTo(a.x - dx * L + nx * L, a.y - dy * L + ny * L);
  ctx.closePath();
  ctx.fill();
}

function drawGrid() {
  ctx.lineWidth = 1;
  // Altitude circles
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.setLineDash([3, 6]);
  for (const alt of [15, 30, 45, 60, 75]) {
    const dirs = [];
    for (let az = 0; az <= 360; az += 3) dirs.push(dirFromAzAlt(az, alt));
    strokeWorldPath(dirs);
  }
  // Azimuth meridians
  for (let az = 0; az < 360; az += 30) {
    const dirs = [];
    for (let alt = 0; alt <= 88; alt += 4) dirs.push(dirFromAzAlt(az, alt));
    strokeWorldPath(dirs);
  }
  ctx.setLineDash([]);
  // Altitude labels along the meridian closest to where we look
  const look = forwardOf(state.view);
  const labelAz = Math.round(look.az / 30) * 30;
  ctx.font = '600 11px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const alt of [15, 30, 45, 60, 75]) {
    const p = project(dirFromAzAlt(labelAz + 1, alt));
    if (p) ctx.fillText(`${alt}°`, p.x + 3, p.y);
  }
}

function drawHorizon() {
  const dirs = [];
  for (let az = 0; az <= 360; az += 1) dirs.push(dirFromAzAlt(az, 0));
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(125, 211, 252, 0.85)';
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 4;
  strokeWorldPath(dirs);
  ctx.shadowBlur = 0;

  // Ticks + compass labels
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  for (let az = 0; az < 360; az += 15) {
    const p = project(dirFromAzAlt(az, 0));
    if (!p || p.x < -40 || p.x > W + 40) continue;
    const major = az % 45 === 0;
    const q = project(dirFromAzAlt(az, major ? 2.5 : 1.2));
    if (q) {
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.9)';
      ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
      ctx.stroke();
    }
    const lp = project(dirFromAzAlt(az, major ? 3.5 : 2));
    if (!lp) continue;
    if (major) {
      const name = COMPASS[az / 22.5];
      ctx.font = `700 ${az % 90 === 0 ? 20 : 15}px system-ui, sans-serif`;
      ctx.fillStyle = az === 0 ? '#ff6b6b' : '#e0f2fe';
      ctx.shadowColor = 'rgba(0,0,0,0.8)';
      ctx.shadowBlur = 6;
      ctx.fillText(name, lp.x, lp.y);
      ctx.shadowBlur = 0;
    } else {
      ctx.font = '500 11px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(224, 242, 254, 0.7)';
      ctx.fillText(`${az}°`, lp.x, lp.y);
    }
  }
}

function drawSolstice() {
  const draw = (pts, color, label) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([2, 5]);
    strokeWorldPath(pts.map((p) => (p.alt > -2 ? p.dir : null)));
    ctx.setLineDash([]);
    // Label at the highest point
    const top = pts.reduce((a, b) => (b.alt > a.alt ? b : a));
    if (top.alt > 0) {
      const p = project(top.dir);
      if (p) {
        ctx.font = '600 11px system-ui, sans-serif';
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(label, p.x, p.y - 4);
      }
    }
  };
  draw(pathCache.summer, 'rgba(255, 150, 90, 0.75)', 'Jun 21');
  draw(pathCache.winter, 'rgba(150, 190, 255, 0.75)', 'Dec 21');
}

function drawSunPath(showPath, showHours) {
  const pts = pathCache.today;
  if (showPath) {
  // Below horizon: faint dashed
  ctx.lineWidth = 2;
  ctx.setLineDash([4, 6]);
  ctx.strokeStyle = 'rgba(255, 200, 61, 0.3)';
  strokeWorldPath(pts.map((p) => (p.alt <= 0 ? p.dir : null)));
  ctx.setLineDash([]);
  // Above horizon: bright glowing arc
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = 'rgba(255, 200, 61, 0.95)';
  ctx.shadowColor = 'rgba(255, 170, 0, 0.9)';
  ctx.shadowBlur = 10;
  strokeWorldPath(pts.map((p, i) => (p.alt > 0 || (pts[i + 1] && pts[i + 1].alt > 0) || (pts[i - 1] && pts[i - 1].alt > 0) ? p.dir : null)));
  ctx.shadowBlur = 0;
  }
  if (!showHours) return;

  // Hour markers
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const hp of pathCache.hours) {
    if (hp.alt < -8) continue;
    const p = project(hp.dir);
    if (!p) continue;
    const above = hp.alt > 0;
    ctx.beginPath();
    ctx.arc(p.x, p.y, above ? 4.5 : 3, 0, Math.PI * 2);
    ctx.fillStyle = above ? '#fff3c4' : 'rgba(255, 220, 140, 0.45)';
    ctx.fill();
    ctx.font = `700 ${above ? 13 : 11}px system-ui, sans-serif`;
    ctx.fillStyle = above ? '#fff' : 'rgba(255,255,255,0.5)';
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 5;
    const label = new Date(2000, 0, 1, hp.h).toLocaleTimeString([], { hour: 'numeric' });
    ctx.fillText(label, p.x, p.y - 14);
    ctx.shadowBlur = 0;
  }
}

function drawSun(sun, t) {
  const dir = dirFromAzAlt(sun.azimuth, sun.altitude);
  const p = project(dir);
  const below = sun.altitude < -0.833;
  if (p && p.x > -60 && p.x < W + 60 && p.y > -60 && p.y < H + 60) {
    const pulse = 1 + 0.06 * Math.sin(t / 400);
    const r = 22 * pulse;
    // Glow
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 3.2);
    g.addColorStop(0, below ? 'rgba(255,180,80,0.35)' : 'rgba(255,230,140,0.85)');
    g.addColorStop(0.35, below ? 'rgba(255,140,40,0.15)' : 'rgba(255,190,60,0.45)');
    g.addColorStop(1, 'rgba(255,160,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 3.2, 0, Math.PI * 2);
    ctx.fill();
    // Rays
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(t / 6000);
    ctx.strokeStyle = below ? 'rgba(255,200,100,0.4)' : 'rgba(255,220,120,0.95)';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    for (let i = 0; i < 12; i++) {
      ctx.rotate(Math.PI / 6);
      ctx.beginPath();
      ctx.moveTo(r + 6, 0);
      ctx.lineTo(r + (i % 2 ? 12 : 18), 0);
      ctx.stroke();
    }
    ctx.restore();
    // Disc
    const d = ctx.createRadialGradient(p.x - r * 0.3, p.y - r * 0.3, 1, p.x, p.y, r);
    d.addColorStop(0, '#fffbe6');
    d.addColorStop(0.6, below ? '#d98a3a' : '#ffd24a');
    d.addColorStop(1, below ? '#a0522d' : '#ff9f1c');
    ctx.fillStyle = d;
    ctx.globalAlpha = below ? 0.6 : 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.stroke();

    // Label
    ctx.font = '700 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 6;
    const lbl = `${fmtTime(state.date)}${below ? ' · below horizon' : ''}`;
    ctx.fillText(lbl, p.x, p.y + r + 22);
    ctx.shadowBlur = 0;
    return true;
  }
  drawOffscreenArrow(dir, sun);
  return false;
}

function drawOffscreenArrow(dir, sun) {
  const c = toCam(dir);
  // Direction on screen towards the sun (works even if it's behind us).
  let dx = c.x, dy = -c.y;
  if (c.fwd < 0 && Math.hypot(dx, dy) < 1e-3) dy = 1;
  const len = Math.hypot(dx, dy) || 1;
  dx /= len; dy /= len;
  const margin = 46;
  const { top: topPad, bottom: botPad } = uiInsets();
  const cx = W / 2, cy = H / 2;
  const kx = dx !== 0 ? ((dx > 0 ? W - margin : margin) - cx) / dx : Infinity;
  const ky = dy !== 0 ? ((dy > 0 ? H - botPad : topPad) - cy) / dy : Infinity;
  const k = Math.max(0, Math.min(kx, ky));
  const x = cx + dx * k, y = cy + dy * k;
  const ang = Math.atan2(dy, dx);

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.fillStyle = 'rgba(255, 200, 61, 0.95)';
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 8;
  ctx.beginPath();
  ctx.moveTo(22, 0);
  ctx.lineTo(-10, -15);
  ctx.lineTo(-4, 0);
  ctx.lineTo(-10, 15);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  const look = forwardOf(state.view);
  const turn = wrap180(sun.azimuth - look.az);
  ctx.font = '700 13px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,0.9)';
  ctx.shadowBlur = 6;
  const lx = clamp(x - dx * 52, 60, W - 60);
  const ly = clamp(y - dy * 36, topPad - 10, H - 40);
  const tilt = sun.altitude - look.alt;
  const text = Math.abs(turn) < 12
    ? `☀ ${Math.abs(Math.round(tilt))}° ${tilt >= 0 ? '↑' : '↓'}`
    : `☀ ${Math.abs(Math.round(turn))}° ${turn >= 0 ? '→' : '←'}`;
  ctx.fillText(text, lx, ly);
  ctx.shadowBlur = 0;
}

// Screen space covered by visible panels, so the off-screen arrow avoids them.
let insetCache = { t: 0, top: 60, bottom: 90 };
function uiInsets() {
  const now = performance.now();
  if (now - insetCache.t < 250) return insetCache;
  let top = 50, bottom = 60;
  {
    for (const el of [els.hud]) if (!el.hidden) top = Math.max(top, el.getBoundingClientRect().bottom + 30);
    for (const el of [els.controls, els.layers, els.settings, els.toolbar]) {
      if (el.hidden) continue;
      const r = el.getBoundingClientRect();
      if (r.width && r.width < W * 0.6 && r.left > W / 2) continue; // side panel (landscape)
      if (r.height) bottom = Math.max(bottom, H - r.top + 30);
    }
  }
  bottom = Math.min(bottom, H * 0.55);
  insetCache = { t: now, top, bottom };
  return insetCache;
}

function drawCrosshair() {
  const cx = W / 2, cy = H / 2;
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx - 14, cy); ctx.lineTo(cx - 5, cy);
  ctx.moveTo(cx + 5, cy); ctx.lineTo(cx + 14, cy);
  ctx.moveTo(cx, cy - 14); ctx.lineTo(cx, cy - 5);
  ctx.moveTo(cx, cy + 5); ctx.lineTo(cx, cy + 14);
  ctx.stroke();
}

// ============================================================================
// Main loop
// ============================================================================
let lastFrame = performance.now();
let lastHud = 0;

function frame(t) {
  const dt = Math.min(0.1, (t - lastFrame) / 1000);
  lastFrame = t;

  // Time progression
  if (state.live) {
    const now = new Date();
    if (now.getMinutes() !== state.date.getMinutes() || now.getDate() !== state.date.getDate()) {
      state.date = now;
      syncSlidersFromDate();
    } else {
      state.date = now;
    }
  } else if (state.playing) {
    // One hour of sun movement per second
    const next = new Date(state.date.getTime() + dt * 3600 * 1000);
    // Loop within the selected day
    if (next.getDate() !== state.date.getDate()) {
      next.setTime(new Date(state.date.getFullYear(), state.date.getMonth(), state.date.getDate()).getTime());
    }
    state.date = next;
    syncSlidersFromDate();
  }

  // Orientation (smoothed)
  const target = targetView();
  state.view = qSlerp(state.view, target, state.mode === 'sensor' ? 0.22 : 0.5);
  viewInv = qConj(state.view);
  F = focalLength();

  if (!hasLocation()) {
    drawBackground(-20);
    drawHorizon();
    drawCrosshair();
    requestAnimationFrame(frame);
    return;
  }

  ensurePaths();
  const sun = getSunPosition(state.date, state.lat, state.lon);

  drawBackground(sun.altitude);
  const L = state.layers;
  if (L.grid) drawGrid();
  if (L.horizon) drawHorizon();
  if (L.solstice) drawSolstice();
  drawSunPath(L.path, L.hours);
  drawSun(sun, t);
  if (L.crosshair) drawCrosshair();

  if (t - lastHud > 120) {
    lastHud = t;
    els.sunAz.textContent = `${sun.azimuth.toFixed(1)}° ${compassName(sun.azimuth)}`;
    els.sunAlt.textContent = `${sun.altitude.toFixed(1)}°`;
    const look = forwardOf(state.view);
    els.facing.textContent = `${Math.round(look.az)}° ${compassName(look.az)}`;
    if (state.mode === 'sensor' && t - state.lastSensorTime > 3000) {
      els.status.textContent = '⚠︎ Motion sensors stopped responding';
    }
  }

  requestAnimationFrame(frame);
}

function updateStatus() {
  const parts = [];
  if (hasLocation()) parts.push(`📍 ${state.lat.toFixed(2)}°, ${state.lon.toFixed(2)}°`);
  if (state.mode === 'sensor') parts.push(`🧭 ${state.sensorSource || 'sensors'}`);
  else parts.push('🖐 drag to look');
  if (!state.cameraOn) parts.push('no camera');
  els.status.textContent = parts.join('  ·  ');
}

// ============================================================================
// Startup
// ============================================================================
// Things browsers only allow inside a tap (fullscreen, iOS motion
// permission) run on the next tap anywhere.
const gestureTasks = new Map();
let gestureUsedAt = 0;
function onNextTap(key, fn) { gestureTasks.set(key, fn); }
document.addEventListener('click', () => {
  if (!gestureTasks.size) return;
  gestureUsedAt = performance.now();
  const tasks = [...gestureTasks.values()];
  gestureTasks.clear();
  for (const fn of tasks) fn();
}, true);

async function launch(withCamera, fromTap) {
  els.startError.hidden = true;
  const problems = [];
  store.set('started', { camera: withCamera });

  // Motion permission (iOS) and fullscreen must be requested synchronously
  // inside the tap, so kick them off before awaiting anything else.
  let permError = '';
  sensorsWanted = withCamera && !state.forceDrag;
  const sensorPerm = fromTap && sensorsWanted
    ? requestSensorPermission().catch((e) => { permError = e.message; })
    : Promise.resolve();
  if (fromTap) enterFullscreen();
  else onNextTap('fs', enterFullscreen);

  els.start.classList.add('hidden');
  els.toolbar.hidden = false;
  applyUi();

  if (hasLocation()) setLocation(state.lat, state.lon, 'saved location');
  // Location follows the phone (asked for on the first start along with
  // camera and motion), unless the user typed coordinates in Settings.
  if (store.get('manualLoc', false)) updateLocSummary();
  else followGPS(false);

  if (withCamera) {
    try {
      await startCamera();
    } catch (e) {
      problems.push(e.name === 'NotAllowedError'
        ? 'Camera blocked — allow it in your browser\'s site settings.'
        : `Camera: ${e.message}`);
    }
  }
  await sensorPerm;

  let sensorsOk = false;
  // Some browsers report "denied"/"prompt" yet still deliver events, so we
  // always listen and decide based on whether real data arrives.
  if (sensorsWanted) sensorsOk = await startSensors();
  if (!state.sensorQ) setMode('drag');
  sensorsOk = !!state.sensorQ;

  if (!sensorsOk && hasLocation()) {
    const s = getSunPosition(state.date, state.lat, state.lon);
    state.dragHeading = s.azimuth;
    state.dragPitch = clamp(s.altitude, -10, 60);
  }

  if (!sensorsOk && sensorsWanted && needsMotionPermission() && !fromTap) {
    // iOS needs a tap before it hands out motion data.
    // (After the first approval iOS answers instantly, without a prompt.)
    onNextTap('motion', () => {
      requestSensorPermission().then(() => startSensors()).catch(() => toast('Motion access was denied'));
    });
    toast('Tap anywhere to start tracking', 3500);
  } else if (problems.length || (!sensorsOk && permError)) {
    toast([...problems, permError].filter(Boolean).join(' '), 5000);
  } else if (!sensorsOk && withCamera) {
    toast('No motion sensors found — drag to look around', 4000);
  }
  updateStatus();
}

function setOffset(v) {
  state.headingOffset = clamp(Math.round(v * 2) / 2, -45, 45);
  store.set('offset', state.headingOffset);
  els.offsetSlider.value = state.headingOffset;
  els.offsetLabel.textContent = `${state.headingOffset > 0 ? '+' : ''}${state.headingOffset.toFixed(1)}°`;
  updateSettingSummaries();
}

// Manual calibration: close the sheet and the panels so the sky is visible,
// and show a slim slider bar at the bottom instead.
let uiBeforeCalib = null;
function openCalibration() {
  togglePanel('settings', false);
  uiBeforeCalib = { ...state.ui };
  state.ui.controls = false;
  state.ui.layers = false;
  applyUi();
  els.calibBar.hidden = false;
}
function closeCalibration() {
  els.calibBar.hidden = true;
  if (uiBeforeCalib) { Object.assign(state.ui, uiBeforeCalib, { settings: false }); uiBeforeCalib = null; applyUi(); }
}

function alignToSun() {
  if (state.mode !== 'sensor') { toast('Calibration needs motion sensors'); return; }
  if (!hasLocation()) return;
  const real = getSunPosition(new Date(), state.lat, state.lon); // the *actual* sun right now
  if (real.altitude < -1) { toast('The sun is below the horizon right now — use the manual offset'); return; }
  const look = forwardOf(state.view);
  state.headingOffset = clamp(wrap180(state.headingOffset + (look.az - real.azimuth)), -45, 45);
  setOffset(state.headingOffset);
  toast(`Compass aligned (${state.headingOffset >= 0 ? '+' : ''}${state.headingOffset.toFixed(1)}°)`);
}

// ============================================================================
// Menus, panels, immersive mode & fullscreen
// ============================================================================
const PANELS = { hud: () => els.hud, controls: () => els.controls, layers: () => els.layers, settings: () => els.settings };
// These open in the same spot above the toolbar: only one at a time.
const BOTTOM_PANELS = ['controls', 'layers', 'settings'];

function applyUi() {
  for (const [name, el] of Object.entries(PANELS)) el().hidden = !state.ui[name];
  for (const btn of document.querySelectorAll('[data-toggle]')) {
    btn.classList.toggle('on', !!state.ui[btn.dataset.toggle]);
  }
  insetCache.t = 0;
}

function togglePanel(name, force) {
  if (!els.calibBar.hidden) { els.calibBar.hidden = true; uiBeforeCalib = null; }
  const on = force ?? !state.ui[name];
  state.ui[name] = on;
  if (on && BOTTOM_PANELS.includes(name)) {
    for (const other of BOTTOM_PANELS) if (other !== name) state.ui[other] = false;
  }
  if (name === 'settings') {
    if (on) updateSettingSummaries();
    else for (const d of document.querySelectorAll('#settings details.sec')) d.open = false;
  }
  store.set('ui', { hud: state.ui.hud, controls: state.ui.controls, layers: false, settings: false });
  applyUi();
}


const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
const fsSupported = () => !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);


function enterFullscreen() {
  if (fsElement() || isStandalone() || !fsSupported()) return;
  const root = document.documentElement;
  try {
    const p = (root.requestFullscreen || root.webkitRequestFullscreen).call(root, { navigationUI: 'hide' });
    p?.catch?.(() => {});
  } catch { /* not allowed here */ }
}

function setupUiMenus() {
  for (const btn of document.querySelectorAll('[data-toggle]')) {
    btn.addEventListener('click', () => togglePanel(btn.dataset.toggle));
  }
  for (const btn of document.querySelectorAll('[data-close]')) {
    btn.addEventListener('click', () => togglePanel(btn.dataset.close, false));
  }
  // Full screen is the default: if the user leaves it (e.g. back gesture),
  // go back in on their next tap.
  const onFs = () => {
    resize();
    if (!fsElement() && !els.toolbar.hidden) onNextTap('fs', enterFullscreen);
  };
  document.addEventListener('fullscreenchange', onFs);
  document.addEventListener('webkitfullscreenchange', onFs);

  // A quick tap on the AR view closes the layers menu / settings (drags/pinches don't).
  let tap = null;
  els.canvas.addEventListener('pointerdown', (e) => {
    tap = e.isPrimary ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
  });
  els.canvas.addEventListener('click', (e) => {
    if (!tap) return;
    if (performance.now() - gestureUsedAt < 50) { tap = null; return; } // tap was used to enable something
    const moved = Math.hypot(e.clientX - tap.x, e.clientY - tap.y);
    if (moved < 14 && performance.now() - tap.t < 600) {
      if (state.ui.layers) togglePanel('layers', false);
      else if (state.ui.settings) togglePanel('settings', false);
    }
    tap = null;
  });

}

function updateSettingSummaries() {
  updateLocSummary();
  const o = state.headingOffset;
  document.getElementById('offsetSummary').textContent = o ? `offset ${o > 0 ? '+' : ''}${o.toFixed(1)}°` : 'no offset';
  document.getElementById('fovSummary').textContent = `${Math.round(state.fov)}° FOV${state.forceDrag ? ' · manual' : ''}`;
  document.getElementById('verSummary').textContent = `v${APP_VERSION}`;
}

function updateDiagnostics() {
  const probe = (css) => {
    const d = document.createElement('div');
    d.style.cssText = `position:fixed;top:0;left:0;width:0;visibility:hidden;${css}`;
    document.body.appendChild(d);
    const v = getComputedStyle(d).height + (css.startsWith('padding') ? ` / ${getComputedStyle(d).paddingTop}` : '');
    d.remove();
    return v;
  };
  const inset = (side) => {
    const d = document.createElement('div');
    d.style.cssText = `position:fixed;visibility:hidden;padding-top:env(safe-area-inset-${side})`;
    document.body.appendChild(d);
    const v = getComputedStyle(d).paddingTop;
    d.remove();
    return v;
  };
  const app = document.getElementById('app').getBoundingClientRect();
  const v = els.video;
  document.getElementById('diag').textContent = [
    `version ${APP_VERSION}`,
    `standalone ${isStandalone()} (navigator.standalone=${navigator.standalone})`,
    `window ${innerWidth}×${innerHeight}  screen ${screen.width}×${screen.height}`,
    `visualViewport ${Math.round(visualViewport?.width)}×${Math.round(visualViewport?.height)}`,
    `100vh ${probe('height:100vh')}  100lvh ${probe('height:100lvh')}  100svh ${probe('height:100svh')}`,
    `safe-area top ${inset('top')} bottom ${inset('bottom')}`,
    `app layer ${Math.round(app.width)}×${Math.round(app.height)}  canvas ${W}×${H}`,
    `camera ${state.cameraOn ? `${v.videoWidth}×${v.videoHeight}` : 'off'}  sensors ${state.mode}`,
    `status-bar meta ${document.querySelector('meta[name=apple-mobile-web-app-status-bar-style]')?.content}`,
    `compass ${state.sensorSource || '–'}  accuracy ${state.compassAcc ?? '–'}  fix ${state.compassFix.toFixed(1)}°`,
    `gps ${state.gpsLive ? `live ±${Math.round(state.gpsAccuracy)} m` : 'not live'}`,
  ].join('\n');
}

function init() {
  resize();
  // Some phones report their final size a moment after launch.
  for (const ms of [300, 1000, 2500]) setTimeout(resize, ms);
  window.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => { setTimeout(resize, 150); setTimeout(resize, 600); });
  window.addEventListener('pageshow', resize);
  screen.orientation?.addEventListener?.('change', resize);

  buildMonthTicks();
  syncSlidersFromDate();

  // Settings UI initial values
  setFov(state.fov);
  setOffset(state.headingOffset);
  for (const cb of document.querySelectorAll('[data-layer]')) {
    cb.checked = !!state.layers[cb.dataset.layer];
    cb.addEventListener('change', () => {
      state.layers[cb.dataset.layer] = cb.checked;
      store.set('layers', state.layers);
    });
  }
  els.dragToggle.checked = state.forceDrag;
  if (hasLocation()) {
    els.latInput.value = state.lat.toFixed(4);
    els.lonInput.value = state.lon.toFixed(4);
  }

  // Sliders
  els.dateSlider.addEventListener('input', onSliderInput);
  els.timeSlider.addEventListener('input', onSliderInput);
  els.nowBtn.addEventListener('click', () => setLive(true));
  els.playBtn.addEventListener('click', () => setPlaying(!state.playing));

  // Settings
  els.applyLoc.addEventListener('click', () => {
    const num = (el) => parseFloat(el.value.replace(',', '.').trim());
    const lat = num(els.latInput), lon = num(els.lonInput);
    if (isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      stopGPS();
      store.set('manualLoc', true);
      setLocation(lat, lon, 'manual location');
      updateLocSummary();
      toast('Location set — GPS following is off');
    } else toast('Please enter a valid latitude (−90…90) and longitude (−180…180)');
  });
  els.gpsLoc.addEventListener('click', () => followGPS(true));
  els.alignBtn.addEventListener('click', () => { togglePanel('settings', false); alignToSun(); });
  els.resetCal.addEventListener('click', () => setOffset(0));
  els.adjustBtn.addEventListener('click', openCalibration);
  els.calibDone.addEventListener('click', closeCalibration);
  els.offsetSlider.addEventListener('input', () => setOffset(+els.offsetSlider.value));
  for (const b of document.querySelectorAll('[data-nudge]')) {
    b.addEventListener('click', () => setOffset(state.headingOffset + +b.dataset.nudge));
  }
  // Only one section open at a time (for browsers without <details name>).
  const secs = [...document.querySelectorAll('#settings details.sec')];
  for (const d of secs) {
    d.addEventListener('toggle', () => {
      if (d.open) for (const o of secs) if (o !== d) o.open = false;
      if (d.open && d.id === 'diagSec') updateDiagnostics();
    });
  }
  els.fovSlider.addEventListener('input', () => setFov(+els.fovSlider.value));
  setupUiMenus();
  els.dragToggle.addEventListener('change', async () => {
    state.forceDrag = els.dragToggle.checked;
    store.set('forceDrag', state.forceDrag);
    if (state.forceDrag) {
      const look = forwardOf(state.view);
      state.dragHeading = look.az;
      state.dragPitch = clamp(look.alt, -85, 85);
      sensorsWanted = false;
      setMode('drag');
    } else if (state.sensorQ) {
      sensorsWanted = true;
      setMode('sensor');
    } else {
      sensorsWanted = true;
      try { await requestSensorPermission(); } catch { /* ignore */ }
      setMode((await startSensors()) ? 'sensor' : 'drag');
    }
  });

  setupDrag();

  els.startBtn.addEventListener('click', () => launch(true, true));
  els.noCamBtn.addEventListener('click', () => launch(false, true));

  // Returning users skip the start screen and go straight into the AR view.
  const started = store.get('started', null);
  if (started && window.isSecureContext) launch(started.camera, false);
  else if (/iPhone|iPod/.test(navigator.userAgent) && !isStandalone()) els.startHint.hidden = false;

  // iOS stops the camera when the app is backgrounded: restart it on return.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !state.cameraOn) return;
    const track = els.video.srcObject?.getVideoTracks?.()[0];
    if (!track || track.readyState === 'ended') startCamera().catch(() => {});
    else els.video.play().catch(() => {});
  });

  if (!window.isSecureContext) {
    els.startError.hidden = false;
    els.startError.textContent = 'This page is not served over HTTPS, so the camera and sensors are blocked. Open it via https:// (or localhost).';
  }

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  requestAnimationFrame(frame);
}


init();
