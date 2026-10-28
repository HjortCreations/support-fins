import { partTriangles } from './print-space.js';
import { drawnWall } from './draw.js';
import { applyTunables } from './fins.js';
/** One cached geometry worker; no adaptive pool and no main-thread geometry fallback. */
import { buildFins } from "./fins.js";
import { buildDrawn } from "./draw-build.js";
let topology, poseKey, partTris, autoBuild;
self.onmessage = ({ data }) => {
  const { id, model, job } = data;
  if (Object.hasOwn(data, 'autoBuild')) autoBuild = data.autoBuild;
  try {
    if (model) {
      topology = model;
      poseKey = null;
      partTris = null;
    }
    if (!topology) throw Error("No model supplied to background geometry");
    if (job.kind === "auto") {
      self.postMessage({
        id,
        built: buildFins(topology, job.result, job.rot, job.opts),
      });
      return;
    }
    const key = JSON.stringify([job.rot, job.result.offset]);
    if (key !== poseKey) {
      partTris = partTriangles(topology, job.rot, job.result.offset);
      poseKey = key;
    }
    if (job.kind === 'ghost' || job.kind === 'validate') {
      applyTunables(job.options.tunables);
      const opts = job.kind === 'ghost' ? { braceTall: job.options.braceTall } :
        { topo: topology, rot: job.rot, offset: job.result.offset };
      self.postMessage({ id, built: drawnWall(job.a, job.b, partTris, 0, { ...opts, through: job.through }) });
      return;
    }
    const options = { ...job.options, auto: job.options?.useAuto ? autoBuild : null };
    const run = (requests) =>
      buildDrawn(
        topology,
        job.result,
        job.rot,
        requests,
        options,
        job.avoid,
        partTris,
        null,
        job.external ?? [],
      );
    if (job.kind === "brace") {
      const request = {
        kind: "sway",
        face: job.face,
        a: job.point,
        fitFeature: !!job.options.sway?.fitFeature,
      };
      let built = run([request]),
        r = { ...built.items[0].info, tris: built.triangles },
        full = true,
        point = job.point;
      if (r.ok && job.point[2] < 0.75 * r.height) {
        point = [...job.point];
        point[2] = Math.max(1, Math.round(point[2]));
        built = run([{ ...request, a: point, capped: true }]);
        r = { ...built.items[0].info, tris: built.triangles };
        full = false;
      }
      self.postMessage({ id, built: { r, full, point } });
      return;
    }
    self.postMessage({ id, built: run(job.requests) });
  } catch (e) {
    self.postMessage({ id, error: String(e?.stack ?? e) });
  }
};
