export function autoRig(width, height, opaque, preset = 'body') {
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!opaque(x, y)) continue;
    left = Math.min(left, x); right = Math.max(right, x + 1);
    top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
  }
  if (left >= right || top >= bottom) {
    left = 0; top = 0; right = width; bottom = height;
  }
  const point = (x, y) => [left + x * (right - left), top + y * (bottom - top)];
  const bone = (id, name, parent, start, end) => ({ id, name, parent, start: point(...start), end: point(...end) });
  const root = bone('root', 'Body', null, [0.5, 0.84], [0.5,0.42]);
  if (preset === 'body') return [
    root, bone('head', 'Head', 'root', [0.5,0.42],[0.5,0.1]),
    bone('left', 'Left side', 'root', [0.5,0.54],[0.13,0.65]),
    bone('right', 'Right side', 'root', [0.5,0.54],[0.87,0.65]),
  ];
  return [
    root, bone('head', 'Head', 'root', [0.5,0.42],[0.5,0.08]),
    bone('arm-l', 'Left upper arm', 'root', [0.43,0.44],[0.23,0.56]),
    bone('arm-r', 'Right upper arm', 'root', [0.57,0.44],[0.77,0.56]),
    bone('forearm-l', 'Left forearm', 'arm-l', [0.23,0.56],[0.12,0.71]),
    bone('forearm-r', 'Right forearm', 'arm-r', [0.77,0.56],[0.88,0.71]),
    bone('leg-l', 'Left thigh', 'root', [0.45,0.69],[0.34,0.83]),
    bone('leg-r', 'Right thigh', 'root', [0.55,0.69],[0.66,0.83]),
    bone('shin-l', 'Left shin', 'leg-l', [0.34,0.83],[0.29,0.98]),
    bone('shin-r', 'Right shin', 'leg-r', [0.66,0.83],[0.71,0.98]),
  ];
}

function rotate(x, y, angle) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return [x * cos - y * sin, x * sin + y * cos];
}
export function posedBones(bones, angles, translations = {}) {
  const mapped = new Map();
  function pose(bone) {
    if (mapped.has(bone.id)) return mapped.get(bone.id);
    const parent = bones.find(item => item.id === bone.parent);
    const base = parent ? pose(parent) : null;
    const rotation = (base?.rotation ?? 0) + (angles[bone.id] ?? 0) * Math.PI / 180;
    const offset = parent ? rotate(bone.start[0] - parent.start[0], bone.start[1] - parent.start[1], base.rotation) : [0,0];
    const origin = parent ? [base.start[0] + offset[0], base.start[1] + offset[1]] : bone.start;
    const delta = rotate(...(translations[bone.id] || [0,0]),base?.rotation ?? 0);
    const start = [origin[0] + delta[0],origin[1] + delta[1]];
    const vector = rotate(bone.end[0] - bone.start[0], bone.end[1] - bone.start[1], rotation);
    const result = { ...bone, rotation, start, end: [start[0] + vector[0], start[1] + vector[1]] };
    mapped.set(bone.id, result);
    return result;
  }
  return bones.map(pose);
}

export function segmentDistance(x, y, bone) {
  const dx = bone.end[0] - bone.start[0], dy = bone.end[1] - bone.start[1];
  const ux = x - bone.start[0], uy = y - bone.start[1];
  const t = Math.max(0, Math.min(1, (dx * ux + dy * uy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(ux - t * dx, uy - t * dy);
}

export function skinPoint(x, y, rest, posed) {
  const closest = rest.map((bone, i) => ({ i, distance: segmentDistance(x,y,bone) }))
    .sort((a,b) => a.distance - b.distance).slice(0,3);
  let px = 0, py = 0, total = 0;
  for (const { i, distance } of closest) {
    const weight = 1 / Math.pow(distance + 0.5, 3);
    const [dx, dy] = rotate(x - rest[i].start[0], y - rest[i].start[1], posed[i].rotation);
    px += (posed[i].start[0] + dx) * weight;
    py += (posed[i].start[1] + dy) * weight;
    total += weight;
  }
  return total ? [px / total, py / total] : [x,y];
}
