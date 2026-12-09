# Shake 404

**A 404 page you can shake.** Grab the browser window and slosh real particle
water, pour fluidized sand or swing clothes on a rail. A drop-in `not-found`
page for Next.js, with every pixel drawn in code.

[![Live demo](https://img.shields.io/badge/demo-live-62d6d8?style=flat-square)](https://sshehan716.github.io/shake-404/this-page-does-not-exist)
[![MIT License](https://img.shields.io/github/license/SShehan716/shake-404?style=flat-square)](LICENSE)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-000?style=flat-square&logo=nextdotjs)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![GitHub stars](https://img.shields.io/github/stars/SShehan716/shake-404?style=flat-square)](https://github.com/SShehan716/shake-404/stargazers)

<a href="https://sshehan716.github.io/shake-404/this-page-does-not-exist">
  <img src="docs/media/sea.gif" alt="The sea scene: the browser window is shaken, the water sloshes up the walls and splashes over the page, and the glass 404 digits tumble" width="640">
</a>

**[Try it live](https://sshehan716.github.io/shake-404/this-page-does-not-exist)**:
drag the window by its title bar, or press **Shake**. Every URL on that site that
doesn't exist shows this page.

## Four scenes

The sea is the one above. The other three:

| Desert | Town | Shop |
| --- | --- | --- |
| <img src="docs/media/desert.gif" alt="Desert scene: shaking makes the sand flow like water and the sandstone digits tumble out" width="250"> | <img src="docs/media/town.gif" alt="Town scene: a flooded street at night with neon digit signs bobbing in the wave" width="250"> | <img src="docs/media/shop.gif" alt="Shop scene: felt 404 digits and garments swing and slide on a clothes rail" width="250"> |
| [`?scene=desert`](https://sshehan716.github.io/shake-404/lost?scene=desert) | [`?scene=town`](https://sshehan716.github.io/shake-404/lost?scene=town) | [`?scene=shop`](https://sshehan716.github.io/shake-404/lost?scene=shop) |

| Scene | What's in the tank | What to try |
| --- | --- | --- |
| **Sea** (`?scene=sea`) | Particle water, seagrass, fish, a bubbler. Frosted-glass 3D digits: one floats, one sinks, one stands in the water | Drag the window hard, stir the water, lift a digit out and drop it |
| **Desert** (`?scene=desert`) | Dunes with sandstone digits half buried, heat shimmer | Shake hard: the sand fluidizes, flows like water, and the digits work their way up. Drag a finger through it to dig |
| **Town** (`?scene=town`) | A flooded street at night in the rain; the digits are lit signs floating in it | Drag the window to send a wave down the block |
| **Shop** (`?scene=shop`) | A clothes rail: a T-shirt, felt digits on clip hangers, a dress | Shake the rail, pull a garment, slide a hanger along the rail |

On a phone the page fills the screen and the phone is the window: tilt it and the
water stays level, shake it and everything moves. (On iPhone, Safari asks for
motion access on the first tap.)

## Why use it

- **Real physics, not keyframes.** FLIP particle water, granular sand and 3D
  Verlet cloth all react to how the window actually moves.
- **Small.** The engine is about 38 KB gzipped, with no images, fonts or
  libraries. Inside a Next.js app it adds only that.
- **Light on the machine.** About 2 ms of CPU per frame while the water moves.
  The loop slows down or stops completely when nothing is moving.
- **Drop-in.** One component, CSS scoped under `.s404`, and full cleanup on
  unmount. Without WebGL2 or JavaScript it falls back to a plain 404.

## Add it to your Next.js app

In an App Router project with the default `@/*` import alias (what
`create-next-app` sets up). If your project keeps its code in `src/`, run this
from inside `src/`:

```bash
git clone --depth 1 https://github.com/SShehan716/shake-404 /tmp/shake-404
mkdir -p components lib
cp -r /tmp/shake-404/lib/shake404 lib/
cp /tmp/shake-404/components/Shake404.tsx components/
cp /tmp/shake-404/app/not-found.tsx app/
```

That's all. Next.js renders `app/not-found.tsx` for every URL that doesn't match
a route. To use it somewhere else, render `<Shake404 home="/" />`; `home` is where
its links go.

## Run

```bash
npm install
npm run dev        # http://localhost:3000 (any unknown path shows the 404)
npm run build      # static site in out/, including out/404.html
```

Serve `out/` with any static server that returns `404.html` for missing paths.

## Deploying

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
`/<repo>/`. Remove that for a `<user>.github.io` site or a custom domain. It also
sets `SITE_URL`, which turns on the link-preview image (`public/og.png`).

## URL options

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
  angle of repose (about 32°) and avalanche above it. The step is divided so a
  surface wave never crosses more than 0.4 of a column per substep, which keeps a
  heaped-up side from ringing into spikes.
  - Shaking fluidizes it, starting at about 0.3 g and fully at about 1.2 g.
  - Buried digits get extra upward pressure while the sand is fluid. That's a simple
    model of granular segregation (the Brazil-nut effect).
- **Cloth** (`sim/cloth.ts`) is 3D position-based (Verlet) cloth with stretch,
  shear and bending links. Each triangle feels air drag along its normal. Folds come
  from real buckling out of the picture plane, shaded from the cloth's normals.
  Hangers slide along the rail with static friction and keep their garments'
  width apart, so a hard shake bunches them up without stacking them.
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

## Contributing

Issues and pull requests are welcome: new scenes, phone testing reports and
performance numbers from other machines are especially useful. Run
`npm run typecheck && npm run build` before opening a pull request.

If this made you smile, a star helps other developers find it.

## License

[MIT](LICENSE)
