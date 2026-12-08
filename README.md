# ☀ AR Sun Tracker

A web app that uses your phone's camera and motion sensors to show where the sun is in the sky, and where it will be. Two sliders let you pick any **date** and **time of day**, and the sun moves to that spot on the live camera view.

No install, no build step, no server code. It's plain HTML, CSS and JavaScript, and everything runs on your device.

## Features

- **Live AR view**: the back camera feed with the sun drawn at its real position, tracked by the gyroscope and compass.
- **Date slider** for any day of the year, and **time slider** for any minute of the day.
- **Sun path** for the chosen day, with hour markers. The part below the horizon is drawn dashed.
- **Solstice paths** (June 21 and December 21) so you can see the full range of the sun's path over the year.
- **Horizon line and compass**: N/NE/E… labels, a tick every 15°, and an altitude grid.
- **Off-screen arrow** that points toward the sun and says how far to turn or tilt.
- **Sunrise, solar noon, sunset and day length**, including midnight sun and polar night.
- **▶ Play day**: watches the sun move across the sky at one hour per second.
- **Compass calibration**: phones point to *magnetic* north, which can be 5–20° off. Point the crosshair at the real sun and tap *Align to sun*, or set the offset by hand.
- **Adjustable camera field of view**, so the overlay lines up with your camera's lens.
- **Works without a camera or motion sensors**: on a desktop you drag to look around (arrow keys and mouse wheel to zoom also work), over a sky whose colour follows the sun.
- **Full screen by default** on Android. On iPhone, use *Share → Add to Home Screen* to get the same.
- **Menu-based UI**: a small toolbar opens and closes *Info*, *Time* (the sliders), *Layers* and *Settings*. Settings is a compact list of sections that open one at a time.
- **Live GPS**: the location follows you while the app is open; entering coordinates by hand turns that off.
- **Few permission prompts**: the first Start asks for everything at once; afterwards the app opens straight into the AR view.
- **Installable PWA** that also works offline.

### Stop the browser from asking every time
Browsers decide this, not the app. You can set it once:
- **iPhone (Safari)**: open the site, tap **aA** in the address bar → **Website Settings** → set *Camera* and *Location* to **Allow**. Or go to *Settings → Apps → Safari → Camera / Location → Allow*.
- **Android (Chrome)**: tap the icon left of the address → **Permissions** → allow Camera, Location and Motion sensors.

## Running it

Browsers only allow camera and motion sensors on pages served over **HTTPS** (or `localhost`).

**Locally (desktop testing):**
```bash
python3 -m http.server 8000
# open http://localhost:8000
```

**On your phone:** host the folder on any static HTTPS host:
- **GitHub Pages**: this repo includes `.github/workflows/pages.yml`. Turn it on once under *Settings → Pages → Source: GitHub Actions*. After that, every push to `main` deploys to `https://<user>.github.io/<repo>/`.
- Netlify, Vercel or Cloudflare Pages also work. Drop in the folder; there's nothing to build.

Then open the URL on your phone, tap **Start AR**, and allow camera, motion and location access.

## Tips for accuracy

1. Move the phone in a figure-8 a few times to calibrate the compass. Stay away from metal and magnets.
2. On a sunny day, use **Settings → Align to sun** to correct the magnetic declination and compass error. ⚠︎ Never look straight at the sun.
3. If the overlay drifts as you pan, adjust the **field of view** in Settings until the horizon and sun stay fixed against the real world.

## How it works

| File | Purpose |
| --- | --- |
| `js/sun.js` | Solar position (azimuth and altitude, with refraction) and sunrise and sunset times, from standard astronomical formulas (the same ones the SunCalc library uses). |
| `js/app.js` | Camera, device orientation (Android `deviceorientationabsolute`, iOS `webkitCompassHeading`), quaternion smoothing, pinhole projection onto a canvas, UI. |
| `index.html`, `style.css` | Layout: HUD, sliders and settings sheet. |
| `sw.js`, `manifest.webmanifest` | Offline support and installing to the home screen. |

Sun directions are turned into vectors in an East-North-Up world frame. These are rotated into the camera frame using the device orientation quaternion (corrected for screen rotation and compass calibration), then projected with a focal length taken from the camera's field of view and the video's `object-fit: cover` scaling.

Times use your device's time zone.
