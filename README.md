# Shake 404

A 404 page you can shake, as a drop-in Next.js `not-found` page. The page sits
in a browser window on a desktop, and the bottom of the page is a glass tank.
Drag or shake the window and what's in the tank reacts to the real motion. Water
sheets up the walls, curls over and splashes onto the page. Sand slides and turns
fluid. Clothes swing on their hangers. Pick the 3D "404" out and throw it back.

**Live demo:** https://sshehan716.github.io/shake-404/

| Scene | What's in the tank | What to try |
| --- | --- | --- |
| **Sea** (`?scene=sea`) | Particle water, seagrass, fish, a bubbler. Frosted-glass 3D digits: one floats, one sinks, one stands in the water | Drag the window hard, stir the water, lift a digit out and drop it |
| **Desert** (`?scene=desert`) | Dunes with sandstone digits half buried, heat shimmer | Shake hard: the sand fluidizes, flows like water, and the digits work their way up. Drag a finger through it to dig |
| **Town** (`?scene=town`) | A flooded street at night in the rain; the digits are lit signs floating in it | Drag the window to send a wave down the block |
| **Shop** (`?scene=shop`) | A clothes rail: a T-shirt, felt digits on clip hangers, a dress | Shake the rail, pull a garment, slide a hanger along the rail |

On a phone the page fills the screen and the phone is the window: tilt it and the
water stays level, shake it and everything moves. (On iPhone, Safari asks for
motion access on the first tap.)

## Run

```bash
npm install
npm run dev        # http://localhost:3000 (any unknown path shows the 404)
npm run build      # static site in out/, including out/404.html
```

Serve `out/` with any static server that returns `404.html` for missing paths.

## Use it in your Next.js site

Copy `components/Shake404.tsx`, `lib/shake404/` and `app/not-found.tsx` into your
App Router project. Next.js then renders it for every URL that doesn't match a
route. `Shake404` takes `home` (default `/`) for where its links go.

- **Server-rendered app:** you don't need `output: 'export'` from
  `next.config.ts`.
- **Static export:** `next build` writes `404.html`, which GitHub Pages, Netlify,
  Cloudflare Pages and most hosts serve for unknown URLs. For nginx use
  `error_page 404 /404.html;`, and for Apache `ErrorDocument 404 /404.html`.
- **Scoped:** the page renders into its own fixed, full-screen layer. Its CSS is
  scoped under `.s404`, and it removes its listeners, audio and WebGL context on
  unmount.
- **Fallback:** without JavaScript or WebGL2, a plain 404 with a home link shows
  instead.

`.github/workflows/pages.yml` publishes the demo to GitHub Pages on every push to
`main`. It sets `NEXT_BASE_PATH=/<repo>` because project sites live under
`/<repo>/`. Remove that for a `<user>.github.io` site or a custom domain.

### URL options

| Option | Effect |
| --- | --- |
| `?scene=sea\|desert\|town\|shop` (or just `?desert`) | Pick the scene |
| `?phone` | The phone layout on a computer |
| `?q=low` / `?q=high` | Render resolution: 1× / up to 2× (default: up to 1.5×, adapted to the frame rate) |
| `?mute` | No sound at all (no audio context is created) |
| `?stats` | Frame rate, CPU time per frame, render scale, particle count |

## How it works

Everything is in simulation units of 1 CSS pixel = 1 mm, with g = 9810 px/s². The
window's acceleration (from its position, or from the phone's accelerometer)
enters every simulation as an inertial force: the gravity felt inside the window
is `g − a_window`.

- **Water** (`lib/shake404/sim/fluid.ts`) is FLIP: about 5,000 particles carry
  the water and a grid makes it incompressible. A pressure solve with volume-drift
  correction runs at 60 Hz. Because the particles carry the water, it can climb a
  wall, overturn, break into sheets and drops, and fall back. FLIP is the
  particle-and-grid method used for film and game water, and the original demo
  used it too.
- **Digits in water** are moving solid cells that push the water, and the water
  pushes back on them (two-way). That is what makes a bobbing digit lose its energy
  to the waves it makes. Buoyancy comes from the surface level beside the digit.
  The current that carries a digit is averaged on a ring around it, so its own wake
  doesn't feed back.
- **Rendering water** (`lib/shake404/render/shaders.ts`): each particle is
  splatted into a density field, and one pass turns that field into water. It
  draws:
  - refraction, plus a lens at every edge of the water
  - light absorbed with depth (red first), and the in-scattered colour
  - caustics, shafts of light, whitewater, and a glossy rim along every edge
  - the top of the water seen from slightly above, mostly reflection
  - spray thrown out over the page, drawn as light, aerated water
- **3D digits** are not meshes. Each digit's 2D signed distance field is extruded
  into a slab with rounded edges and ray-marched through a perspective camera set
  above the tank, so the sides and top faces show. Each scene has its own material:
  - **Sea:** frosted glass that refracts the tank and reflects a studio light
  - **Desert:** sandstone
  - **Town:** lit acrylic signs with metal returns and a glow
- **Sand** (`sim/sand.ts`) is a depth-averaged granular flow. Gravity drives the
  flux from column to column and Coulomb friction holds it, so slopes settle at the
  angle of repose (about 32°) and avalanche above it.
  - Shaking fluidizes it, starting at about 0.3 g and fully at about 1.2 g.
  - Buried digits get extra upward pressure while the sand is fluid. That's a simple
    model of granular segregation (the Brazil-nut effect).
- **Cloth** (`sim/cloth.ts`) is 3D position-based (Verlet) cloth with stretch,
  shear and bending links. Each triangle feels air drag along its normal. Folds come
  from real buckling out of the picture plane, shaded from the cloth's normals.
  Hangers slide along the rail with static friction.
- **Art** is drawn in code: no images, fonts or other files.

### Cost

Measured in Chrome on the development Mac (Apple silicon), at 1.5× render scale:

- **CPU per frame:** about 1.5–2 ms with the sea moving, about 0.5 ms with the water
  asleep (fish and plants only), about 0.4–0.8 ms for town and desert, 1.4–2.6 ms
  for the shop while clothes move, and 0 asleep. GPU time was not measured; the
  digits are ray-marched and the water is splatted, so expect the GPU to work
  harder than before.
- **Sleeping:** the loop stops completely when nothing moves (shop), or drops to
  20–30 fps for ambient motion. The water simulation itself sleeps once its surface
  is still. It wakes on a jolt, a finger or a thrown digit.
- **Download** for the 404 page: about 213 KB gzipped, of which the engine is
  about 38 KB; the rest is Next.js and React. Inside an existing Next.js app you
  already pay for those.
- `prefers-reduced-motion` turns off ambient animation and thins the rain.

## Limits

- The water is a 2D slice, about 11 px per grid cell, so it can't show ripples
  smaller than that. Rain rings are drawn on the surface rather than simulated.
- FLIP water never sits perfectly still inside (particles jitter by a fraction of a
  pixel). The sleep test watches the surface instead, and the bulk damping rises a
  few seconds after the last disturbance, so a slosh dies out in 5–8 seconds.
- Phone motion follows the Device Motion spec; the sign convention differs between
  some browsers, which the page detects in its first readings. It has not been
  tested on phone hardware.

## Credits

Inspired by [Lost at Sea](https://github.com/souranyp-stack/lost-at-sea), a
sinking 404 page. No code, images or text from it are used here: this is a
separate implementation with its own physics, scenes and look.

## License

[MIT](LICENSE)
