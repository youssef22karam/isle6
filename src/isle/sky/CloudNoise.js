
// The one texture the sky's clouds are drawn from (sky/Clouds.js): four tileable noises in a 512 x 512 RGBA8,
// made once on the CPU when the island loads (a fraction of a second) and never touched again.
//
//   r  heaps    worley fbm (6 / 12 / 24 cells) swollen by perlin: where the cumulus stand, and how deep into one a point is
//   g  weather  perlin fbm (3 / 6 / 12): fields of cloud and clear lanes, and how tall the heaps grow there
//   b  lumps    worley fbm (12 / 24 / 48): the cauliflower that eats their edges
//   a  fibres   value fbm in long cells, curled by a broad warp: cirrus
//
// Every channel is then spread evenly over 0..1 - each value replaced by its rank among its own - so a threshold
// t leaves exactly 1 - t of the sky above it. That is what lets "cloud cover 45 %" mean 45 % with no tuning, and
// it makes every shaping curve in the shader behave the same whatever the noise underneath happened to be.
export const CLOUD_NOISE_RES = 512;
function hash( x, y, s ) {
	let h = Math.imul( x, 374761393 ) ^ Math.imul( y, 668265263 ) ^ Math.imul( s, 1442695041 );
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 );
	return ( h ^ ( h >>> 16 ) ) >>> 0;
}
// What stands at every point of a lattice of cx x cy cells, worked out once: two numbers to a point.
function lattice( cx, cy, seed, make ) {
	const t = new Float32Array( cx * cy * 2 );
	for ( let j = 0; j < cy; j ++ ) for ( let i = 0; i < cx; i ++ ) make( hash( i, j, seed ), t, ( j * cx + i ) * 2 );
	return t;
}
const asPoint = ( h, t, k ) => { t[ k ] = ( h & 0xffff ) / 65536; t[ k + 1 ] = ( h >>> 16 ) / 65536; };
const asSlope = ( h, t, k ) => { const a = h / 4294967296 * 6.2831853; t[ k ] = Math.cos( a ); t[ k + 1 ] = Math.sin( a ); };
const asValue = ( h, t, k ) => { t[ k ] = h / 4294967296; };
// distance to the nearest of the points scattered one to a cell, in cells (0 at a point, about 1 at most); u, v in 0..1
function worley( pts, cells, u, v ) {
	const x = u * cells, y = v * cells, xi = Math.floor( x ), yi = Math.floor( y );
	let best = 4;
	for ( let dy = - 1; dy <= 1; dy ++ ) {
		const cy = yi + dy, row = ( cy < 0 ? cy + cells : cy >= cells ? cy - cells : cy ) * cells;
		for ( let dx = - 1; dx <= 1; dx ++ ) {
			const cx = xi + dx, k = ( row + ( cx < 0 ? cx + cells : cx >= cells ? cx - cells : cx ) ) * 2;
			const px = cx + pts[ k ] - x, py = cy + pts[ k + 1 ] - y, d = px * px + py * py;
			if ( d < best ) best = d;
		}
	}
	return Math.min( 1, Math.sqrt( best ) );
}
// gradient noise, about -0.7 .. 0.7; u, v in 0..1
function gnoise( g, cells, u, v ) {
	const x = u * cells, y = v * cells, xi = Math.floor( x ), yi = Math.floor( y ), fx = x - xi, fy = y - yi;
	const sx = fx * fx * fx * ( fx * ( fx * 6 - 15 ) + 10 ), sy = fy * fy * fy * ( fy * ( fy * 6 - 15 ) + 10 );
	const x1 = xi + 1 >= cells ? 0 : xi + 1, y1 = yi + 1 >= cells ? 0 : yi + 1;
	const k00 = ( yi * cells + xi ) * 2, k10 = ( yi * cells + x1 ) * 2, k01 = ( y1 * cells + xi ) * 2, k11 = ( y1 * cells + x1 ) * 2;
	const a = g[ k00 ] * fx + g[ k00 + 1 ] * fy, b = g[ k10 ] * ( fx - 1 ) + g[ k10 + 1 ] * fy;
	const c = g[ k01 ] * fx + g[ k01 + 1 ] * ( fy - 1 ), d = g[ k11 ] * ( fx - 1 ) + g[ k11 + 1 ] * ( fy - 1 );
	return ( a + ( b - a ) * sx ) * ( 1 - sy ) + ( c + ( d - c ) * sx ) * sy;
}
// value noise whose cells need not be square: long cells make streaks (u, v anywhere: it wraps)
function vnoise( t, cx, cy, u, v ) {
	const x = ( u - Math.floor( u ) ) * cx, y = ( v - Math.floor( v ) ) * cy;
	const xi = Math.min( Math.floor( x ), cx - 1 ), yi = Math.min( Math.floor( y ), cy - 1 ), fx = x - xi, fy = y - yi;
	const sx = fx * fx * ( 3 - 2 * fx ), sy = fy * fy * ( 3 - 2 * fy ), x1 = xi + 1 >= cx ? 0 : xi + 1, y1 = yi + 1 >= cy ? 0 : yi + 1;
	const a = t[ ( yi * cx + xi ) * 2 ], b = t[ ( yi * cx + x1 ) * 2 ], c = t[ ( y1 * cx + xi ) * 2 ], d = t[ ( y1 * cx + x1 ) * 2 ];
	return ( a + ( b - a ) * sx ) * ( 1 - sy ) + ( c + ( d - c ) * sx ) * sy;
}
// each value's rank among all of them, written to one channel
function spread( src, out, channel ) {
	const n = src.length, BINS = 4096, hist = new Uint32Array( BINS );
	let lo = Infinity, hi = - Infinity;
	for ( let i = 0; i < n; i ++ ) {
		const x = src[ i ];
		if ( x < lo ) lo = x;
		if ( x > hi ) hi = x;
	}
	const k = ( BINS - 1 ) / Math.max( hi - lo, 1e-9 );
	for ( let i = 0; i < n; i ++ ) hist[ ( ( src[ i ] - lo ) * k ) | 0 ] ++;
	const rank = new Float32Array( BINS );
	let acc = 0;
	for ( let b = 0; b < BINS; b ++ ) {
		rank[ b ] = ( acc + hist[ b ] * 0.5 ) / n;
		acc += hist[ b ];
	}
	for ( let i = 0; i < n; i ++ ) out[ i * 4 + channel ] = Math.round( rank[ ( ( src[ i ] - lo ) * k ) | 0 ] * 255 );
}
export function makeCloudNoise( res = CLOUD_NOISE_RES ) {
	const n = res * res;
	const heaps = new Float32Array( n ), weather = new Float32Array( n ), lumps = new Float32Array( n ), fibres = new Float32Array( n );
	// the lattices, each made once
	const hp = [ 6, 12, 24 ].map( ( c, i ) => lattice( c, c, 11 + i, asPoint ) );
	const sw = [ 4, 8, 16 ].map( ( c, i ) => lattice( c, c, 21 + i, asSlope ) );
	const wt = [ 3, 6, 12 ].map( ( c, i ) => lattice( c, c, 31 + i, asSlope ) );
	const lm = [ 12, 24, 48 ].map( ( c, i ) => lattice( c, c, 41 + i, asPoint ) );
	const warpU = lattice( 3, 3, 51, asValue ), warpV = lattice( 3, 3, 52, asValue );
	const fb = [ 0, 1, 2, 3 ].map( ( o ) => lattice( 3 << o, 16 << o, 61 + o, asValue ) );
	for ( let j = 0; j < res; j ++ ) {
		const v = ( j + 0.5 ) / res;
		for ( let i = 0; i < res; i ++ ) {
			const u = ( i + 0.5 ) / res, k = j * res + i;
			const billow = 1 - ( worley( hp[ 0 ], 6, u, v ) * 0.625 + worley( hp[ 1 ], 12, u, v ) * 0.25 + worley( hp[ 2 ], 24, u, v ) * 0.125 );
			const swell = Math.min( 1, Math.max( 0, ( gnoise( sw[ 0 ], 4, u, v ) * 0.5 + gnoise( sw[ 1 ], 8, u, v ) * 0.25 + gnoise( sw[ 2 ], 16, u, v ) * 0.125 ) * 1.3 + 0.5 ) );
			heaps[ k ] = billow + swell * ( 1 - billow ) * 0.5;
			weather[ k ] = gnoise( wt[ 0 ], 3, u, v ) * 0.5 + gnoise( wt[ 1 ], 6, u, v ) * 0.25 + gnoise( wt[ 2 ], 12, u, v ) * 0.125;
			lumps[ k ] = 1 - ( worley( lm[ 0 ], 12, u, v ) * 0.625 + worley( lm[ 1 ], 24, u, v ) * 0.25 + worley( lm[ 2 ], 48, u, v ) * 0.125 );
			const wu = u + ( vnoise( warpU, 3, 3, u, v ) - 0.5 ) * 0.05, wv = v + ( vnoise( warpV, 3, 3, u, v ) - 0.5 ) * 0.035;
			let f = 0, amp = 0.5;
			for ( let o = 0; o < 4; o ++ ) {
				f += vnoise( fb[ o ], 3 << o, 16 << o, wu + o * 0.37, wv + o * 0.61 ) * amp;
				amp *= 0.5;
			}
			fibres[ k ] = f;
		}
	}
	const out = new Uint8Array( n * 4 );
	spread( heaps, out, 0 );
	spread( weather, out, 1 );
	spread( lumps, out, 2 );
	spread( fibres, out, 3 );
	return out;
}
