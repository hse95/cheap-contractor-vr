# Cheap Contractor VR

Draw a bridge on a tight budget, then drive the truck across it yourself.

**Play it: https://hse95.github.io/cheap-contractor-vr/**

A WebXR game for the Meta Quest 3 browser. It also runs in any desktop browser with mouse and keyboard. Everything is generated in code (geometry, textures, sounds, music), and there is no build step.

## How it works

**1. Build.** A grid floats over the river. Connect joints with road and steel members, starting from the orange anchors. Every metre costs money and the budget is fixed. Press **Try it** and the drawing becomes a 3D bridge.

![Drawing a truss and turning it into a 3D bridge](docs/build.gif)

**2. Drive.** You sit in the truck. Members turn from green to red as they are stressed, and the dashboard shows the highest stress so far.

![Driving across from the cockpit, then the cinematic camera](docs/drive.gif)

**3. Or get wet.** If a member breaks, the bridge sags and the truck goes into the river nose first. A moment later the view switches to the outside so you can see what is left.

![A weak bridge breaks and the truck falls into the river](docs/fail.gif)

There are three levels, each with a wider gap and a heavier truck: Creek Crossing (16 m, 4 t pickup), Canyon Road (24 m, 6 t box truck), and The Big River (32 m, 11 t dump truck, with a rock pier in the middle).

## Building rules

- A member breaks when its force reaches its strength. Members longer than 3 m are weaker in compression, so short members and triangles work best.
- The deck is not a rope. Where two road members run on in a line, the joint between them can bend only 6 degrees. Hold up every deck joint with a post, a diagonal or a brace, or the deck snaps there.
- Members cannot lie on top of each other. A long member drawn over a joint is cut in two at that joint.
- A road with nothing under or over it will not carry the truck on any level. Level 2 needs the lower anchors on the banks, and level 3 needs the pier.
- A good bridge on each level costs about two thirds of the budget or more.

## Controls

### Quest 3

| Action | Control |
| --- | --- |
| Point, press buttons, draw a member | Trigger (either hand): hold on a joint, drag, release |
| Delete a member or joint | Grip while pointing at it |
| Undo / switch Road and Steel | B or Y / A or X |
| Gas / brake and reverse | Right trigger / left trigger or left grip |
| Steer | Tilt both hands like a wheel, or use a thumbstick |
| Horn / back to the drawing | A or X / hold B or Y |
| Re-centre your seat | Press a thumbstick |

With one controller, the trigger is the gas and the grip is the brake.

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
node tests/make-readme-gifs.mjs      # re-records the three animations above (needs ffmpeg)
```

The physics test also drives about 50 player-style bridges from `tests/regression.json`: trusses that must hold at every speed, and bare decks, rope decks and half-finished trusses that must fail.

Opening the page with `?test=1` builds a strong and a weak bridge on every level and drives both.

If the frame rate drops on the headset, add `?mirrors=0` to the address to turn off the live mirrors.

## Credits

Created by Dr. Sam Smith

Uses [three.js](https://threejs.org) r170 (MIT), vendored in `vendor/`.
