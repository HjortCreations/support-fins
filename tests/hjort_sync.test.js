import { LatestWorker } from '../web/worker-queue.js';
import { partTriangles } from '../web/print-space.js';
import { buildDrawn } from '../web/draw-build.js';
import { drawnWall } from '../web/draw.js';
import { blockTopo, analyze, assert, fins, isClosed } from './_util.js';
const ID = [1, 0, 0, 0, 1, 0, 0, 0, 1];

Deno.test('sync: posed triangles are shared until the model or pose changes', () => {
  const topo = blockTopo(-1, 1, -1, 1, 0, 10), offset = { x: 0, y: 0, z: 0 };
  const a = partTriangles(topo, ID, offset);
  assert(a === partTriangles(topo, [...ID], { ...offset }));
  const moved = partTriangles(topo, ID, { ...offset, z: 1 });
  assert(a !== moved && moved[2] === a[2] + 1);
  assert(moved !== partTriangles(blockTopo(-1, 1, -1, 1, 0, 10), ID, offset));
});

Deno.test('sync: repeated hover jobs copy Auto only after a changed build or worker restart', async () => {
  const messages = [], workers = [];
  const q = new LatestWorker('', () => {
    const w = { postMessage(m) { messages.push(m); }, terminate() {} };
    workers.push(w); return w;
  }), model = { pos: [] }, auto = { triangles: [[1, 2, 3]], fins: [] };
  const run = async (value) => {
    const promise = q.run('preview', model, { options: { auto: value, gone: [2] } });
    const m = messages.at(-1);
    assert(!Object.hasOwn(m.job.options, 'auto') && m.job.options.gone[0] === 2);
    workers.at(-1).onmessage({ data: { id: m.id, built: {} } });
    await promise; return m;
  };
  assert((await run(auto)).autoBuild === auto);
  assert(!Object.hasOwn(await run(auto), 'autoBuild'));
  assert(Object.hasOwn(await run(null), 'autoBuild'));
  assert((await run(auto)).autoBuild === auto);
  q.dispose(); assert((await run(auto)).autoBuild === auto); q.dispose();
});

Deno.test('sync: curved hand placements survive real worker rebuilds with the upstream geometry', async () => {
  const topo = blockTopo(-40, 40, -40, 40, 25, 30), result = analyze(topo, 45, ID);
  result.offset = { x: 0, y: 0, z: 0 };
  const req = { a: [-12, 0, 25], b: [12, 0, 25], through: [0, 12, 25] };
  const options = { draw: { tines: true, layerHeight: .2 }, tunables: { nozzle: .4, wallLines: 2 } };
  const q = new LatestWorker(new URL('../web/geometryworker.js', import.meta.url));
  try {
    fins.applyTunables(options.tunables);
    const direct = drawnWall(req.a, req.b, topo.pos, 0, { ...options.draw,
      topo, rot: ID, offset: result.offset, through: req.through });
    const reply = (await q.run('build', topo, { kind: 'build', rot: ID, result,
      requests: [req], options: { ...options, auto: null } })).built;
    assert(direct.ok && reply.items[0].ok && isClosed(reply.triangles));
    assert(JSON.stringify(reply.triangles) === JSON.stringify(direct.tris));
    assert(reply.items[0].triEnd * 3 === reply.triangles.length);
    const ghost = (await q.run('preview', topo, { kind: 'ghost', rot: ID, result,
      a: req.a, b: req.b, through: req.through, options: { tunables: options.tunables, braceTall: true } })).built;
    const bare = drawnWall(req.a, req.b, topo.pos, 0, { braceTall: true, through: req.through });
    assert(ghost.ok && JSON.stringify(ghost.tris) === JSON.stringify(bare.tris));
    const straight = buildDrawn(topo, result, ID, [{ a: req.a, b: req.b }], options);
    assert(JSON.stringify(straight.triangles) !== JSON.stringify(reply.triangles));
  } finally { q.dispose(); fins.applyTunables({ nozzle: .4, wallLines: 2 }); }
});
