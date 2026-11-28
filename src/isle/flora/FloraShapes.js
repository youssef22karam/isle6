
// The plants of the land, as shapes: island29's, made again for the island's own renderer.
//
// island29 built its palms, ferns and grasses with one small mesh builder (tubes for wood, `frond` for anything
// leaf-like: a strip that leaves a point at a pitch and droops along its length, folded in a V and twisted) and
// gave the fronds their leaflets with a painted texture. The builder is ported here as it was; the textures are
// not carried over - the leaflets are worked out in the shader instead (FloraMaterial.js), from the same numbers
// the painting used. Nothing here knows about the engine: it only makes arrays.
//
// Every vertex carries: position, normal, uv (x across a leaf, y along it or up a trunk), colour (what it
// multiplies), and `plant` = ( how far the wind may move it, which part it is, how high up the plant, how dry ).
//   part 0 wood   1 frond (leaflets cut by the shader)   2 broad leaf   3 fruit, blossom   4 blade of tall grass
const TAU = Math.PI * 2;
export function rng( seed ) {
	let a = seed >>> 0;
	return () => {
		a = ( a + 0x6d2b79f5 ) >>> 0;
		let t = a;
		t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
		t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;
	};
}
const mixc = ( a, b, t ) => [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t, a[ 2 ] + ( b[ 2 ] - a[ 2 ] ) * t ];
class Builder {
	constructor() {
		this.pos = [];
		this.nor = [];
		this.uv = [];
		this.col = [];
		this.plant = [];
		this.idx = [];
		this.n = 0;
		this.dry = 0;
	}
	v( x, y, z, nx, ny, nz, u, v, c, sway, part ) {
		this.pos.push( x, y, z );
		this.nor.push( nx, ny, nz );
		this.uv.push( u, v );
		this.col.push( c[ 0 ], c[ 1 ], c[ 2 ], 1 );
		this.plant.push( sway, part, 0, this.dry );
		return this.n ++;
	}
	quad( a, b, c, d ) {
		this.idx.push( a, b, c, a, c, d );
	}
	// a limb through points, of a radius at each, its colour and its freedom to sway given along it (0..1)
	tube( pts, radii, sides, colorAt, swayAt ) {
		const last = pts.length - 1;
		let prev = null;
		for ( let n = 0; n <= last; n ++ ) {
			const t = n / last, a = pts[ Math.max( n - 1, 0 ) ], b = pts[ Math.min( n + 1, last ) ], p = pts[ n ];
			let tx = b[ 0 ] - a[ 0 ], ty = b[ 1 ] - a[ 1 ], tz = b[ 2 ] - a[ 2 ];
			const tl = Math.hypot( tx, ty, tz ) || 1;
			tx /= tl; ty /= tl; tz /= tl;
			// two directions across the limb: x-axis cross the way it runs, and that cross the way it runs
			let hy = - tz, hz = ty;
			const hl = Math.hypot( hy, hz );
			if ( hl < 1e-4 ) { hy = 0; hz = 1; } else { hy /= hl; hz /= hl; }
			const lx = hy * tz - hz * ty, ly = hz * tx, lz = - hy * tx;
			const ring = [], col = colorAt( t ), sway = swayAt( t ), r = radii[ n ];
			for ( let s = 0; s <= sides; s ++ ) {
				const f = s / sides * TAU, c = Math.cos( f ), si = Math.sin( f );
				const dx = lx * si, dy = hy * c + ly * si, dz = hz * c + lz * si;
				ring.push( this.v( p[ 0 ] + dx * r, p[ 1 ] + dy * r, p[ 2 ] + dz * r, dx, dy, dz, s / sides, t, col, sway, 0 ) );
			}
			if ( prev ) for ( let s = 0; s < sides; s ++ ) this.quad( prev[ s ], prev[ s + 1 ], ring[ s + 1 ], ring[ s ] );
			prev = ring;
		}
	}
	// island29's frond: leaves `o` heading `yaw` at `pitch` above the level and droops by `droop` along its
	// length; `width` across (times `shape( along )` if given), folded in a V by `fold`, twisted by `twist`.
	frond( o, yaw, len, width, pitch, droop, segs, col, sway, fold = 0.16, twist = 0, part = 1, shape = null ) {
		const u = Math.cos( yaw ), d = Math.sin( yaw ), px = - d, pz = u;
		let fx = o[ 0 ], fy = o[ 1 ], fz = o[ 2 ];
		const step = len / segs, rows = [];
		for ( let m = 0; m <= segs; m ++ ) {
			const w = m / segs, e = pitch - droop * Math.pow( w, 1.7 ), k = Math.cos( e ), r = Math.sin( e );
			const hx = k * u, hy = r, hz = k * d; // the way it runs here
			let tx = - pz * hy, ty = pz * hx - px * hz, tz = px * hy; // its upper face
			const tl = Math.hypot( tx, ty, tz ) || 1;
			tx /= tl; ty /= tl; tz /= tl;
			const tw = twist * w, ct = Math.cos( tw ), st = Math.sin( tw );
			const qx = px * ct + tx * st, qy = ty * st, qz = pz * ct + tz * st; // across it
			const g = width * 0.5 * ( shape ? shape( w ) : 1 ), lift = fold * g;
			const nx = tx * 0.55, ny = ty * 0.55 + 0.45, nz = tz * 0.55; // lit a little as if it faced the sky
			const shade = 0.62 + 0.38 * Math.min( 1, w * 1.4 ), c = [ col[ 0 ] * shade, col[ 1 ] * shade, col[ 2 ] * shade ];
			const sw = sway * w * w;
			rows.push( [
				this.v( fx - qx * g + tx * lift, fy - qy * g + ty * lift, fz - qz * g + tz * lift, nx, ny, nz, 0, w, c, sw, part ),
				this.v( fx, fy, fz, nx, ny, nz, 0.5, w, c, sw, part ),
				this.v( fx + qx * g + tx * lift, fy + qy * g + ty * lift, fz + qz * g + tz * lift, nx, ny, nz, 1, w, c, sw, part ),
			] );
			fx += hx * step; fy += hy * step; fz += hz * step;
		}
		for ( let m = 0; m < segs; m ++ ) {
			const a = rows[ m ], b = rows[ m + 1 ];
			this.quad( a[ 0 ], a[ 1 ], b[ 1 ], b[ 0 ] );
			this.quad( a[ 1 ], a[ 2 ], b[ 2 ], b[ 1 ] );
		}
	}
	// a nut, a blossom
	blob( x, y, z, rx, ry, col, sway, lon = 6, lat = 3 ) {
		const rows = [];
		for ( let j = 0; j <= lat; j ++ ) {
			const a = j / lat * Math.PI, sy = Math.cos( a ), sr = Math.sin( a ), row = [];
			for ( let i = 0; i <= lon; i ++ ) {
				const b = i / lon * TAU, nx = Math.cos( b ) * sr, nz = Math.sin( b ) * sr;
				row.push( this.v( x + nx * rx, y + sy * ry, z + nz * rx, nx, sy, nz, i / lon, j / lat, col, sway, 3 ) );
			}
			rows.push( row );
		}
		for ( let j = 0; j < lat; j ++ ) for ( let i = 0; i < lon; i ++ ) this.quad( rows[ j ][ i ], rows[ j ][ i + 1 ], rows[ j + 1 ][ i + 1 ], rows[ j + 1 ][ i ] );
	}
	finish() {
		let top = 0;
		for ( let i = 1; i < this.pos.length; i += 3 ) top = Math.max( top, this.pos[ i ] );
		for ( let i = 0; i < this.n; i ++ ) this.plant[ i * 4 + 2 ] = Math.min( 1, Math.max( 0, this.pos[ i * 3 + 1 ] / ( top || 1 ) ) );
		return { position: this.pos, normal: this.nor, uv: this.uv, color: this.col, plant: this.plant, index: this.idx, top, count: this.n };
	}
}
// A coconut palm (island29's `Gs`): a ringed trunk flared at the butt and curved toward +x - so a turn about its
// root aims the lean - and fifteen fronds round the crown by the golden angle, the young ones upright and the
// old ones hanging; finely made, it has dead fronds under the crown and its nuts.
export function buildPalm( seed, lo, { height, lean } ) {
	const R = rng( seed ), b = new Builder(), H = height, bow = lean * H;
	const segs = lo ? 4 : 10, pts = [], radii = [];
	for ( let i = 0; i <= segs; i ++ ) {
		const d = i / segs;
		pts.push( [ bow * d * d, - 0.4 + ( H + 0.4 ) * d, 0 ] );
		radii.push( 0.27 * ( 1 - 0.38 * d ) * ( 1 + 0.07 * Math.sin( d * 46 ) ) * ( 1 + 0.75 * Math.pow( 1 - d, 9 ) ) );
	}
	b.tube( pts, radii, lo ? 5 : 8, ( t ) => mixc( [ 0.34, 0.28, 0.2 ], [ 0.24, 0.2, 0.14 ], t * 0.8 ), ( t ) => t * t * 0.028 );
	const top = pts[ segs ], fronds = 15;
	for ( let i = 0; i < fronds; i ++ ) {
		const yaw = i / fronds * TAU * 2.618 + R() * 0.25, age = Math.pow( R(), 0.75 );
		const pitch = 0.98 - 0.9 * age + ( R() - 0.5 ) * 0.1, droop = 0.6 + 1.35 * age;
		const len = H * ( 0.36 + R() * 0.12 ) * ( 0.78 + 0.3 * age );
		const tint = mixc( [ 0.82, 0.95, 0.6 ], [ 1, 1.05, 0.7 ], R() ), twist = ( R() - 0.5 ) * 0.6;
		b.frond( [ top[ 0 ], top[ 1 ] - 0.15, top[ 2 ] ], yaw, len, len * 0.95, pitch, droop, lo ? 3 : 7, tint, 0.07, 0.2, twist );
	}
	if ( ! lo ) {
		b.dry = 1;
		for ( let i = 0; i < 4; i ++ ) b.frond( [ top[ 0 ], top[ 1 ] - 0.5, top[ 2 ] ], R() * TAU, H * 0.22, H * 0.2, - 0.2, 0.9, 4, [ 0.9, 0.9, 0.8 ], 0.05, 0.1 );
		b.dry = 0;
		for ( let i = 0; i < 5; i ++ ) {
			const a = R() * TAU;
			b.blob( top[ 0 ] + Math.cos( a ) * 0.42, top[ 1 ] - 0.55, top[ 2 ] + Math.sin( a ) * 0.42, 0.2, 0.24, [ 0.2, 0.17, 0.07 ], 0.028 );
		}
	}
	return b.finish();
}
// A ground fern (island29's `Us`): eleven fronds in a rosette.
export function buildFern( seed ) {
	const R = rng( seed ), b = new Builder(), s = 0.9 + R() * 0.7, n = 11;
	for ( let i = 0; i < n; i ++ ) {
		const yaw = i / n * TAU + ( R() - 0.5 ) * 0.45, len = s * ( 0.85 + R() * 0.45 ), pitch = 0.82 + R() * 0.38, droop = 1 + R() * 0.45;
		const tint = mixc( [ 0.8, 1, 0.55 ], [ 1, 1.1, 0.7 ], R() ), twist = ( R() - 0.5 ) * 0.35;
		b.frond( [ Math.cos( yaw ) * 0.04, 0, Math.sin( yaw ) * 0.04 ], yaw, len, len * 0.4, pitch, droop, 4, tint, 0.06, 0.1, twist );
	}
	return b.finish();
}
// A tree fern (island29's `dr`, the single-crowned kind, at the size the real ones reach): a dark trunk swollen at
// the foot, and twenty fronds in three tiers - upright in the middle, arching round them, hanging below.
export function buildTreeFern( seed ) {
	const R = rng( seed ), b = new Builder(), H = 4.4 + R() * 2.2;
	const a = R() * TAU, off = ( R() - 0.5 ) * 0.06 * H, ox = Math.cos( a ) * off, oz = Math.sin( a ) * off, rad = H * 0.034;
	const segs = 5, pts = [], radii = [];
	for ( let i = 0; i <= segs; i ++ ) {
		const g = i / segs;
		pts.push( [ ox * g * g, - 0.55 + ( H + 0.55 ) * g, oz * g * g ] );
		radii.push( rad * ( 1 - 0.48 * g ) * ( 1 + 1.75 * Math.pow( 1 - g, 5 ) ) );
	}
	b.tube( pts, radii, 6, ( t ) => mixc( [ 0.14, 0.13, 0.09 ], [ 0.2, 0.2, 0.13 ], t ), ( t ) => t * t * 0.014 );
	const top = pts[ segs ];
	for ( let i = 0; i < 20; i ++ ) {
		const m = i / 20, yaw = m * TAU * 2.39996 + ( R() - 0.5 ) * 0.18, tier = m < 0.35 ? 0 : m < 0.75 ? 1 : 2;
		const pitch = tier === 0 ? 1.05 + R() * 0.2 : tier === 1 ? 0.55 + R() * 0.25 : - 0.05 + R() * 0.25;
		const droop = tier === 0 ? 0.75 + R() * 0.3 : tier === 1 ? 1.15 + R() * 0.35 : 1.35 + R() * 0.35;
		const len = H * ( tier === 1 ? 0.38 : 0.31 ) * ( 0.88 + R() * 0.24 );
		const tint = mixc( [ 0.68, 0.88, 0.42 ], [ 0.96, 1.08, 0.62 ], Math.min( 1, Math.max( 0, 1 - tier * 0.28 + ( R() - 0.5 ) * 0.2 ) ) );
		b.frond( [ top[ 0 ], top[ 1 ] - tier * 0.18, top[ 2 ] ], yaw, len, len * 0.48, pitch, droop, 4, tint, 0.065, 0.18, ( R() - 0.5 ) * 0.35 );
	}
	return b.finish();
}
// a leaf's outline along its length: nothing at the stalk, widest two fifths out, drawn to a point
const leafShape = ( w ) => Math.pow( Math.sin( Math.PI * Math.pow( w, 0.75 ) ), 0.7 );
// a stalk for the first third, then a broad heart of a leaf
const stalkLeaf = ( w ) => Math.max( 0.05 * ( 1 - w ), w < 0.36 ? 0 : Math.pow( Math.sin( Math.PI * Math.pow( ( w - 0.36 ) / 0.64, 0.62 ) ), 0.6 ) );
// A shrub: a few woody stems, leaves up each by the golden angle, a blossom at some of the tips (the shader lets
// only some shrubs flower). island29's shrub was a cloud of billboard leaf cards; this one is leaves.
export function buildShrub( seed ) {
	const R = rng( seed ), b = new Builder(), s = 1 + R() * 0.7, stems = 5;
	for ( let i = 0; i < stems; i ++ ) {
		const yaw = i / stems * TAU + R() * 0.9, out = ( 0.22 + R() * 0.45 ) * s, h = s * ( 0.55 + R() * 0.5 );
		const tx = Math.cos( yaw ) * out, tz = Math.sin( yaw ) * out;
		const stem = [ [ 0, - 0.1, 0 ], [ tx * 0.45, h * 0.6, tz * 0.45 ], [ tx, h, tz ] ];
		b.tube( stem, [ 0.034, 0.022, 0.011 ], 3, () => [ 0.2, 0.16, 0.1 ], ( t ) => t * t * 0.02 );
		for ( let j = 0; j < 5; j ++ ) {
			const t = 0.28 + 0.72 * ( j + 0.5 ) / 5, k = t < 0.5 ? t * 2 : ( t - 0.5 ) * 2, p0 = stem[ t < 0.5 ? 0 : 1 ], p1 = stem[ t < 0.5 ? 1 : 2 ];
			const len = s * ( 0.36 - 0.13 * t ) * ( 0.8 + R() * 0.4 ), tint = mixc( [ 0.75, 0.9, 0.55 ], [ 1.05, 1.1, 0.75 ], R() );
			b.frond( [ p0[ 0 ] + ( p1[ 0 ] - p0[ 0 ] ) * k, p0[ 1 ] + ( p1[ 1 ] - p0[ 1 ] ) * k, p0[ 2 ] + ( p1[ 2 ] - p0[ 2 ] ) * k ],
				yaw + j * 2.39996 + R() * 0.5, len, len * 0.44, 0.5 + R() * 0.5, 0.7 + R() * 0.6, 2, tint, 0.03 + 0.03 * t, 0.22, ( R() - 0.5 ) * 0.5, 2, leafShape );
		}
		if ( i < 3 ) b.blob( tx, h + 0.03, tz, 0.055, 0.04, [ 1, 1, 1 ], 0.02, 5, 2 );
	}
	return b.finish();
}
// A broad-leaved herb of wet ground (taro, elephant's ear): big leaves on arching stalks from one foot.
export function buildHerb( seed ) {
	const R = rng( seed ), b = new Builder(), s = 0.9 + R() * 0.6, n = 7;
	for ( let i = 0; i < n; i ++ ) {
		const yaw = i * 2.39996 + R() * 0.4, len = s * ( 1 + R() * 0.7 ), pitch = 1.18 - 0.5 * ( i / n ) + R() * 0.15, droop = 0.9 + R() * 0.7;
		const tint = mixc( [ 0.95, 1.15, 0.6 ], [ 1.25, 1.35, 0.85 ], R() );
		b.frond( [ Math.cos( yaw ) * 0.05, 0, Math.sin( yaw ) * 0.05 ], yaw, len, len * 0.5, pitch, droop, 6, tint, 0.05, 0.3, ( R() - 0.5 ) * 0.4, 2, stalkLeaf );
	}
	return b.finish();
}
// A clump of tall grass (island29's `ln`): blades leaning out of one foot, most green and some dead straw, a few
// carrying a seed head.
export function buildClump( seed ) {
	const R = rng( seed ), b = new Builder(), n = 18, segs = 3;
	for ( let i = 0; i < n; i ++ ) {
		const a = R() * TAU, rad = Math.sqrt( R() ) * 0.5, x0 = Math.cos( a ) * rad, z0 = Math.sin( a ) * rad;
		const h = 1.15 + R() * 1.45, lean = 0.07 + R() * 0.28, dir = R() * TAU, hw = ( 0.036 + R() * 0.032 ) * 1.3;
		const face = R() * Math.PI, wx = Math.cos( face ) * hw, wz = Math.sin( face ) * hw, dead = R() < 0.15;
		const c0 = dead ? [ 0.32, 0.29, 0.15 ] : [ 0.1, 0.18, 0.045 ], c1 = dead ? [ 0.44, 0.38, 0.2 ] : mixc( [ 0.25, 0.38, 0.1 ], [ 0.35, 0.43, 0.15 ], R() * 0.5 );
		const rows = [];
		let tipX = x0, tipZ = z0;
		for ( let j = 0; j <= segs; j ++ ) {
			const k = j / segs, off = lean * k * k * h, x = x0 + Math.cos( dir ) * off, z = z0 + Math.sin( dir ) * off, y = h * k * ( 1 - 0.08 * k * k ), taper = 1 - k * 0.92;
			const c = mixc( c0, c1, k ), sw = 0.05 * k * k;
			rows.push( b.v( x - wx * taper, y, z - wz * taper, - Math.sin( face ), 0.35, Math.cos( face ), 0, k, c, sw, 4 ),
				b.v( x + wx * taper, y, z + wz * taper, - Math.sin( face ), 0.35, Math.cos( face ), 1, k, c, sw, 4 ) );
			if ( j === segs - 1 ) { tipX = x; tipZ = z; }
		}
		for ( let j = 0; j < segs; j ++ ) b.quad( rows[ j * 2 ], rows[ j * 2 + 1 ], rows[ j * 2 + 3 ], rows[ j * 2 + 2 ] );
		if ( R() < 0.24 ) b.tube( [ [ tipX, h * 0.62, tipZ ], [ tipX, h * 0.8, tipZ ] ], [ 0.03, 0.022 ], 4, () => [ 0.3, 0.2, 0.1 ], () => 0.03 );
	}
	return b.finish();
}
// A tuft of the sward, as it stands at rest: blades round a point, each a tapering strip bent over a little.
// uv: x across a blade (0..1), y up it. colour: r = the blade's own phase, g = how readily it bends, b = its shade.
// With `flower`, one stalk (uv.x = 2) and a head of six petals (uv.x = 3) that the shader lets only some tufts keep.
export function buildTuft( { blades, segs, spread, height, width, seed, flower = false } ) {
	const R = rng( seed ), pos = [], nor = [], uv = [], col = [], idx = [];
	let n = 0;
	const put = ( x, y, z, nx, ny, nz, u, v, r, g, b ) => {
		pos.push( x, y, z );
		nor.push( nx, ny, nz );
		uv.push( u, v );
		col.push( r, g, b, 1 );
		return n ++;
	};
	for ( let i = 0; i < blades; i ++ ) {
		const a = ( i + R() * 0.8 ) / blades * TAU, rad = Math.sqrt( R() ) * spread, x0 = Math.cos( a ) * rad, z0 = Math.sin( a ) * rad;
		const h = height * ( 0.55 + R() * 0.6 ), hw = width * ( 0.7 + R() * 0.6 ) * 0.5;
		const face = R() * Math.PI, fx = Math.cos( face ), fz = Math.sin( face );
		const out = a + ( R() - 0.5 ) * 1.6, bend = h * ( 0.12 + R() * 0.3 ), ox = Math.cos( out ), oz = Math.sin( out );
		const phase = R(), flex = 0.6 + R() * 0.8, shade = R(), rows = [];
		for ( let j = 0; j < segs; j ++ ) {
			const k = j / segs, off = bend * k * k, y = h * k * ( 1 - 0.1 * k * k ), cx = x0 + ox * off, cz = z0 + oz * off, taper = 1 - 0.7 * k * k;
			rows.push( put( cx - fx * hw * taper, y, cz - fz * hw * taper, - fz, 0.3 + k * 0.4, fx, 0, k, phase, flex, shade ),
				put( cx + fx * hw * taper, y, cz + fz * hw * taper, - fz, 0.3 + k * 0.4, fx, 1, k, phase, flex, shade ) );
		}
		const tip = put( x0 + ox * bend, h * 0.9, z0 + oz * bend, - fz, 0.7, fx, 0.5, 1, phase, flex, shade );
		for ( let j = 0; j < segs - 1; j ++ ) idx.push( rows[ j * 2 ], rows[ j * 2 + 1 ], rows[ j * 2 + 3 ], rows[ j * 2 ], rows[ j * 2 + 3 ], rows[ j * 2 + 2 ] );
		idx.push( rows[ ( segs - 1 ) * 2 ], rows[ ( segs - 1 ) * 2 + 1 ], tip );
	}
	if ( flower ) {
		const h = height * 1.02, x = spread * 0.3, z = - spread * 0.2, sw = 0.004, phase = R();
		const s0 = put( x - sw, 0, z, 0, 0.4, 1, 2, 0, phase, 0.7, 0.5 );
		put( x + sw, 0, z, 0, 0.4, 1, 2, 0, phase, 0.7, 0.5 );
		put( x - sw * 0.6, h, z, 0, 0.4, 1, 2, 1, phase, 0.7, 0.5 );
		put( x + sw * 0.6, h, z, 0, 0.4, 1, 2, 1, phase, 0.7, 0.5 );
		idx.push( s0, s0 + 1, s0 + 3, s0, s0 + 3, s0 + 2 );
		const c = put( x, h + 0.004, z, 0, 1, 0, 3, 1, phase, 0.7, 0.2 ), rim = [];
		for ( let i = 0; i < 6; i ++ ) {
			const a = i / 6 * TAU, r = 0.034 * ( i % 2 ? 0.82 : 1 );
			rim.push( put( x + Math.cos( a ) * r, h + 0.013, z + Math.sin( a ) * r, Math.cos( a ) * 0.3, 1, Math.sin( a ) * 0.3, 3, 1, phase, 0.7, 1 ) );
		}
		for ( let i = 0; i < 6; i ++ ) idx.push( c, rim[ i ], rim[ ( i + 1 ) % 6 ] );
	}
	return { position: pos, normal: nor, uv, color: col, index: idx, count: n };
}
