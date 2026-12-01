export function hash(...values) {
  let h = 0x811c9dc5;
  for (const value of values) {
    if (typeof value === 'number') {
      const n = Number.isFinite(value) ? Math.floor(value * 65536) : 0;
      h = Math.imul(h ^ n, 0x01000193);
    } else {
      const text = String(value);
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    }
    h = Math.imul(h ^ (h >>> 13), 0x85ebca6b);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

export function mulberry32(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const hash2 = (x, y, seed = 0) => hash(seed, x, y);
export const hash3 = (x, y, z, seed = 0) => hash(seed, x, y, z);

const fade = t => t * t * (3 - 2 * t);
const mix = (a, b, t) => a + (b - a) * t;
const signed = value => value / 2147483647.5 - 1;

export function valueNoise2(x, y, seed = 0) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = fade(x - ix), fy = fade(y - iy);
  const a = signed(hash2(ix, iy, seed)), b = signed(hash2(ix + 1, iy, seed));
  const c = signed(hash2(ix, iy + 1, seed)), d = signed(hash2(ix + 1, iy + 1, seed));
  return mix(mix(a, b, fx), mix(c, d, fx), fy);
}

export function valueNoise3(x, y, z, seed = 0) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = fade(x - ix), fy = fade(y - iy), fz = fade(z - iz);
  const plane = dz => {
    const a = signed(hash3(ix, iy, iz + dz, seed)), b = signed(hash3(ix + 1, iy, iz + dz, seed));
    const c = signed(hash3(ix, iy + 1, iz + dz, seed)), d = signed(hash3(ix + 1, iy + 1, iz + dz, seed));
    return mix(mix(a, b, fx), mix(c, d, fx), fy);
  };
  return mix(plane(0), plane(1), fz);
}

export function fbm2(x, y, seed = 0, octaves = 4) {
  let total = 0, amplitude = 0.5, norm = 0, frequency = 1;
  for (let i = 0; i < octaves; i++) {
    total += valueNoise2(x * frequency, y * frequency, hash(seed, i)) * amplitude;
    norm += amplitude;
    frequency *= 2.03;
    amplitude *= 0.5;
  }
  return total / norm;
}

export function fbm3(x, y, z, seed = 0, octaves = 4) {
  let total = 0, amplitude = 0.5, norm = 0, frequency = 1;
  for (let i = 0; i < octaves; i++) {
    total += valueNoise3(x * frequency, y * frequency, z * frequency, hash(seed, i)) * amplitude;
    norm += amplitude;
    frequency *= 2.03;
    amplitude *= 0.5;
  }
  return total / norm;
}

export function curlNoise(x, y, seed = 0, scale = 1) {
  const epsilon = 0.025;
  const dx = (fbm2(x, y + epsilon, seed) - fbm2(x, y - epsilon, seed)) / (2 * epsilon);
  const dy = (fbm2(x + epsilon, y, seed) - fbm2(x - epsilon, y, seed)) / (2 * epsilon);
  const magnitude = Math.hypot(dx, dy) || 1;
  return { x:dy / magnitude * scale, y:-dx / magnitude * scale };
}
