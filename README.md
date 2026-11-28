# Tidewater Islands — fresh water from the inside

Islands with lakes, rivers and wetlands, drawn by a small WebGPU engine of their own (`src/isle/engine`).
Dive into any inland water and there is a forest under it.

This revision rebuilds what lies under fresh water, taking the floor, the motion and the light of the
[kelp3](https://github.com/youssef22karam/kelp3) forest and re-making them for the island's own renderer.
kelp3 is three.js + TSL; the island is not, so nothing could be copied across as it stood: each piece was
ported to the engine's geometry, instancing and WGSL materials, and grown square by square round the eye
instead of once round a fixed spot.

## What changed

Everything is in `src/isle/freshwater/` (plus one hook in `src/isle/ocean/UnderwaterLighting.js`).

| File | What it is | From kelp3 |
| --- | --- | --- |
| `BedProps.js` | The furniture of the bed, sculpted: 12 kinds of rock, loose stones, pebbles, mussels, trunks, snags, tufts | `procedural.ts` `sculpt`, `floor.tsx` `lump` / `tuftShape` |
| `BedScatter.js` | Where it lies in each water: outcrops, ledges, loose stones, gravel, mussel beds, wood, moss | `floor.tsx` `placeStones` / `Pebbles` / `Growth` |
| `PropMaterial.js` | What it looks like: stone, bark, shell, and the tufts that sway | `procedural.ts` `rockTexture`, `floor.tsx` `Rocks` / `grower` |
| `WeedMotion.js` | How the water moves every plant | `water.ts` `flow` / `swayAt`, `chains.ts` |
| `FreshLight.js` | The net of light on the bed, the stones and the weed | `water.ts` `threads` / `caustics` |
| `BedShading.js` | The ground itself under a lake, a river, a marsh | `floor.tsx` `Sand` (reef patches, ripples) |
| `Growth.js`, `WeedMaterial.js`, `UnderwaterView.js` | Wired to the above; sun shafts cut from a net rather than blobs | — |

### Floor props

* **Rocks** are kelp3's own: a sphere lumped by 3D noise, creased, pitted, chipped flat by fracture planes,
  squashed and bedded on a flattened underside. Its ten kinds (seven rounded stones, two angular blocks, one
  big weathered boulder) plus two **slabs** split along their bedding, for ledges and river flags.
  Each is made twice: finely cut near the eye, in a light cut beyond (as kelp3 drew its far stones).
* **Stone shading** is kelp3's baked rock texture worked out in the shader instead, in the stone's own
  space — body, ridges, cracks, banding, grain, pale specks — with the same heights bumping the normal, and a
  **crust** growing in patches on whatever faces up (algae and silt in a lake, a thin slick on a river's
  scoured stone, peat in a marsh), with a dark line of it round the foot.
* **Sunken wood**: trunks flared at the butt, tapering, sagging, with branch stubs and splintered ends, in
  furrowed bark that has sloughed away in places; and snags — forked limbs with their branches still on.
  In a river a trunk lies along the water that left it there.
* **Pebbles** by the thousand, **mussels** in beds (lakes and rivers), and **tufts**: moss round the foot of
  every rock and on the crowns of the big ones, weed over the open bed, fine grass round every kelp holdfast.
  kelp3's urchins, starfish and anemones were left out on purpose: they are sea animals.

### Weed motion

Before, each plant waved to a random clock of its own. Now it is kelp3's water: **one swell** crossing the
bed as a travelling wave (so the sway is seen to pass through a stand), a **steady current**, and slow
**eddies** that differ from place to place. How a stem answers is what kelp3's chains did, solved in closed
form (see the header of `WeedMotion.js`): low on the stem it leans with the water's speed, high on it it rides
with the water a quarter-swing behind, and blades trail in whatever water still goes *past* them. In a river
long leaves ripple like flags across the stream; reeds, out in the air, move in gusts that cross the reed bed.
The swell is anchored to world coordinates, so nothing twitches when the floating origin moves.

### Light

Inland water is nearly still, so the sea's wave-derived caustics left a lake bed flatly lit. Fresh water now
gets kelp3's net: Hoskins' tileable caustic, looked up where each point's light came in through the surface
(traced up the refracted sun), colours parted with depth, focused in slow patches, finest in the shallows,
and melted to its average where finer than a pixel. It is a factor with a **mean of one** (measured), so it
moves light about without adding any.

### Soil

No longer one sheet of sand. Each bed is what its water has sorted:

* **Lake** — a wave-washed margin of cobble and gravel; a sand shelf with ripple marks and shell flecks;
  below the waves' reach dark silt and ooze, pocked with burrows, under an olive algal mat; leaf drifts in
  the hollows; bedrock breaking through in patches.
* **River** — cobble riffles and bars with gravel packed in every gap and the odd boulder; runs of sand and
  grit; pools where silt settles and leaves gather in packs; ledges of water-worn bedrock.
* **Wetland** — fibrous peat and black muck; the drowned feet of tussocks; leaf litter large and small at
  every stage of rot; rusty iron floc; bare mud pitted where gas has come up through it.

Relief is real size (a cobble stands 5–6 cm proud), because relief is what catches the light. Details are
not even looked up once they are smaller than a pixel, so the far bed costs little more than plain ground.

## Running

```
npm install
npm run dev      # or: npm run build
```

Needs a browser with WebGPU. Some sources are stored as byte parts under `*.parts/` (30 KB per-file limit)
and are joined by `tools/reassemble.mjs` before dev/build; after editing a joined file run `node tools/split.mjs`.

## How this revision was checked

There is no GPU where it was written, so it was checked without one:

* every new shader was composed by the engine's own builder and compiled with **Tint** (Chrome's WGSL
  compiler, through Dawn's null backend): all three materials in their main, depth and colour passes, the
  bed, the net and the shaft field;
* the sculpted meshes were tested for outward faces, degenerate triangles and NaNs;
* `Growth` was run against a synthetic lake, river and marsh at every quality: no NaNs, no layer left
  inconsistent, 0.2–0.5 ms a square, bed furniture at roughly 70–260 k triangles on *light* and
  280–590 k on *balanced*;
* the stem solver was mirrored on the CPU and run over a swell: a 6 m kelp swings about 0.45 m at its tip
  and leans at most ~26° at its base, a river ribbon lies over at ~64° and ripples ±15 cm.

What that cannot show is the look itself: colours, strengths and densities were set by reasoning and by
kelp3's own numbers, and are the things most likely to want tuning by eye. The constants to reach for are at
the top of `WeedMotion.js` (`SWELL`), `FreshLight.js` (`NET_GAIN`, `NET_CELL`, `NET_POWER`),
`BedScatter.js` (`FILM`, `TUFT`, and the probabilities in each `scatter`) and `Growth.js` (`TIERS`).

## Credits

The sea, boat, shoreline waves, sky, sun and lighting are from
[Tidewater](https://github.com/dgreenheck/tidewater) (MIT, © 2026 DRG Software Solutions LLC).
The water caustic is Dave Hoskins' (MIT, Shadertoy `MdlXz8`).
