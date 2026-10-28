/** One posed triangle array per topology and pose, shared by Draw and Sway. */
const posed = new WeakMap();
export function printTriangles(topo, rot, offset) {
  const p = topo.pos, out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    out[i] = rot[0] * x + rot[3] * y + rot[6] * z + offset.x;
    out[i + 1] = rot[1] * x + rot[4] * y + rot[7] * z + offset.y;
    out[i + 2] = rot[2] * x + rot[5] * y + rot[8] * z + offset.z;
  }
  return out;
}
export function partTriangles(topo, rot, offset) {
  const key = [...rot, offset.x, offset.y, offset.z].join();
  let entry = posed.get(topo);
  if (!entry || entry.key !== key || entry.pos !== topo.pos) {
    entry = { key, pos: topo.pos, triangles: printTriangles(topo, rot, offset) };
    posed.set(topo, entry);
  }
  return entry.triangles;
}
