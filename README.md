# Cheap Contractor VR

Draw a bridge on a tight budget, then drive the truck across it yourself.

**Play it: https://hse95.github.io/cheap-contractor-vr/**

Open the link on a phone, a computer or a Meta Quest 3; the game picks the right controls by itself. Everything is generated in code (geometry, textures, sounds, music), and there is no build step.

[![Playing in VR: the bridge breaks and the truck falls into the river, with the player in the headset beside the game](docs/vr.gif)](https://youtu.be/55PHXj6u8og)

Click the animation to watch the full video on YouTube.

## How it works

**1. Build.** A grid floats over the river. Connect joints with road and steel members, starting from the orange anchors. Every metre costs money and the budget is fixed. Press **Try it** and the drawing becomes a 3D bridge.

![Drawing a truss and turning it into a 3D bridge](docs/build.gif)

**2. From 2D to 3D.** Your flat drawing is one truss. The bridge is two of them, 4.6 m apart, and they have to be tied together. You watch this from the driver's seat, stage by stage (press the gas to skip):

| Part | What it is |
| --- | --- |
| Floor beams | Cross beams under the deck, one at every deck joint |
| Bottom lateral bracing | X bracing under the deck, between the floor beams |
| Top struts | Cross beams between the two top chords, at every joint above the road |
| Top lateral bracing | X bracing between the top struts |
| Portal and sway bracing | Knee braces under the top struts, down to the posts |
| Cross frames | X bracing between the two trusses below the deck (deck trusses) |

One grid cell is 3.5 m and the trucks are about 3 m tall, so a truss one cell tall already clears the truck and gets the overhead bracing of a real through truss. The bracing is drawn only: the strength check is still the 2D truss you drew.

![The bracing goes in, seen from the driver's seat](docs/bracing.gif)

**3. Drive.** You sit in the truck. Members turn from green to red as they are stressed, and the dashboard shows the highest stress so far.

![Driving across from the cockpit, then the cinematic camera](docs/drive.gif)

**4. Or get wet.** If a member breaks, the bridge sags and the truck goes into the river nose first. A moment later the view switches to the outside so you can see what is left.

![A weak bridge breaks and the truck falls into the river](docs/fail.gif)

**5. Find out why.** The Failed panel names the member that broke first, how it failed (pulled apart in tension, crushed or buckled in compression, or a deck joint bent too far), and what to try next. **Replay** shows the last seconds from outside, in slow motion at the moment of the break.

![Slow-motion replay with the first broken member marked](docs/replay.gif)

Back at the drawing, a **stress map** colours every member by the highest stress it reached and marks the one that broke first. Point at a member to read its number. **T** or the button on the console turns the map on and off.

There are three levels, each with a wider gap and a heavier truck: Creek Crossing (28 m, 4 t pickup), Canyon Road (42 m, 6 t box truck), and The Big River (56 m, 11 t dump truck, with a rock pier in the middle).

## Stars

| Stars | What it takes | Level 1 | Level 2 | Level 3 |
| --- | --- | --- | --- | --- |
| 1 | Get across | any cost | any cost | any cost |
| 2 | Nothing breaks, on a small budget | $13,000 | $23,000 | $40,000 |
| 3 | Nothing breaks, on a smaller one | $11,500 | $19,000 | $34,500 |

The console marks both targets on the budget bar. Your best result for each level is saved in the browser and shown on the title panel. The physics test checks that three stars can be reached on every level at every speed.

## Graphics

There are two looks, switched with **G**, the Graphics button at the top right, or the Graphics button on the title panel.

- **Classic** is the flat low-poly look. It is the default on a flat screen.
- **Rich** adds moving water with sky reflections, sun glint and foam, surface grain and rock layers, cloud shadows, haze, grass, and trees that sway. It is the default in VR.

![The same drive in the Rich look](docs/rich.gif)

Rich uses no extra render passes: it is a few texture lookups inside the shaders that already draw the scene, plus about 50,000 more triangles and one more draw call. The choice is remembered separately for VR and for flat screens. On a headset, sun shadows are off by default (`?shadows=1` turns them on); the truck gets a soft patch of shadow instead.

## On a phone

![Drawing a bridge with a finger and driving across it on a phone](docs/phone.gif)

The phone version is the same game with its own screens: large buttons, a swipe or a few taps to build, two fingers to zoom, and pedals and steering for your thumbs. It plays in landscape. If the phone is held upright, the game asks you to turn it. If the screen does not turn (rotation lock is on, for example), a button on that page draws the game sideways instead. On Android it goes full screen.

If the phone cannot keep up, the picture gets a little softer, one step at a time. A step that does not help is undone. Tablets get the same screens. `?touch=1` forces them on any device and `?touch=0` turns them off.

## Building rules

- Joints snap to a 3.5 m grid. A member can be up to two cells long.
- A member breaks when its force reaches its strength. Members longer than 5.25 m (one and a half cells) are weaker in compression: a 7 m member keeps 56% of its strength there, and all of it in tension. The game tells you so while you draw one. A long member can therefore work as a bottom chord and buckle as a top chord.
- The deck is not a rope. Where two road members run on in a line, the joint between them can bend only 6 degrees. Hold up every deck joint with a post, a diagonal or a brace, or the deck snaps there.
- Members cannot lie on top of each other. A long member drawn over a joint is cut in two at that joint.
- A road with nothing under or over it will not carry the truck on any level. Level 2 needs the lower anchors on the banks, and level 3 needs the pier, with members fanned out from it.

## Controls

### Quest 3

| Action | Control |
| --- | --- |
| Point, press buttons, draw a member | Trigger (either hand): hold on a joint, drag, release |
| Delete a member or joint | Grip while pointing at it |
| Move the build console | Hold the trigger on the bar under it and point where you want it. The thumbstick moves it closer or farther. The home button puts it back |
| Undo / switch Road and Steel | B or Y / A or X |
| Gas / brake and reverse | Right trigger / left trigger or left grip |
| Steer | Tilt both hands like a wheel, or use a thumbstick |
| Horn / back to the drawing | A or X / hold B or Y |
| Re-centre your seat | Press a thumbstick |

With one controller, the trigger is the gas and the grip is the brake. On the first three drives after the page loads, a board in front of the windshield shows these controls until you start moving.

### Phone and tablet

| Action | Control |
| --- | --- |
| Build many members at once | Swipe along the dots. Move back to take pieces away; one Undo removes the whole swipe |
| Build one at a time | Tap a joint, then the next one. Tap the same joint to stop |
| Zoom and move the drawing | Two fingers. **Fit** shows all of it again |
| Delete | Delete button, then tap a member or a joint |
| What is this member? | Tap the middle of it (with Road or Steel selected) |
| Gas, brake and reverse | Pedals at the bottom right |
| Steer | Arrows at the bottom left; slide your thumb between them |
| Look around | Drag on the view |
| Outside camera, horn, back to the drawing | Buttons at the top |

### Desktop

| Action | Control |
| --- | --- |
| Draw a member | Drag from a joint to a grid point |
| Delete | Right-click (or the Delete tool) |
| Move the build console | Drag the bar above it |
| Road, Steel, Delete, Undo | 1, 2, X, Z |
| Try it | Enter |
| Gas, brake and reverse, steer | W, S, A / D (or arrow keys) |
| Look around | Drag the mouse |
| Cinematic camera (for recording) | C |
| Autopilot, rebuild, horn | P, R, H |
| Stress map | T |
| Skip a replay | Enter |
| Music, vignette, graphics | M, V, G |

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
node tests/phone.test.mjs            # phone version on several screen sizes, with real touch events
node tests/make-readme-gifs.mjs      # re-records the animations above and the link preview (needs ffmpeg)
```

The physics test also drives about 50 player-style bridges from `tests/regression.json`: trusses that must hold at every speed, and bare decks, rope decks and half-finished trusses that must fail. It also checks the star targets, the failure explanations, that the truck lands upright in the river, and that a replay matches the run it recorded.

Opening the page with `?test=1` builds a strong and a weak bridge on every level and drives both.

In VR the game watches its own frame rate. If it stays low, it steps down one stage at a time: a lower refresh rate (72 Hz), then lighter shading with less grass, then still mirrors, then the Classic look. This has been tested in an emulated headset only. If it is still not smooth, switch Graphics to Classic on the title panel, and add `?mirrors=0` to the address to turn off the mirrors.

## Credits

Created by Dr. Sam Smith

Uses [three.js](https://threejs.org) r170 (MIT), vendored in `vendor/`.
