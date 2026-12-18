# Cheap Contractor VR

Draw a bridge on a tight budget, then drive the truck across it yourself.
A WebXR game for the Meta Quest 3 browser. It also runs in any desktop browser with mouse and keyboard.

Everything is generated in code (geometry, textures, sounds, music). No build step.

## How to play

1. **Build.** A grid floats over the river. Connect joints with road and steel members, starting from the orange anchors. Every metre costs money and the budget is fixed.
2. **Try it.** The drawing becomes a 3D bridge and you are seated in the truck.
3. **Drive.** Members turn from green to red as they are stressed. If one breaks, you get wet.

Long members are weak in compression, so use triangles. Three levels, each with a wider gap and a heavier truck.

### Quest 3

| Action | Control |
| --- | --- |
| Point, press buttons, draw a member | Trigger (either hand): hold on a joint, drag, release |
| Delete a member or joint | Grip while pointing at it |
| Undo / switch Road and Steel | B or Y / A or X |
| Gas / brake and reverse | Right trigger / left trigger |
| Steer | Tilt both hands like a wheel, or use a thumbstick |
| Horn / back to the drawing | A or X / hold B or Y |
| Re-centre your seat | Press a thumbstick |

### Desktop

| Action | Control |
| --- | --- |
| Draw a member | Drag from a joint to a grid point |
| Delete | Right-click (or the Delete tool) |
| Road, Steel, Delete, Undo | 1, 2, X, Z |
| Try it | Enter |
| Gas, brake and reverse, steer | W, S, A / D (or arrow keys) |
| Look around | Drag the mouse |
| Cinematic camera (for recording) | C |
| Autopilot, rebuild, horn | P, R, H |
| Music, vignette | M, V |

## Run locally

```
python3 -m http.server 8080
```

Open `http://localhost:8080`. On the Quest, WebXR needs HTTPS or localhost, so use GitHub Pages or forward the port with `adb reverse tcp:8080 tcp:8080`.

## GitHub Pages

Push this folder to a repository, then go to Settings → Pages → Deploy from a branch → `main` / root. Open the page in the Quest browser and press **Enter VR**.

## Tests

```
node tests/physics.test.mjs          # truss simulation, no browser needed
npm i -D playwright iwer && npx playwright install chromium
node tests/browser.test.mjs          # desktop play-through, ?test=1, emulated Quest 3 session
```

Opening the page with `?test=1` builds a strong and a weak bridge on every level and drives both.

If the frame rate drops on the headset, add `?mirrors=0` to the address to turn off the live mirrors.

## Credits

Created by Dr. Sam Smith

Uses [three.js](https://threejs.org) r170 (MIT), vendored in `vendor/`.
