
// What grows on the land: palms, tree ferns, ferns, shrubs, broad-leaved herbs, clumps of tall grass, and a sward
// of grass over everything the terrain draws green. The plants are island29's (FloraShapes.js), set out here on
// the ground the island already has; nothing is loaded and nothing is stored - every square of ground grows the
// same plants every time it is come back to, from its own place in the world.
//
// Two ways of setting things out, by how many there are of them:
//
//   the sward   tens of thousands of tufts, so nothing is set out at all: two lattices of tufts follow the eye
//               (finely made near it, coarsely beyond) and each tuft finds its own ground in the vertex stage
//               (FloraMaterial.js). The lattice's window is pushed ahead of the eye - most of what lies behind
//               it is never seen - so the same number of tufts reach about half as far again where it looks.
//   the plants  hundreds, so they are grown square by square round the eye as the fresh-water weed is
//               (freshwater/Growth.js): trees in big squares out to where they are specks, undergrowth in small
//               ones close by. Palms are made twice, finely for those near and lightly for the rest.
//
// Where things grow follows the island: coconut palms crowd the back of the beach and lean out toward the water,
// stand in groves on the low ground and round the lakes, and thin out inland; tree ferns and ferns keep to the
// forest and the gullies; broad-leaved herbs and tall grass crowd the margins of fresh water; dune grass lines
// the back of the beach; shrubs are scattered through the meadow, some of them in flower.
import { Mesh, Vector3, InstancedBufferGeometry, Float32BufferAttribute, InstancedInterleavedBuffer, InterleavedBufferAttribute } from '../engine/index.js';
import { G } from '../core/Globals.js';
import { LAYERS } from '../core/SceneRenderer.js';
import { rng, buildPalm, buildFern, buildTreeFern, buildShrub, buildHerb, buildClump, buildTuft } from './FloraShapes.js';
import { createPlantMaterial, createGrassParams, createGrassMaterial } from './FloraMaterial.js';
const RECORD = 12; // floats to a plant: aRoot (x y z, size), aPose (turn, phase, -, -), aTint (r g b, -)
const TREE_CELL = 32, UNDER_CELL = 16; // metres to a square of ground
const TAU = Math.PI * 2;
const EMPTY = { empty: true };
// By quality: the two lattices of the sward (squares along a side, metres to a square, blades to a tuft, and how
// finely a near blade is cut), how far out trees and undergrowth are planted, within what distance a palm is the
// finely made one, how thickly things are planted, and the most of each kind that can stand at once.
export const TIERS = {
	high: { near: [ 144, 0.28, 8, 3 ], far: [ 256, 0.56, 6 ], treeR: 430, nearPalm: 90, underR: 120, thick: 1,
		cap: { palmNear: 240, palmFar: 2600, treefern: 600, fern: 2400, shrub: 1500, herb: 1700, clump: 2800 } },
	balanced: { near: [ 112, 0.31, 8, 3 ], far: [ 192, 0.62, 6 ], treeR: 340, nearPalm: 70, underR: 96, thick: 0.85,
		cap: { palmNear: 170, palmFar: 1800, treefern: 420, fern: 1600, shrub: 1000, herb: 1200, clump: 1900 } },
	light: { near: [ 72, 0.38, 6, 2 ], far: [ 112, 0.8, 5 ], treeR: 230, nearPalm: 48, underR: 66, thick: 0.6,
		cap: { palmNear: 90, palmFar: 800, treefern: 200, fern: 700, shrub: 450, herb: 550, clump: 850 } },
};
const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const sstep = ( a, b, x ) => { const t = clamp01( ( x - a ) / ( b - a ) ); return t * t * ( 3 - 2 * t ); };
const wrap = ( a, n ) => ( ( a % n ) + n ) % n;
function hash2( x, z, s ) {
	let h = Math.imul( x | 0, 374761393 ) ^ Math.imul( z | 0, 668265263 ) ^ Math.imul( s | 0, 1442695041 );
	h = Math.imul( h ^ h >>> 13, 1274126177 );
	return ( ( h ^ h >>> 16 ) >>> 0 ) / 4294967296;
}
// smooth noise of the world's own coordinates in 0..1: the groves and patches things grow in
function vnoise( x, z, s ) {
	const xi = Math.floor( x ), zi = Math.floor( z ), tx = x - xi, tz = z - zi;
	const sx = tx * tx * ( 3 - 2 * tx ), sz = tz * tz * ( 3 - 2 * tz );
	const a = hash2( xi, zi, s ), b = hash2( xi + 1, zi, s ), c = hash2( xi, zi + 1, s ), d = hash2( xi + 1, zi + 1, s );
	return ( a + ( b - a ) * sx ) * ( 1 - sz ) + ( c + ( d - c ) * sx ) * sz;
}
function geometryOf( shape ) {
	const g = new InstancedBufferGeometry();
	g.setAttribute( 'position', new Float32BufferAttribute( shape.position, 3 ) );
	g.setAttribute( 'normal', new Float32BufferAttribute( shape.normal, 3 ) );
	g.setAttribute( 'uv', new Float32BufferAttribute( shape.uv, 2 ) );
	g.setAttribute( 'color', new Float32BufferAttribute( shape.color, 4 ) );
	if ( shape.plant ) g.setAttribute( 'aPlant', new Float32BufferAttribute( shape.plant, 4 ) );
	g.setIndex( shape.index );
	return g;
}
// one square's plants of one kind, moved to where the square lies in the window and added to a layer
function put( layer, src, bx, bz ) {
	if ( ! src ) return true;
	const count = src.length / RECORD;
	if ( layer.n + count > layer.capacity ) return false;
	const dst = layer.data, o = layer.n * RECORD;
	dst.set( src, o );
	for ( let i = 0; i < count; i ++ ) {
		dst[ o + i * RECORD ] += bx;
		dst[ o + i * RECORD + 2 ] += bz;
	}
	layer.n += count;
	return true;
}
// Squares of ground round the eye, grown a few at a time (nearest first) and kept; `place` is called when what
// is in reach has changed.
class Ring {
	constructor( cell, radius, grow, place ) {
		this.cell = cell;
		this.radius = radius;
		this.grow = grow;
		this.place = place;
		this.cells = new Map();
		this.queue = [];
		this.dirty = true;
		this.tick = 0;
	}
	update( data, camera, budget ) {
		const C = this.cell, vx = camera.position.x + data.offsetX, vz = camera.position.z + data.offsetZ;
		const ccx = Math.floor( vx / C ), ccz = Math.floor( vz / C );
		if ( ccx !== this.ccx || ccz !== this.ccz || data.offsetX !== this.ox || data.offsetZ !== this.oz ) {
			this.ccx = ccx;
			this.ccz = ccz;
			this.ox = data.offsetX;
			this.oz = data.offsetZ;
			this.dirty = true;
			const n = Math.ceil( ( this.radius + C ) / C );
			this.queue = [];
			for ( let dz = - n; dz <= n; dz ++ ) for ( let dx = - n; dx <= n; dx ++ ) {
				if ( Math.hypot( dx, dz ) * C > this.radius + C ) continue;
				if ( ! this.cells.has( ( ccx + dx ) + ',' + ( ccz + dz ) ) ) this.queue.push( [ ccx + dx, ccz + dz, dx * dx + dz * dz ] );
			}
			this.queue.sort( ( a, b ) => a[ 2 ] - b[ 2 ] );
			// squares long left behind are let go; they grow the same when come back to
			if ( this.cells.size > 2600 ) for ( const key of this.cells.keys() ) {
				const [ x, z ] = key.split( ',' ).map( Number );
				if ( Math.abs( x - ccx ) > n + 3 || Math.abs( z - ccz ) > n + 3 ) this.cells.delete( key );
			}
		}
		const t0 = performance.now();
		while ( this.queue.length && performance.now() - t0 < budget ) {
			const [ cx, cz ] = this.queue.shift();
			const cell = this.grow( cx, cz );
			if ( ! cell ) continue; // its ground is not in the window yet: tried again when the eye has moved on
			this.cells.set( cx + ',' + cz, cell );
			if ( ! cell.empty ) this.dirty = true;
		}
		this.tick = ( this.tick + 1 ) % 6;
		if ( this.dirty && ( ! this.queue.length || this.tick === 0 ) ) {
			this.dirty = false;
			this.place( vx, vz );
		}
	}
	// the squares in reach, nearest first, each with where it lies in the window
	near( data, vx, vz ) {
		const C = this.cell, n = Math.ceil( ( this.radius + C ) / C ), out = [];
		for ( let dz = - n; dz <= n; dz ++ ) for ( let dx = - n; dx <= n; dx ++ ) {
			const cx = this.ccx + dx, cz = this.ccz + dz, cell = this.cells.get( cx + ',' + cz );
			if ( ! cell || cell.empty ) continue;
			const dist = Math.hypot( ( cx + 0.5 ) * C - vx, ( cz + 0.5 ) * C - vz );
			if ( dist > this.radius + C * 0.75 ) continue;
			out.push( { cell, dist, bx: cx * C - data.offsetX, bz: cz * C - data.offsetZ } );
		}
		return out.sort( ( a, b ) => a.dist - b.dist );
	}
}
const _dir = new Vector3();
export class Flora {
	// data: the terrain window (heightAt, sand / rock / path / gully, fFresh / fSeaDist, res / texel / origin,
	// offsetX / offsetZ). terrain: the Terrain (its gust field and its grassFade). terrainGPU: its maps' module.
	constructor( { scene, data, terrain, terrainGPU, quality = 'balanced' } ) {
		this.data = data;
		const t = this.tier = TIERS[ quality ] || TIERS.balanced;
		const add = ( mesh, name, shadow ) => {
			mesh.name = 'flora ' + name;
			mesh.frustumCulled = false; // it goes wherever the eye does
			mesh.castShadow = shadow;
			mesh.receiveShadow = true;
			mesh.staticVelocity = true;
			mesh.layers.set( LAYERS.OPAQUE );
			scene.add( mesh );
			return mesh;
		};
		// ---- the sward: finely made tufts near the eye (some carrying a flower), coarse ones beyond
		const [ nSide, nPitch, nBlades, nSegs ] = t.near, [ fSide, fPitch, fBlades ] = t.far;
		const nearReach = nSide * nPitch * 0.6, farReach = fSide * fPitch * 0.6;
		this.grids = [];
		const lattice = ( name, side, pitch, tall, inner, outer, shape ) => {
			const params = createGrassParams( { side, pitch, tall, inner, outer, gustOffset: terrain.gustOffset } );
			const geometry = geometryOf( shape );
			geometry.instanceCount = side * side;
			add( new Mesh( geometry, createGrassMaterial( name, terrainGPU.module, params ) ), 'grass ' + name, false );
			this.grids.push( { side, pitch, half: side * pitch * 0.5, params } );
		};
		lattice( 'Near', nSide, nPitch, 1, [ - 2, - 1 ], [ nearReach * 0.74, nearReach ],
			buildTuft( { blades: nBlades, segs: nSegs, spread: 0.2, height: 0.5, width: 0.026, seed: 71, flower: true } ) );
		lattice( 'Far', fSide, fPitch, 1.12, [ nearReach * 0.66, nearReach * 0.96 ], [ farReach * 0.72, farReach ],
			buildTuft( { blades: fBlades, segs: 1, spread: 0.36, height: 0.58, width: 0.062, seed: 72 } ) );
		// the terrain draws the ground under the sward as its shaded base, out to where the sward ends
		const fade = terrain.material && terrain.material.uniforms && terrain.material.uniforms.grassFade;
		if ( fade ) fade.value.set( farReach * 0.7, farReach );
		// ---- the plants
		const { params, plants } = createPlantMaterial();
		this.params = params;
		this.layers = {};
		const layer = ( key, shape, capacity, kind, fadeA, fadeB, shadow ) => {
			const geometry = geometryOf( shape ), buf = new Float32Array( capacity * RECORD ), buffer = new InstancedInterleavedBuffer( buf, RECORD );
			[ 'aRoot', 'aPose', 'aTint' ].forEach( ( name, i ) => geometry.setAttribute( name, new InterleavedBufferAttribute( buffer, 4, i * 4 ) ) );
			geometry.instanceCount = 0;
			const mesh = add( new Mesh( geometry, plants ), key, shadow );
			mesh.drawParams = [ kind, fadeA, fadeB ];
			mesh.visible = false;
			this.layers[ key ] = { geometry, data: buf, buffer, capacity, mesh, n: 0 };
		};
		const c = t.cap, NEVER = 1e6;
		// two palms: a tall one that leans far out, a shorter and straighter one; each finely made and lightly
		const tallPalm = { height: 13.5, lean: 0.3 }, shortPalm = { height: 9.5, lean: 0.14 };
		layer( 'palmA', buildPalm( 11, false, tallPalm ), c.palmNear, 0, NEVER, NEVER + 1, true );
		layer( 'palmAFar', buildPalm( 11, true, tallPalm ), c.palmFar, 0, t.treeR - 34, t.treeR - 4, true );
		layer( 'palmB', buildPalm( 23, false, shortPalm ), c.palmNear, 0, NEVER, NEVER + 1, true );
		layer( 'palmBFar', buildPalm( 23, true, shortPalm ), c.palmFar, 0, t.treeR - 34, t.treeR - 4, true );
		layer( 'treefern', buildTreeFern( 1419 ), c.treefern, 1, t.treeR * 0.62, t.treeR * 0.7, true );
		layer( 'fern', buildFern( 712 ), c.fern, 1, t.underR - 16, t.underR - 2, false );
		layer( 'shrub', buildShrub( 614 ), c.shrub, 2, t.underR - 16, t.underR - 2, false );
		layer( 'herb', buildHerb( 331 ), c.herb, 3, t.underR - 16, t.underR - 2, false );
		layer( 'clump', buildClump( 907 ), c.clump, 4, t.underR - 16, t.underR - 2, false );
		this.trees = new Ring( TREE_CELL, t.treeR, ( cx, cz ) => this._growTrees( cx, cz ), ( vx, vz ) => this._placeTrees( vx, vz ) );
		this.under = new Ring( UNDER_CELL, t.underR, ( cx, cz ) => this._growUnder( cx, cz ), ( vx, vz ) => this._placeUnder( vx, vz ) );
	}
	// the texel of the window's maps over a point, or -1 outside them
	_texel( lx, lz ) {
		const d = this.data, i = Math.floor( ( lx - d.origin ) / d.texel ), j = Math.floor( ( lz - d.origin ) / d.texel );
		return i < 2 || j < 2 || i >= d.res - 2 || j >= d.res - 2 ? - 1 : j * d.res + i;
	}
	// The trees of one square of ground. cx, cz: the square's place in the world, in squares.
	_growTrees( cx, cz ) {
		const d = this.data, C = TREE_CELL, ox = cx * C - d.offsetX, oz = cz * C - d.offsetZ;
		if ( this._texel( ox - 4, oz - 4 ) < 0 || this._texel( ox + C + 4, oz + C + 4 ) < 0 ) return null;
		const rand = rng( ( Math.imul( cx, 73856093 ) ^ Math.imul( cz, 19349663 ) ^ 0x1b873593 ) >>> 0 );
		const vx0 = cx * C, vz0 = cz * C, q = 0.6 + 0.4 * this.tier.thick, pitch = 5.2;
		const out = { palmA: [], palmB: [], treefern: [] };
		for ( let gz = 0; gz < C - 1e-6; gz += pitch ) for ( let gx = 0; gx < C - 1e-6; gx += pitch ) {
			// (always drawn, so a square grows the same whatever is refused)
			const rx = Math.min( C, gx + rand() * pitch ), rz = Math.min( C, gz + rand() * pitch ), roll = rand(), ra = rand(), rb = rand(), rc = rand();
			const lx = ox + rx, lz = oz + rz, k = this._texel( lx, lz );
			if ( k < 0 ) continue;
			const h = d.heightAt( lx, lz );
			if ( h < 0.9 || d.rock[ k ] > 0.3 ) continue;
			const gxh = ( d.heightAt( lx + 3, lz ) - d.heightAt( lx - 3, lz ) ) / 6, gzh = ( d.heightAt( lx, lz + 3 ) - d.heightAt( lx, lz - 3 ) ) / 6;
			const grade = Math.hypot( gxh, gzh ), steep = 1 - 1 / Math.hypot( 1, grade );
			if ( steep > 0.34 ) continue;
			const sand = d.sand[ k ] / 255, seaD = d.fSeaDist[ k ], fresh = d.fFresh[ k ], vx = vx0 + rx, vz = vz0 + rz;
			const grove = sstep( 0.36, 0.62, vnoise( vx / 46, vz / 46, 3 ) );
			const jungle = clamp01( sstep( 9, 24, h + ( vnoise( vx / 60, vz / 60, 17 ) - 0.5 ) * 18 ) + sstep( 0.18, 0.36, steep ) );
			// Palms: thick along the back of the beach, in groves on the low ground and round fresh water, a few
			// anywhere there is earth; none out on the wet sand.
			const fringe = sstep( 150, 30, seaD ) * sstep( 0.9, 1.8, h ) * ( 1 - sstep( 7, 13, h ) ) * ( 0.25 + 0.75 * sstep( 0.15, 0.6, sand ) );
			const lakeside = sstep( 0.5, 0.85, fresh ) * ( 1 - sstep( 3, 8, h ) );
			let p = fringe * ( 0.2 + 0.5 * grove ) + ( 1 - sstep( 14, 40, h ) ) * grove * 0.1 + lakeside * ( 0.05 + 0.18 * grove ) + 0.014;
			p *= ( 1 - sstep( 0.2, 0.34, steep ) ) * ( sand > 0.85 && h < 1.5 ? 0.15 : 1 ) * q;
			if ( roll < p ) {
				// leaning out toward the water - down the fall of the ground - the more so the nearer the shore
				const down = grade > 0.02 ? Math.atan2( - gzh, - gxh ) + ( ra - 0.5 ) * 1.4 : ra * TAU;
				const coast = sstep( 140, 20, seaD ), tall = rb < 0.3 + 0.45 * coast;
				( tall ? out.palmA : out.palmB ).push( rx, h - 0.1, rz, 0.72 + rc * 0.55, - down, rb * 7.31 % 1, 0, 0,
					0.9 + ( rc * 5.7 % 1 ) * 0.2, 0.92 + ( ra * 3.3 % 1 ) * 0.16, 0.9 + ( rc * 9.1 % 1 ) * 0.2, 0 );
				continue;
			}
			// tree ferns: in the forest and its gullies
			if ( roll > 1 - jungle * ( 0.03 + 0.1 * sstep( 0.4, 0.66, vnoise( vx / 31, vz / 31, 29 ) ) ) * ( 1 - sand ) * q ) {
				out.treefern.push( rx, h - 0.1, rz, 0.8 + rc * 0.45, ra * TAU, rb, 0, 0, 0.9 + rb * 0.2, 0.92 + ra * 0.16, 0.9 + rc * 0.2, 0 );
			}
		}
		return this._pack( out );
	}
	// The undergrowth of one square of ground.
	_growUnder( cx, cz ) {
		const d = this.data, C = UNDER_CELL, ox = cx * C - d.offsetX, oz = cz * C - d.offsetZ;
		if ( this._texel( ox - 3, oz - 3 ) < 0 || this._texel( ox + C + 3, oz + C + 3 ) < 0 ) return null;
		const rand = rng( ( Math.imul( cx, 73856093 ) ^ Math.imul( cz, 19349663 ) ^ 0x2545f491 ) >>> 0 );
		const vx0 = cx * C, vz0 = cz * C, q = this.tier.thick, pitch = 2;
		const out = { fern: [], shrub: [], herb: [], clump: [] };
		for ( let gz = 0; gz < C - 1e-6; gz += pitch ) for ( let gx = 0; gx < C - 1e-6; gx += pitch ) {
			const rx = Math.min( C, gx + rand() * pitch ), rz = Math.min( C, gz + rand() * pitch ), roll = rand(), ra = rand(), rb = rand();
			const lx = ox + rx, lz = oz + rz, k = this._texel( lx, lz );
			if ( k < 0 ) continue;
			const h = d.heightAt( lx, lz );
			if ( h < 0.3 || d.rock[ k ] > 0.4 ) continue;
			const grade = Math.hypot( d.heightAt( lx + 2, lz ) - d.heightAt( lx - 2, lz ), d.heightAt( lx, lz + 2 ) - d.heightAt( lx, lz - 2 ) ) / 4;
			const steep = 1 - 1 / Math.hypot( 1, grade );
			if ( steep > 0.42 ) continue;
			const sand = d.sand[ k ] / 255, fresh = d.fFresh[ k ], gully = d.gully[ k ] / 255, vx = vx0 + rx, vz = vz0 + rz;
			const stand = vnoise( vx / 9, vz / 9, 5 ), drift = vnoise( vx / 23, vz / 23, 9 );
			const jungle = clamp01( sstep( 9, 24, h + ( vnoise( vx / 60, vz / 60, 17 ) - 0.5 ) * 18 ) + sstep( 0.18, 0.36, steep ) + gully * 0.6 );
			const earth = 1 - sstep( 0.3, 0.6, sand );
			// how wet the ground is: beside fresh water, and down in the gullies
			const moist = Math.max( sstep( 0.45, 0.9, fresh ) * ( 1 - sstep( 2.5, 7, h ) ), gully * 0.6 ) * earth;
			// the back of the beach, where sand gives way to soil
			const dune = sstep( 0.2, 0.5, sand ) * ( 1 - sstep( 0.75, 0.95, sand ) ) * sstep( 1.2, 2.2, h );
			// Broad-leaved herbs crowd the wet margins; ferns keep to the forest and the damp; tall grass stands
			// in clumps across the meadow, thickly beside fresh water, and in a line behind the beach; shrubs are
			// scattered through the meadow and along the forest's edge.
			const pHerb = ( moist * ( 0.16 + 0.4 * sstep( 0.4, 0.7, drift ) ) * ( h < 0.5 ? 0.3 : 1 ) + jungle * 0.03 * earth ) * q;
			const pFern = ( jungle * ( 0.08 + 0.34 * sstep( 0.4, 0.7, stand ) ) + moist * 0.1 ) * earth * q;
			const pClump = ( ( 1 - jungle ) * earth * sstep( 0.5, 0.72, stand ) * 0.22 + moist * 0.3 + dune * 0.25 ) * q;
			const pShrub = ( ( 0.012 + 0.11 * sstep( 0.55, 0.78, drift ) ) * earth + sstep( 0.2, 0.6, jungle ) * 0.05 * earth + dune * 0.06 ) * q;
			const y = h - 0.05, turn = ra * TAU;
			if ( roll < pHerb ) out.herb.push( rx, y, rz, 0.7 + rb * 0.55, turn, rb * 5.3 % 1, 0, 0, 0.92 + ra * 0.16, 0.94 + rb * 0.12, 0.9 + ra * 0.2, 0 );
			else if ( roll < pHerb + pFern ) out.fern.push( rx, y, rz, 0.7 + rb * 0.7, turn, rb * 5.3 % 1, 0, 0, 0.9 + ra * 0.2, 0.94 + rb * 0.12, 0.88 + ra * 0.24, 0 );
			else if ( roll < pHerb + pFern + pClump ) {
				// (dune grass is paler: salt and sun)
				const pale = dune > 0.3 ? 1 : 0;
				out.clump.push( rx, y, rz, 0.55 + rb * 0.6, turn, rb * 5.3 % 1, 0, 0, 0.9 + ra * 0.2 + pale * 0.3, 0.92 + rb * 0.16 + pale * 0.2, 0.9 + ra * 0.2, 0 );
			} else if ( roll < pHerb + pFern + pClump + pShrub ) {
				// (one shrub in eight is a red-leaved one)
				const red = ( rb * 11.3 % 1 ) < 0.125;
				out.shrub.push( rx, y, rz, 0.75 + rb * 0.75, turn, rb * 5.3 % 1, 0, 0, red ? 1.9 : 0.88 + ra * 0.22, red ? 0.5 : 0.92 + rb * 0.16, red ? 0.75 : 0.85 + ra * 0.2, 0 );
			}
		}
		return this._pack( out );
	}
	_pack( out ) {
		const cell = {};
		let any = false;
		for ( const k in out ) {
			cell[ k ] = out[ k ].length ? new Float32Array( out[ k ] ) : null;
			any = any || !! cell[ k ];
		}
		return any ? cell : EMPTY;
	}
	_placeTrees( vx, vz ) {
		const L = this.layers, t = this.tier;
		for ( const k of [ 'palmA', 'palmAFar', 'palmB', 'palmBFar', 'treefern' ] ) L[ k ].n = 0;
		for ( const c of this.trees.near( this.data, vx, vz ) ) {
			// finely made near the eye; if those run out, lightly rather than not at all
			if ( ! ( c.dist < t.nearPalm && put( L.palmA, c.cell.palmA, c.bx, c.bz ) ) ) put( L.palmAFar, c.cell.palmA, c.bx, c.bz );
			if ( ! ( c.dist < t.nearPalm && put( L.palmB, c.cell.palmB, c.bx, c.bz ) ) ) put( L.palmBFar, c.cell.palmB, c.bx, c.bz );
			if ( c.dist < t.treeR * 0.7 + TREE_CELL ) put( L.treefern, c.cell.treefern, c.bx, c.bz );
		}
		this._send( [ 'palmA', 'palmAFar', 'palmB', 'palmBFar', 'treefern' ] );
	}
	_placeUnder( vx, vz ) {
		const L = this.layers, keys = [ 'fern', 'shrub', 'herb', 'clump' ];
		for ( const k of keys ) L[ k ].n = 0;
		for ( const c of this.under.near( this.data, vx, vz ) ) for ( const k of keys ) put( L[ k ], c.cell[ k ], c.bx, c.bz );
		this._send( keys );
	}
	_send( keys ) {
		for ( const k of keys ) {
			const layer = this.layers[ k ];
			layer.geometry.instanceCount = layer.n;
			layer.mesh.visible = layer.n > 0;
			if ( layer.n === 0 ) continue;
			// only what is used is sent
			if ( Array.isArray( layer.buffer.updateRanges ) ) {
				layer.buffer.updateRanges.length = 0;
				layer.buffer.updateRanges.push( { start: 0, count: layer.n * RECORD } );
			}
			layer.buffer.needsUpdate = true;
		}
	}
	// how many plants stand now (not counting the sward)
	get count() {
		let n = 0;
		for ( const k in this.layers ) n += this.layers[ k ].n;
		return n;
	}
	// Every frame. moving: the world's window is being moved under the traveller (its offset has changed but its
	// ground is not yet filled in), so nothing may be grown from it this frame.
	update( dt, camera, moving = false ) {
		// the wind's travel, wrapped where both of the gusts' waves come round together
		const sweep = this.params.fields.sweep;
		sweep.value = ( sweep.value + dt * ( 0.6 + 0.08 * G.windSpeed.value ) ) % ( 20 * Math.PI );
		// the sward's windows: ahead of the eye, each snapped to its own squares
		const d = this.data, p = camera.position;
		camera.getWorldDirection( _dir );
		if ( ! Number.isFinite( _dir.x + _dir.z ) ) _dir.set( 0, 0, - 1 );
		for ( const g of this.grids ) {
			const cx = p.x + _dir.x * g.half * 0.4, cz = p.z + _dir.z * g.half * 0.4;
			const bx = Math.floor( ( cx + d.offsetX ) / g.pitch - g.side / 2 ), bz = Math.floor( ( cz + d.offsetZ ) / g.pitch - g.side / 2 );
			const U = g.params.fields;
			U.base.value.set( wrap( bx, g.side ), wrap( bz, g.side ), wrap( bx, 4096 ), wrap( bz, 4096 ) );
			U.corner.value.set( bx * g.pitch - d.offsetX, bz * g.pitch - d.offsetZ );
			U.center.value.set( cx, cz );
		}
		if ( moving ) return;
		this.trees.update( d, camera, 1.5 );
		this.under.update( d, camera, 1.5 );
	}
}
