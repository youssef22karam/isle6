
// How the plants of the land are drawn: two materials for the island's own renderer.
//
//   plants   palms, tree ferns, ferns, shrubs, broad-leaved herbs and clumps of tall grass: instances set out by
//            Flora.js. One mesh per kind; `draw.params` says which kind and where it is let go.
//   grass    the sward: a lattice of tufts that follows the eye. Nothing is set out for it and nothing is sent
//            to it: each tuft works out, from its own number, which square of the world it stands in, and reads
//            the ground there - its height, its slope and what covers it - from the terrain's own maps. So the
//            grass grows exactly where the terrain is drawn green, in the colour the terrain is drawn there, and
//            costs the CPU nothing however far the eye travels.
//
// island29 cut its fronds' leaflets with a painted texture. Here they are worked out per fragment from the same
// numbers that painting used (46 pairs of leaflets, slanting forward more toward the tip, each drawn out to a
// point; the frond widest in the middle), so there is no texture, and a frond far away closes up into its
// outline instead of shimmering.
// All of it is lit by the scene's own lighting: cloud and hill shadow, the sun's shadows, and light through the leaf.
import { ShaderModule, Material, commonModule } from '../engine/webgpu.js';
import { UniformBlock } from '../engine/gpu/Shader.js';
import { Vector2, Vector4 } from '../engine/index.js';
import { srgb, rot2, terrainShadingModule } from '../world/terrain/TerrainShading.js';
const PLANT_WGSL = /* wgsl */`
const FL_FROND_DARK: vec3f = ${ srgb( 0.1, 0.2, 0.05 ) };
const FL_FROND_LIGHT: vec3f = ${ srgb( 0.31, 0.44, 0.13 ) };
const FL_FROND_RIB: vec3f = ${ srgb( 0.36, 0.4, 0.17 ) };
const FL_FROND_DRY: vec3f = ${ srgb( 0.45, 0.35, 0.19 ) };
const FL_LEAF_DARK: vec3f = ${ srgb( 0.07, 0.16, 0.04 ) };
const FL_LEAF_LIGHT: vec3f = ${ srgb( 0.22, 0.36, 0.1 ) };
const FL_LEAF_RIB: vec3f = ${ srgb( 0.4, 0.5, 0.22 ) };
`;
const PLANT_VERTEX = /* wgsl */`
	let root = v.aRoot.xyz;
	let kind = draw.params.y;                 // 0 palm, 1 fern and tree fern, 2 shrub, 3 broad-leaved herb, 4 tall grass
	let part = v.aPlant.y;
	// let go at the edge of what is planted by sinking back into the ground, so nothing appears all at once
	let away = distance( root.xz, frame.cameraPos.xz );
	var scale = v.aRoot.w * ( 1.0 - smoothstep( draw.params.z, draw.params.w, away ) );
	// a shrub's blossoms: only some shrubs are in flower
	if ( part > 2.5 && kind > 1.5 && kind < 2.5 && fract( v.aPose.y * 13.7 ) > 0.42 ) { scale = 0.0; }
	let cy = cos( v.aPose.x );
	let sy = sin( v.aPose.x );
	var lp = v.position * scale;
	lp = vec3f( lp.x * cy + lp.z * sy, lp.y, lp.z * cy - lp.x * sy );
	let ln = vec3f( v.normal.x * cy + v.normal.z * sy, v.normal.y, v.normal.z * cy - v.normal.x * sy );
	// the wind: a steady lean, gusts that cross the island as waves, and each plant's own tremble
	let wdir = frame.windDir;
	let wind = clamp( frame.windSpeed * 0.1, 0.03, 1.8 );
	let along = dot( root.xz, wdir );
	let ph = v.aPose.y * 6.2832;
	let gust = ( 0.5 + 0.5 * sin( along * 0.045 - flora.sweep * 0.9 ) ) * ( 0.6 + 0.4 * sin( along * 0.17 - flora.sweep * 2.3 + ph ) );
	let trem = vec2f( sin( frame.time * 2.1 + ph + lp.y * 0.7 + lp.x * 0.9 ), cos( frame.time * 1.7 + ph * 1.3 + lp.z * 0.9 ) ) * ( 0.25 + 0.5 * gust );
	let push = ( wdir * ( ( 0.3 + gust * 0.9 ) * wind * 7.0 ) + trem * 1.6 ) * ( v.aPlant.x * scale );
	// (what is carried aside comes down a little: a frond bends, it does not stretch)
	lp = vec3f( lp.x + push.x, lp.y - dot( push, push ) * 0.05, lp.z + push.y );
	v.useWorld = true;
	v.worldPos = root + lp;
	v.worldNormal = normalize( ln + vec3f( push.x, 0.0, push.y ) * 0.25 );
	o.vPart = part;
	o.vKind = kind;
	o.vTone = v.color.rgb * v.aTint.rgb;
	o.vShade = v.aPlant.z;
	o.vDry = v.aPlant.w;
	o.vSeed = v.aPose.y;
`;
const PLANT_SURFACE = /* wgsl */`
	let part = in.vs.vPart;
	let kind = in.vs.vKind;
	let tone = in.vs.vTone;
	let seed = in.vs.vSeed;
	let u = in.uv.x;
	let w = in.uv.y;
	// A frond's leaflets and a trunk's rings are worked out for every fragment, whichever part it is: what they
	// ask of the screen's own grain (fwidth) is asked here, outside any branch.
	let fernK = 1.0 - step( 0.5, abs( kind - 1.0 ) );
	let x = abs( u - 0.5 ) * 2.0;                       // 0 on the midrib, 1 at the edge of the frond's card
	let v0 = w - mix( 0.36, 0.9, w * w ) * x;           // where on the midrib the leaflet through this point is attached
	let sIdx = v0 * mix( 46.0, 26.0, fernK );           // which leaflet
	let fine = fwidth( sIdx );
	let ringPh = w * 520.0;
	let ringFine = fwidth( ringPh );
	let close = 1.0 - smoothstep( 8.0, 32.0, distance( in.P, frame.cameraPos ) );
	var albedo = tone;
	var rough = 0.6;
	var through = vec3f( 0.0 );
	var alpha = 1.0;
	if ( part > 3.5 ) {
		// a blade of tall grass: its own colour, streaked along its length
		albedo = tone * ( 0.92 + 0.16 * sin( u * 9.0 + w * 3.0 + seed * 40.0 ) );
		through = albedo * vec3f( 1.15, 1.1, 0.55 ) * 0.3;
	} else if ( part > 2.5 ) {
		// a nut; or a shrub's blossom, in one of four colours
		var bloom = vec3f( 0.75, 0.07, 0.1 );
		let pick = fract( seed * 37.7 );
		bloom = mix( bloom, vec3f( 0.85, 0.3, 0.45 ), step( 0.35, pick ) );
		bloom = mix( bloom, vec3f( 0.9, 0.5, 0.06 ), step( 0.6, pick ) );
		bloom = mix( bloom, vec3f( 0.9, 0.88, 0.8 ), step( 0.82, pick ) );
		let isShrub = 1.0 - step( 0.5, abs( kind - 2.0 ) );
		albedo = mix( tone, bloom * ( 0.7 + 0.3 * w ), isShrub );
		rough = 0.5;
		through = albedo * ( 0.15 * isShrub );
	} else if ( part > 1.5 ) {
		// a broad leaf: glossy, a pale midrib, veins running out from it toward the edge
		let rib = 1.0 - smoothstep( 0.03, 0.1, x );
		let vein = ( 1.0 - smoothstep( 0.05, 0.16, abs( fract( w * 13.0 - x * 2.6 ) - 0.5 ) ) ) * ( 1.0 - x * 0.5 ) * close;
		var leaf = mix( FL_LEAF_DARK, FL_LEAF_LIGHT, sat( 0.3 + 0.45 * x + 0.25 * w ) );
		leaf = mix( leaf, FL_LEAF_RIB, max( rib * 0.6, vein * 0.3 ) );
		albedo = leaf * tone;
		rough = 0.4;
		through = albedo * vec3f( 1.2, 1.15, 0.5 ) * 0.3;
	} else if ( part > 0.5 ) {
		// a frond: leaflets in pairs along the midrib, each widest where it leaves it and drawn out to a point;
		// the frond as a whole widest in the middle (island29's painted frond, by the same numbers)
		let c = clamp( v0, 0.0, 1.0 );
		let env = pow( sin( 3.14159 * min( 1.0, 0.1 + 0.9 * pow( c, 0.85 ) ) ), 0.9 );
		let jit = fract( sin( floor( sIdx ) * 12.9898 + seed * 78.233 ) * 43758.5453 );
		let reach = 0.97 * max( 0.1, env ) * mix( 0.81, 0.5, c ) * ( 0.85 + 0.3 * jit );
		let t = x / reach;                                 // 0 at the midrib, 1 at the leaflet's tip
		let off = abs( fract( sIdx ) - 0.5 ) * 2.0;         // 0 on the leaflet's own middle, 1 half way to the next
		var halfW = 0.62 * ( 1.0 - t * t );
		// a fern's pinna is toothed
		halfW *= mix( 1.0, 0.55 + 0.45 * abs( sin( t * 28.0 ) ), fernK );
		let within = step( 0.0, v0 ) * step( v0, 1.0 );
		let leaflets = ( 1.0 - smoothstep( halfW - fine * 0.5, halfW + fine * 0.5 + 1e-4, off ) ) * step( t, 1.0 ) * within;
		// too far to tell the leaflets apart: the frond as a whole, a little narrower
		let whole = step( t, 0.8 ) * within;
		let rachis = step( x, 0.045 * ( 1.0 - w * 0.75 ) );
		alpha = max( mix( leaflets, whole, smoothstep( 0.4, 1.0, fine ) ), rachis );
		var leaf = mix( FL_FROND_DARK, FL_FROND_LIGHT, sat( t * 0.8 + 0.1 ) ) * ( 0.8 + 0.35 * jit );
		leaf = mix( leaf, FL_FROND_RIB, rachis * 0.7 );
		leaf = mix( leaf, FL_FROND_DRY * ( 0.7 + 0.5 * jit ), in.vs.vDry );
		albedo = leaf * tone;
		rough = 0.5;
		// against the sun a frond is lit through
		through = albedo * vec3f( 1.25, 1.15, 0.5 ) * ( 0.3 * ( 1.0 - in.vs.vDry ) );
	} else {
		// wood: a palm's trunk in rings, furrowed down its length
		let ring = 1.0 - 0.22 * ( 0.5 + 0.5 * sin( ringPh ) ) * ( 1.0 - smoothstep( 0.6, 2.2, ringFine ) );
		albedo = tone * ring * ( 0.88 + 0.12 * sin( u * 37.7 + sin( w * 61.0 ) * 1.5 ) );
		rough = 0.84;
	}
	s.albedo = albedo;
	s.alpha = alpha;
	s.roughness = rough;
	s.translucency = through;
	// less of the sky is seen down among the stems
	s.ao = mix( 0.5, 1.0, smoothstep( 0.0, 0.5, in.vs.vShade ) );
`;
export function createPlantMaterial() {
	const params = new UniformBlock( 'FloraParams', {
		sweep: [ 'f32', 0 ], // how far the wind has travelled (wrapped): the gusts ride on it
	}, { label: 'flora' } );
	const module = new ShaderModule( { name: 'flora', deps: [ commonModule ], uniforms: params, uniformName: 'flora', code: PLANT_WGSL } );
	const plants = new Material( {
		name: 'FloraPlants',
		side: 'double',
		color: [ 0.1, 0.16, 0.05 ],
		roughness: 0.6,
		alphaTest: 0.5,
		modules: [ module ],
		attributes: { aPlant: 'vec4f', aRoot: 'vec4f', aPose: 'vec4f', aTint: 'vec4f' },
		varyings: { vPart: 'f32', vKind: 'f32', vTone: 'vec3f', vShade: 'f32', vDry: 'f32', vSeed: 'f32' },
		vertex: PLANT_VERTEX,
		surface: PLANT_SURFACE,
	} );
	return { params, plants };
}
// ---------------------------------------------------------------------------------------------- the sward
const GRASS_WGSL = /* wgsl */`
// the undergrowth of the forest floor
const FL_FLOOR: vec3f = ${ srgb( 0.11, 0.17, 0.055 ) };
// four numbers in 0..1 of a square's own place (whole numbers, 0..4095)
fn floraHash4( p: vec2f ) -> vec4f {
	let q = vec2u( u32( p.x ), u32( p.y ) );
	var n = ( q.x * 1597334677u ) ^ ( q.y * 3812015801u );
	n = ( n ^ ( n >> 15u ) ) * 2246822519u;
	n = ( n ^ ( n >> 13u ) ) * 3266489917u;
	n = n ^ ( n >> 16u );
	let m = n * 747796405u + 2891336453u;
	let k = ( m ^ ( m >> 15u ) ) * 2246822519u;
	return vec4f( f32( n & 65535u ), f32( n >> 16u ), f32( k & 65535u ), f32( k >> 16u ) ) / 65535.0;
}
`;
const GRASS_VERTEX = /* wgsl */`
	// Which square of the lattice this tuft stands in. The window of squares follows the eye (Flora.js); a square
	// of the world keeps the one tuft that is its own for as long as it is inside the window, so nothing moves
	// when the window does.
	let side = grass.grid.x;
	let pitch = grass.grid.y;
	let idx = f32( v.instance );
	let row = floor( ( idx + 0.5 ) / side );
	let slot = vec2f( idx - row * side, row );
	var rel = slot - grass.base.xy;
	rel += side * ( vec2f( 1.0 ) - step( vec2f( 0.0 ), rel ) );
	let cell = grass.base.zw + rel;
	let wrapped = cell - 4096.0 * floor( cell / 4096.0 );
	let r4 = floraHash4( wrapped );
	let r5 = floraHash4( wrapped.yx + vec2f( 911.0, 257.0 ) );
	let lp = grass.corner + ( rel + 0.1 + 0.8 * r4.xy ) * pitch;
	// let go with distance from the eye - raggedly, each tuft at a distance of its own - and at the window's rim
	let dEye = distance( lp, frame.cameraPos.xz ) * ( 0.88 + 0.24 * r4.z );
	var grown = ( 1.0 - smoothstep( grass.fade.z, grass.fade.w, dEye ) ) * smoothstep( grass.fade.x, grass.fade.y, dEye )
		* ( 1.0 - smoothstep( grass.rim.x, grass.rim.y, distance( lp, grass.center ) ) );
	var world = vec3f( lp.x, -100.0, lp.y );
	var wn = vec3f( 0.0, 1.0, 0.0 );
	var tone = vec3f( 0.0 );
	var dry = 0.0;
	let up = v.uv.y;                           // 0 at the root, 1 at the tip
	let flowerPart = v.uv.x > 1.5;             // a flower's stalk (2) and its petals (3)
	if ( grown > 0.01 ) {
		// the ground under it, from the terrain's own maps
		let hgt = terrainHeightAt( lp );
		let nr = terrainNormalRockLevel( lp, 0.0 );
		let sp = terrainSplatLevel( lp, 0.0 );
		let N0 = normalize( vec3f( nr.x, sqrt( max( 1.0 - nr.x * nr.x - nr.y * nr.y, 0.0025 ) ), nr.y ) );
		let slope = 1.0 - N0.y;
		// the terrain's own broad tones (the same two lookups it makes), so the sward is the colour of its ground
		let macroA = textureSampleLevel( terrainDetailTex, smpLinearRepeat, ${ rot2( 'lp', 0.7 ) } / 173.0, 0.0 ).w;
		let macroB = textureSampleLevel( terrainDetailTex, smpLinearRepeat, ${ rot2( 'lp', 2.1 ) } / 47.0, 0.0 ).w;
		let mcr = macroA * 0.6 + macroB * 0.4;
		let gully = sp.z * smoothstep( -0.5, 0.5, hgt );
		let jungle = sat( smoothstep( 9.0, 24.0, hgt + ( mcr - 0.5 ) * 18.0 ) + smoothstep( 0.18, 0.36, slope ) + gully * 0.6 );
		// Where it grows: on earth. Not on the beach's sand, on bare rock, on a face too steep to hold soil or
		// in the wet at the water's edge; only a tuft here and there on the bare earth of a lake's margin.
		var cover = ( 1.0 - smoothstep( 0.12, 0.5, sp.x + ( r4.w - 0.5 ) * 0.3 ) )
			* ( 1.0 - smoothstep( 0.22, 0.55, nr.z * 0.7 + smoothstep( 0.3, 0.62, slope ) * 0.5 ) )
			* smoothstep( 0.22, 0.8, hgt + ( r4.w - 0.5 ) * 0.3 )
			* ( 1.0 - smoothstep( 0.25, 0.7, sp.y + ( r4.w - 0.5 ) * 0.4 ) * 0.85 )
			* ( 1.0 - sat( sp.w * 1.6 ) );
		// thick tussocky stands and shorter turf between them; some squares stand empty, more of them under the trees
		let stand = smoothstep( 0.3, 0.7, macroB * 0.65 + r5.x * 0.35 );
		cover *= step( jungle * 0.45 + ( 1.0 - stand ) * 0.1, r5.y );
		grown *= cover;
		if ( grown > 0.01 ) {
			let mt = terrainMeadowTone( macroA, macroB, slope, N0.z, 0.5, false );
			tone = mix( mt.tone, FL_FLOOR, jungle * 0.75 ) * ( 0.84 + 0.32 * r5.w );
			dry = sat( mt.dry * 0.9 + ( r5.w - 0.5 ) * 0.4 ) * ( 1.0 - jungle * 0.8 );
			let hs = grass.grid.z * ( 0.55 + 0.75 * stand ) * ( 0.7 + 0.6 * r5.z ) * mix( 1.0, 0.62, jungle ) * mix( 0.45, 1.0, grown );
			let yaw = r4.x * 6.2832;
			let cy = cos( yaw );
			let sy = sin( yaw );
			var bp = vec3f( v.position.x * cy + v.position.z * sy, v.position.y * hs, v.position.z * cy - v.position.x * sy );
			let bn = vec3f( v.normal.x * cy + v.normal.z * sy, v.normal.y, v.normal.z * cy - v.normal.x * sy );
			// flowers: a few tufts carry one, more of them in drifts
			if ( flowerPart && r4.w < 0.97 - 0.2 * smoothstep( 0.52, 0.7, macroA ) ) { bp = vec3f( 0.0 ); }
			// the wind: gusts cross the meadow as waves (the field the terrain shades its lawn with), every blade
			// leans down them and trembles across them, and what is carried aside comes off its height
			let wdir = frame.windDir;
			let wind = clamp( frame.windSpeed * 0.1, 0.03, 1.8 );
			let gust = smoothstep( 0.44, 0.62, textureSampleLevel( terrainDetailTex, smpLinearRepeat, ( lp - grass.gust ) / 140.0, 0.0 ).w );
			let ph = v.color.r * 6.2832 + r4.y * 31.0;
			let trem = sin( frame.time * ( 2.4 + wind * 2.2 ) + ph + up * 1.8 ) * ( 0.05 + 0.1 * wind ) * ( 0.5 + gust );
			let lean = ( wdir * ( ( 0.2 + gust * 0.95 ) * wind ) + vec2f( -wdir.y, wdir.x ) * trem + vec2f( sin( ph ), cos( ph ) ) * 0.02 ) * v.color.g;
			let bh = max( bp.y, 0.0 );
			var off = lean * ( up * up * hs * 0.9 );
			off *= min( 1.0, 0.9 * bh / max( length( off ), 1e-4 ) );
			let drop = bh - sqrt( max( bh * bh - dot( off, off ), bh * bh * 0.03 ) );
			bp = vec3f( bp.x + off.x, bp.y - drop, bp.z + off.y );
			// the ground under a tuft is not level: each blade is rooted on its slope
			let lift = - ( N0.x * bp.x + N0.z * bp.z ) / max( N0.y, 0.5 );
			world = vec3f( lp.x + bp.x, hgt + bp.y + lift - 0.015, lp.y + bp.z );
			// lit more as the ground it covers than as so many separate faces
			wn = normalize( mix( bn, N0, 0.55 ) + vec3f( off.x, 0.0, off.y ) * 0.6 );
		}
	}
	v.useWorld = true;
	v.worldPos = world;
	v.worldNormal = wn;
	o.vTone = tone;
	o.vHigh = up;
	o.vKind = select( 0.0, v.uv.x - 1.0, flowerPart );
	o.vDry = dry;
	o.vSeed = r4.w;
`;
const GRASS_SURFACE = /* wgsl */`
	let high = in.vs.vHigh;
	// dark down in the sward, the tone of the ground it grows from up the blade, paler at the tip - and straw
	// there where the meadow is dry
	var col = in.vs.vTone * mix( 0.38, 1.2, smoothstep( 0.0, 0.85, high ) );
	col = mix( col, col * vec3f( 1.5, 1.32, 0.75 ) + vec3f( 0.012, 0.01, 0.0 ), smoothstep( 0.5, 1.0, high ) * in.vs.vDry );
	var rough = 0.6;
	// against the sun a blade is lit through: the gold of a meadow at evening
	var through = col * vec3f( 1.15, 1.1, 0.55 ) * 0.32;
	if ( in.vs.vKind > 1.5 ) {
		// a flower's petals: cream, yellow, pink or violet
		let pick = fract( in.vs.vSeed * 57.3 );
		var petal = vec3f( 0.9, 0.86, 0.72 );
		petal = mix( petal, vec3f( 0.92, 0.66, 0.08 ), step( 0.4, pick ) );
		petal = mix( petal, vec3f( 0.75, 0.2, 0.42 ), step( 0.7, pick ) );
		petal = mix( petal, vec3f( 0.36, 0.25, 0.75 ), step( 0.88, pick ) );
		col = petal;
		rough = 0.5;
		through = col * 0.2;
	}
	s.albedo = col;
	s.roughness = rough;
	s.translucency = through;
	s.ao = mix( 0.34, 1.0, smoothstep( 0.0, 0.5, high ) );
`;
// The numbers one lattice of tufts is drawn by. side: squares along the window's edge; pitch: metres to a square.
// inner / outer: the distances from the eye between which it is let in and let go. gustOffset: the terrain's own
// travelling gust field (its Vector2 itself, so the two never part).
export function createGrassParams( { side, pitch, tall, inner, outer, gustOffset } ) {
	const half = side * pitch * 0.5;
	return new UniformBlock( 'FloraGrassParams', {
		grid: [ 'vec4f', new Vector4( side, pitch, tall, 1 ) ],
		base: [ 'vec4f', new Vector4() ], // the window's first square: its number wrapped at `side` (xy) and at 4096 (zw)
		fade: [ 'vec4f', new Vector4( inner[ 0 ], inner[ 1 ], outer[ 0 ], outer[ 1 ] ) ],
		corner: [ 'vec2f', new Vector2() ], // where that first square's corner is
		center: [ 'vec2f', new Vector2() ], // the window's middle
		rim: [ 'vec2f', new Vector2( half * 0.86, half * 0.98 ) ],
		gust: [ 'vec2f', gustOffset ],
	}, { label: 'flora grass' } );
}
export function createGrassMaterial( name, terrainModule, params ) {
	const module = new ShaderModule( { name: 'floraGrass' + name, deps: [ commonModule, terrainModule, terrainShadingModule() ], uniforms: params, uniformName: 'grass', code: GRASS_WGSL } );
	return new Material( {
		name: 'FloraGrass' + name,
		side: 'double',
		color: [ 0.12, 0.17, 0.05 ],
		roughness: 0.6,
		modules: [ module ],
		varyings: { vTone: 'vec3f', vHigh: 'f32', vKind: 'f32', vDry: 'f32', vSeed: 'f32' },
		vertex: GRASS_VERTEX,
		surface: GRASS_SURFACE,
	} );
}
