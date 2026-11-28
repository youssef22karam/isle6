
import { ShaderModule, UniformBlock } from '../engine/gpu/Shader.js';
import { Texture } from '../engine/gpu/Texture.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { G } from '../engine/render/Frame.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { Vector2, Vector3 } from '../engine/math/index.js';
import { CLOUD_NOISE_RES, makeCloudNoise } from './CloudNoise.js';
// Trade-wind cumulus under a veil of cirrus, drawn light.
//
// What was here before marched a 3D density field in compute passes every frame (a view trace with reprojection
// and bicubic upsampling, a panorama for reflections, a shadow map, a distance field rebuilt whenever the cover
// changed, 3D noise volumes built at start-up). All of that is gone. There are no passes, no targets and no
// volumes now: one small 2D texture (CloudNoise.js) and a few lookups of it where the sky is actually seen.
//
//   - The heaps are a height field: the texture says how deep into a heap a point is, and a heap stands as a dome
//     of that (flat base, steep sides, as tall as the weather over it lets it grow). A view ray crosses the layer
//     in a handful of stretches; each is filled as far as the dome reaches into it, eaten at its edge by a finer
//     noise (the cauliflower), and lit from what is left of the heap between it and the sun - here, and a step
//     sunward - so the heaps have lit flanks and grey bases, a silver lining against the sun, and sky light above.
//   - Stretches are looked up at the mip their own length over the ground asks for, so toward the horizon the
//     heaps close up into soft banks instead of breaking into slices; then they fade into the air.
//   - Cirrus is one sheet of fibres drawn out along the upper wind, lit at its own height - so it is still pink
//     when the cumulus under it have gone into the earth's shadow.
//   - The sun's colour at each height is worked out here, once a frame, from the air it has come through.
//   - The shadow of the clouds on the ground is two lookups where a point's ray to the sun meets the layer.
//
// Cost: 8 (high) / 6 / 4 stretches for the view and 3 for reflections, each one or two lookups of a 512 x 512
// texture, against the hundreds of 3D lookups a marched ray took. Same interface as before:
//
// WGSL module (`clouds.module`, prefix `clouds`):
//   uniform var cloudsParams: CloudsParams
//   fn cloudsSample( dir: vec3f ) -> vec4f       reflections, environment, Snell's window (coarser)
//   fn cloudsSampleView( dir: vec3f ) -> vec4f   the sky as the eye sees it
//   fn cloudsSunTransmittance( T: f32 ) -> f32   how much of the sun's disc shows through
//   fn cloudsShadow( xz: vec2f ) -> f32          cloud shadow at a world position (1 = clear)
// `clouds.shadowModule`: cloudsShadow alone, for materials that only need that.
// Everything returns vec4( in-scattered radiance, transmittance ): sky * a + rgb composites it.
const EARTH_R = 6360000;
// metres to one repeat of the texture, for each thing read from it
const TILE_W = 38400; // weather
const TILE_S = 9600; // heaps
const TILE_D = 1920; // lumps
const TILE_C = 52000; // cirrus
const WEATHER_TURN = 0.58; // the weather is read in a frame turned from the heaps', so the two never repeat together
const AIR = 30000; // m: how far before a cloud has half gone into the air
const SIGMA = 0.012; // 1/m: how fast light is lost inside a heap
const SLICES = { high: 8, balanced: 6, light: 4 };
const f = ( x ) => {
	const s = Number( x ).toPrecision( 9 );
	return s.includes( '.' ) || s.includes( 'e' ) ? s : s + '.0';
};
const sstep = ( a, b, x ) => {
	const t = Math.min( 1, Math.max( 0, ( x - a ) / ( b - a ) ) );
	return t * t * ( 3 - 2 * t );
};
// Sunlight left at a point hKm up, for a sun whose direction has height mu, after the air it has crossed:
// Rayleigh, haze and ozone at the zenith, times Kasten and Young's air mass measured from the point's own
// horizon (which lies below the level: that dip is why clouds are lit after the ground is not).
const RAYLEIGH = [ 0.0464, 0.1085, 0.2648 ], OZONE = [ 0.00975, 0.0282, 0.0013 ], HAZE = 0.0053;
function sunlightAt( hKm, mu, I0, out ) {
	const dip = Math.sqrt( 2000 * hKm / EARTH_R );
	const elev = Math.asin( Math.min( 1, Math.max( - 1, mu ) ) ) + dip;
	const e = Math.max( elev, 0 ) * 180 / Math.PI, er = e * Math.PI / 180;
	const mass = 1 / ( Math.sin( er ) + 0.50572 * Math.pow( e + 6.07995, - 1.6364 ) );
	// a ray that leaves upward crosses only the air above the point; one that grazes the sea crosses all of it
	const lift = sstep( 0, dip, elev );
	const kR = 1.15 + ( Math.exp( - hKm / 8 ) - 1.15 ) * lift, kM = 1.15 + ( Math.exp( - hKm / 1.2 ) - 1.15 ) * lift;
	const ce = Math.cos( er ), massO = 1 / Math.sqrt( 1 - 0.99311 * ce * ce );
	out.set(
		I0.r * Math.exp( - mass * ( RAYLEIGH[ 0 ] * kR + HAZE * kM ) - massO * OZONE[ 0 ] ),
		I0.g * Math.exp( - mass * ( RAYLEIGH[ 1 ] * kR + HAZE * kM ) - massO * OZONE[ 1 ] ),
		I0.b * Math.exp( - mass * ( RAYLEIGH[ 2 ] * kR + HAZE * kM ) - massO * OZONE[ 2 ] ) );
}
// One crossing of the sky by a ray: the heaps, then the cirrus behind them.
function layersWGSL( name, { slices, lumps, fine } ) {
	return /* wgsl */`
fn cloudsLayers${ name }( rd: vec3f, pxAngle: f32 ) -> vec4f {
	if ( rd.y < -0.05 ) { return vec4f( 0.0, 0.0, 0.0, 1.0 ); }
	let camY = clamp( frame.cameraPos.y, 0.0, cloudsParams.bottom - 150.0 );
	let cam = frame.cameraPos.xz;
	let mu = rd.y;
	let horiz = sqrt( max( 1.0 - mu * mu, 0.0 ) );
	let L = frame.sunDir;
	let cosT = dot( rd, L );
	let moon = cloudsParams.moon > 0.5;
	let amb = frame.skyIrradiance;
	var Lsum = vec3f( 0.0 );
	var opac = 0.0;
	// ---- the heaps
	let tA = cloudsShell( camY, mu, cloudsParams.bottom );
	let tB = cloudsShell( camY, mu, cloudsParams.top );
	let tM = ( tA + tB ) * 0.5;
	if ( cloudsParams.coverage > 0.004 && tM < 150000.0 ) {
		let thick = cloudsParams.top - cloudsParams.bottom;
		let ds = ( tB - tA ) / ${ f( slices ) };
		// each stretch is read at the mip its own run over the ground asks for (no slices toward the horizon)
		let lodS = clamp( log2( max( tM * pxAngle, ds * horiz * 0.6 ) / ${ f( TILE_S / CLOUD_NOISE_RES ) } ), 0.0, 8.0 );
		let lodD = clamp( log2( max( tM * pxAngle, ds * horiz * 0.15 ) / ${ f( TILE_D / CLOUD_NOISE_RES ) } ), 0.0, 8.0 );
		let qM = cam + rd.xz * tM;
		let w = cloudsWeather( qM, clamp( lodS - 2.0, 0.0, 6.0 ) );
		// the heap one step toward the sun from the middle of the path: what shades this crossing
		let heapS = cloudsHeap( qM + L.xz * 340.0, w, lodS + 1.0 );
		let riseS = L.y * 340.0 / thick;
		let E = cloudsParams.sunE * select( cloudsEarthLit( ( cloudsParams.bottom + cloudsParams.top ) * 0.5, rd.xz * tM ), 1.0, moon );
		// against the sun the thin parts glow
		let fwd = cloudsHG( cosT, 0.8 ) * 0.8 + cloudsHG( cosT, 0.35 ) * 0.2;
		var T = 1.0;
		for ( var i = 0; i < ${ slices }; i ++ ) {
			let ya = f32( i ) / ${ f( slices ) };
			let yb = ya + ${ f( 1 / slices ) };
			let ym = ya + ${ f( 0.5 / slices ) };
			let t = tA + ( tB - tA ) * ym;
			let q = cam + rd.xz * t;
			let heap = cloudsHeap( q, w, lodS );
			if ( heap.y > ya ) {
				var fill = 1.0;
				var bump = 0.5;
				if ( heap.y - 0.27 < yb ) {
${ lumps ? `					bump = textureSampleLevel( cloudsNoise, smpLinearRepeat, q * ${ f( 1 / TILE_D ) } + cloudsParams.ofsD + vec2f( ya * 0.37, ya * 0.61 ), lodD ).b;` : '' }
					// the cauliflower eats the edge, more the higher up: flat bases, billowed heads
					let eaten = ( 1.0 - bump ) * mix( 0.05, 0.26, ya );
					fill = sat( ( heap.y - eaten - ya ) * ${ f( slices ) } );
				}
				if ( fill > 0.002 ) {
					let a = 1.0 - exp( - fill * ${ f( SIGMA ) } * cloudsParams.densityScale * ds );
					// the cloud between this stretch and the sun: what is left of the heap above it, here and sunward
					let over = max( heap.y - ym, 0.0 ) * 0.6 + max( heapS.y - ym - riseS, 0.0 );
					let tauS = over * thick * 0.0048;
					let lit = exp( - tauS ) * 0.25 + 0.75 / ( 1.0 + tauS );
					let hy = sat( ym / max( heap.y, 0.1 ) );
					let crease = bump * 0.5 + 0.6;
					let S = E * ( lit * 0.26 * crease + fwd * exp( - tauS * 0.7 ) * 0.85 )
						+ amb * ( mix( 0.5, 1.12, sqrt( hy ) ) * crease * 1.05 );
					let air = exp( - t * ${ f( 1 / AIR ) } );
					let dT = T * a;
					Lsum += S * ( dT * air );
					opac += dT * air;
					T *= 1.0 - a;
					if ( T < 0.01 ) { break; }
				}
			}
		}
	}
	var res = vec4f( Lsum, 1.0 - opac );
	// ---- cirrus: a sheet of ice fibres far above, drawn out along the upper wind
	if ( cloudsParams.cirrus > 0.004 ) {
		let tC = cloudsShell( camY, mu, cloudsParams.cirrusAlt );
		let qC = cam + rd.xz * tC;
		let uvC = vec2f( qC.x * CLD_CC + qC.y * CLD_CS, qC.y * CLD_CC - qC.x * CLD_CS ) * ${ f( 1 / TILE_C ) } + cloudsParams.ofsC;
		let lodC = clamp( log2( max( tC * pxAngle, 1.0 ) / ${ f( TILE_C / CLOUD_NOISE_RES ) } ) + 0.5, 0.0, 7.0 );
		let c1 = textureSampleLevel( cloudsNoise, smpLinearRepeat, uvC, lodC );
${ fine ? `		let c2 = textureSampleLevel( cloudsNoise, smpLinearRepeat, uvC * 3.3 + vec2f( 0.37, 0.61 ), lodC + 1.7 ).a;
		let fib = smoothstep( 0.42, 0.95, c1.a * 0.62 + c2 * 0.38 );` : `		let fib = smoothstep( 0.42, 0.95, c1.a );` }
		let field = smoothstep( 0.35, 0.8, c1.g );
		let tau = cloudsParams.cirrus * ( cloudsParams.coverage * 0.5 + 0.78 ) * 0.62 * field * ( fib * 0.9 + 0.1 );
		// the slant path, bounded so the veil is not a white band on the horizon
		let alpha = 1.0 - exp( - tau / max( mu, 0.25 ) );
		let EC = cloudsParams.sunEHigh * select( cloudsEarthLit( cloudsParams.cirrusAlt, rd.xz * tC ), 1.0, moon );
		// ice: a strong forward peak, some light to the side and back
		let ph = cloudsHG( cosT, 0.85 ) * 0.4 + cloudsHG( cosT, 0.3 ) * 0.35 + cloudsHG( cosT, -0.15 ) * 0.25;
		let Ts = exp( - tau * 0.5 / max( L.y, 0.1 ) );
		let airC = exp( - tC * ${ f( 0.45 / AIR ) } );
		let LC = ( EC * ( ph * Ts + ( 1.0 - Ts ) * 0.06 ) + amb * 0.9 ) * ( alpha * airC );
		res = vec4f( res.rgb + LC * res.a, res.a * ( 1.0 - alpha * airC ) );
	}
	let above = smoothstep( -0.045, -0.02, rd.y );
	return vec4f( res.rgb * above, mix( 1.0, res.a, above ) );
}
`;
}
export class Clouds {
	constructor( renderer, atmosphere, { quality = 'balanced' } = {} ) {
		this.renderer = renderer;
		this.atmosphere = atmosphere;
		this.resolutionScale = 1; // the ray march's knob: nothing here is traced, so nothing hangs on it now
		const wind0 = new Vector2().copy( G.windDir.value ).normalize().multiplyScalar( 12 );
		// the upper wind: veered from the trades, and faster
		const high = Math.atan2( wind0.y, wind0.x ) + 0.6;
		this._cc = Math.cos( high );
		this._cs = Math.sin( high );
		this._hx = this._cc * 26;
		this._hz = this._cs * 26;
		this._dx = 0; this._dz = 0; // how far the wind has carried the heaps (m, doubles: never wrapped here)
		this._cx = 0; this._cz = 0; // and the cirrus
		this._seen = false;
		this.params = new UniformBlock( 'CloudsParams', {
			coverage: [ 'f32', 0.45 ],
			densityScale: [ 'f32', 1 ],
			bottom: [ 'f32', 950 ],
			top: [ 'f32', 2350 ],
			// cirrus veil: amount 0..1 and altitude (m)
			cirrus: [ 'f32', 0.5 ],
			cirrusAlt: [ 'f32', 9000 ],
			shadowStrength: [ 'f32', 0.8 ],
			pxAngle: [ 'f32', 0.001 ], // a pixel's width as an angle
			moon: [ 'f32', 0 ], // 1: the key light is the moon
			wind: [ 'vec2f', wind0 ], // m/s; the heaps drift along it
			// the wind's carry, as a fraction of each tile (wrapped on the CPU, so it stays exact for ever)
			ofsW: [ 'vec2f', new Vector2() ],
			ofsS: [ 'vec2f', new Vector2() ],
			ofsD: [ 'vec2f', new Vector2() ],
			ofsC: [ 'vec2f', new Vector2() ],
			shadowOfs: [ 'vec2f', new Vector2() ], // from a point on the ground to where its ray to the key light meets the layer
			sunE: [ 'vec3f', new Vector3( 1, 1, 1 ) ], // the key light at the heaps
			sunEHigh: [ 'vec3f', new Vector3( 1, 1, 1 ) ], // and at the cirrus
		}, { label: 'clouds' } );
		const U = this.params.fields;
		// the same handles as before
		this.coverage = U.coverage;
		this.densityScale = U.densityScale;
		this.bottom = U.bottom;
		this.top = U.top;
		this.wind = U.wind;
		this.shadowStrength = U.shadowStrength;
		this.cirrus = U.cirrus;
		this.cirrusAlt = U.cirrusAlt;
		this.offset = new Vector2();
		this.noiseTex = new Texture( { label: 'cloudNoise', width: CLOUD_NOISE_RES, height: CLOUD_NOISE_RES, format: 'rgba8unorm', mips: true, usage: [ 'sample', 'copyDst' ], sampler: 'linearRepeat', data: makeCloudNoise() } );
		generateMipmaps( this.noiseTex );
		this._buildModules( SLICES[ quality ] || SLICES.balanced );
	}
	_buildModules( slices ) {
		const wc = Math.cos( WEATHER_TURN ), ws = Math.sin( WEATHER_TURN );
		// the field itself and its shadow: one texture (every lit material carries this)
		this.shadowModule = new ShaderModule( {
			name: 'cloudsShadow',
			deps: [ commonModule ],
			uniforms: this.params,
			uniformName: 'cloudsParams',
			bindings: { cloudsNoise: { texture: this.noiseTex } },
			code: /* wgsl */`
// the weather over a point (0..1, evenly spread): fields of cloud and clear lanes, and how tall the heaps grow
fn cloudsWeather( q: vec2f, lod: f32 ) -> f32 {
	let r = vec2f( q.x * ${ f( wc ) } + q.y * ${ f( ws ) }, q.y * ${ f( wc ) } - q.x * ${ f( ws ) } );
	return textureSampleLevel( cloudsNoise, smpLinearRepeat, r * ${ f( 1 / TILE_W ) } + cloudsParams.ofsW, lod ).g;
}
// The heap standing over a point: x = how deep into it the point is (0 at its edge, 1 in its core), y = how
// high it stands there as a fraction of the layer (a dome: steep at its edge, taller in thick weather).
// The texture is evenly spread, so exactly the cover asked for stands above the threshold.
fn cloudsHeap( q: vec2f, w: f32, lod: f32 ) -> vec2f {
	let s = textureSampleLevel( cloudsNoise, smpLinearRepeat, q * ${ f( 1 / TILE_S ) } + cloudsParams.ofsS, lod ).r;
	let cov = sat( cloudsParams.coverage * ( 0.5 + w ) );
	let c = sat( ( s - 1.0 + cov ) / max( cov, 0.03 ) );
	return vec2f( c, sqrt( c ) * mix( 0.45, 1.0, w ) );
}
// cloud shadow (1 = clear) at a world position: the heap where the point's ray to the key light meets the layer,
// read softly (a cloud's shadow has no hard edge), never quite black under its core
fn cloudsShadow( worldXZ: vec2f ) -> f32 {
	let q = worldXZ + cloudsParams.shadowOfs;
	let heap = cloudsHeap( q, cloudsWeather( q, 1.0 ), 2.5 );
	return 1.0 - cloudsParams.shadowStrength * ( 1.0 - exp( - heap.y * 9.0 * cloudsParams.densityScale ) );
}
`,
		} );
		// what the sky, the environment and the water read
		this.module = new ShaderModule( {
			name: 'clouds',
			deps: [ commonModule, this.shadowModule ],
			uniforms: this.params,
			uniformName: 'cloudsParams',
			code: /* wgsl */`
const CLD_CC: f32 = ${ f( this._cc ) };
const CLD_CS: f32 = ${ f( this._cs ) };
// Henyey-Greenstein
fn cloudsHG( c: f32, g: f32 ) -> f32 { return ( ( 1.0 - g * g ) * 0.0795775 ) / pow( max( 1.0 + g * g - 2.0 * g * c, 1e-4 ), 1.5 ); }
// how far along a ray of height mu, from camY up, the shell at altitude H is (the eye below it; round earth)
fn cloudsShell( camY: f32, mu: f32, H: f32 ) -> f32 {
	let b = ( ${ f( EARTH_R ) } + camY ) * mu;
	let c = ( camY - H ) * ( ${ f( 2 * EARTH_R ) } + camY + H );
	let s = sqrt( max( b * b - c, 0.0 ) );
	return select( - b + s, - c / ( b + s ), b > 0.0 );
}
// whether the sun still reaches a point alt up and pxz from the eye: its horizon dips with its height, and the
// level tilts with distance, so the far side of the sky goes dark first
fn cloudsEarthLit( alt: f32, pxz: vec2f ) -> f32 {
	let mu = frame.sunDir.y + dot( frame.sunDir.xz, pxz ) * ${ f( 1 / EARTH_R ) };
	return smoothstep( -0.006, 0.006, mu + sqrt( max( alt, 0.0 ) * ${ f( 2 / EARTH_R ) } ) );
}
${ layersWGSL( 'View', { slices, lumps: true, fine: true } ) }
${ layersWGSL( 'Far', { slices: 3, lumps: false, fine: false } ) }
// vec4( in-scattered radiance, transmittance ) for a direction: reflections, the environment, Snell's window
fn cloudsSample( dir: vec3f ) -> vec4f { return cloudsLayersFar( dir, 0.0045 ); }
// how much of the sun's disc shows through: nothing through the last trace of a thick heap
fn cloudsSunTransmittance( T: f32 ) -> f32 { return T * smoothstep( 0.004, 0.04, T ); }
// the sky as the eye sees it
fn cloudsSampleView( dir: vec3f ) -> vec4f { return cloudsLayersView( dir, cloudsParams.pxAngle ); }
`,
		} );
	}
	update( dt, camera ) {
		const U = this.params.fields, p = camera.position;
		// The wind carries the field. When the world's origin is moved under the traveller (or he is carried to
		// another island) the eye jumps but the sky must not: the jump is taken out again.
		let jx = 0, jz = 0;
		if ( this._seen ) {
			const dx = p.x - this._lastX, dz = p.z - this._lastZ;
			if ( dx * dx + dz * dz > 62500 ) { jx = dx; jz = dz; }
		}
		this._seen = true;
		this._lastX = p.x;
		this._lastZ = p.z;
		const w = U.wind.value;
		this._dx -= w.x * dt + jx;
		this._dz -= w.y * dt + jz;
		this._cx -= this._hx * dt + jx;
		this._cz -= this._hz * dt + jz;
		this.offset.set( - this._dx, - this._dz );
		const fr = ( x ) => x - Math.floor( x );
		const wc = Math.cos( WEATHER_TURN ), ws = Math.sin( WEATHER_TURN );
		U.ofsS.value.set( fr( this._dx / TILE_S ), fr( this._dz / TILE_S ) );
		U.ofsD.value.set( fr( this._dx / TILE_D ), fr( this._dz / TILE_D ) );
		U.ofsW.value.set( fr( ( this._dx * wc + this._dz * ws ) / TILE_W ), fr( ( this._dz * wc - this._dx * ws ) / TILE_W ) );
		U.ofsC.value.set( fr( ( this._cx * this._cc + this._cz * this._cs ) / TILE_C ), fr( ( this._cz * this._cc - this._cx * this._cs ) / TILE_C ) );
		// the key light where the clouds are: the sun through the air it has crossed to reach that height, or the moon
		const sun = this.atmosphere.sunDir.value, key = G.sunDir.value;
		const moon = key.x * sun.x + key.y * sun.y + key.z * sun.z < 0.9999;
		U.moon.value = moon ? 1 : 0;
		if ( moon ) {
			const c = G.sunColor.value;
			U.sunE.value.set( c.r, c.g, c.b );
			U.sunEHigh.value.set( c.r, c.g, c.b );
		} else {
			const I0 = this.atmosphere.sunIlluminance.value;
			sunlightAt( ( U.bottom.value + U.top.value ) * 0.0005, sun.y, I0, U.sunE.value );
			sunlightAt( U.cirrusAlt.value * 0.001, sun.y, I0, U.sunEHigh.value );
		}
		// where a point's ray to the key light meets the middle of the layer
		const reach = ( U.bottom.value + U.top.value ) * 0.5 / Math.max( key.y, 0.12 );
		U.shadowOfs.value.set( key.x * reach, key.z * reach );
		const rows = G.resolution && G.resolution.value ? G.resolution.value.y : 1080;
		U.pxAngle.value = 2 * Math.tan( ( camera.fov || 60 ) * Math.PI / 360 ) / Math.max( rows, 240 );
	}
}
