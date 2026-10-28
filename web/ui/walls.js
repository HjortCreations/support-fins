import { t } from './i18n.js';
/**
 * Hand-placed supports: the breakaway walls drawn in Draw mode (or the Suggest
 * "+ Add" augment) and sway braces stood with one click, their preview markers,
 * selecting one to remove it, and the Draw Clear button. app.js's pointer
 * dispatch calls drawHover / drawClick while drawActive().
 */
import * as THREE from 'three';
import { geometryQueue, reportTask } from './background.js';
import { arcThrough, arcStations } from '../drawarc.js';
import { faceIsUpright } from '../sway.js';
import { initBraceGhost, showBrace, moveTip, hideBrace, dropBrace, braceGrace } from './braceghost.js';
import { el } from './dom.js';
import { onRest } from './rest.js';
import { viewport, renderer, scene, camera, meshFrom, ifaceMaterial, raycaster, pointer, clip, MODEL } from './scene.js';
import { keptHit } from './section.js';
import { removedIds } from './remove.js';
import { histPush, settingsKey } from './history.js';
import { updateReadout } from './readout.js';
import { pickFace } from './pose.js';
import { part, topology, rotM3, lastResult, updateFit } from './part.js';
import { finsVisible, finMode, autoLike, drawAugment } from './settings.js';
import { lastBuilt, swayOpts, finOpts } from './finbuild.js';

// ---- draw mode: the user places breakaway walls by hand --------------------
// A drawn wall IS the same kind of support the auto-placer emits, so it shares
// the fin material and the green legend swatch. What is different is who chose
// the line: a person, not a PCA fit -- which is the whole reason it comes out
// straight. Endpoints are stored in the part's LOCAL frame so a wall tracks the
// part through later rotations, the same way the auto fins are rebuilt each time
// the orientation changes.
export let drawnWalls = [];        // committed walls: { a, b, m?: Vector3(local), ok, info } -- m: a curve's third click
export function setDrawnWalls(w) { drawnWalls = w; }
export let drawnMesh = null;
export let drawnTris = [];
export let drawStart = null;       // Vector3 (local) -- first click of a wall in progress
let drawEnd = null;                // Vector3 (local) -- a curve's second click (its other end)
// Line or Curve (local issue 063): a curve is three clicks -- its ends, then a point it
// runs through -- built round the circular arc through all three (drawarc.js).
// Remembered per browser (optional).
const SHAPE_KEY = 'support_fins_draw_shape';
let drawShape = 'line';
export const drawShapeNow = () => drawShape;
try { if (localStorage.getItem(SHAPE_KEY) === 'curve') drawShape = 'curve'; } catch { /* storage off */ }
export let drawMsg = '';           // last placement result, for the readout
export const drawMaterial = new THREE.MeshStandardMaterial({
  color: 0x59d98e, roughness: 0.7, metalness: 0.0, side: THREE.DoubleSide,
  clippingPlanes: clip,
});
// A live, translucent preview of the wall the current drag would make.
const ghostMaterial = new THREE.MeshStandardMaterial({
  color: 0x8ff0bd, roughness: 0.7, transparent: true, opacity: 0.45,
  side: THREE.DoubleSide, clippingPlanes: clip,
});
let ghostMesh = null;
let ghostQueued = null;   // the wall in progress's ghost, built at most once a frame (updatePreview)

// endpoint dot, cursor dot, and the rubber-band line between them. Unit radius;
// sizeMarkers() rescales them every frame to a fixed size ON SCREEN. They used to
// be sized to the part in world mm, which meant zooming in blew the cursor up
// until it hid the very edge you were trying to aim at.
//
// These are a UI overlay, so they draw with depthTest OFF and a high renderOrder:
// the line and dots sit ON the part surface, and an opaque part face (or a fin)
// rendered over them would otherwise win the depth test and hide the guide --
// which is exactly why the band read as "not rendering" on a face seen head-on.
// depthTest off makes them a HUD that is always visible regardless of what's in
// front. transparent:true is set so the renderOrder is honoured in the draw sort.
const guideMat = (color) => new THREE.MeshBasicMaterial(
  { color, depthTest: false, transparent: true });
const drawDot = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), guideMat(0x59d98e));
// The cursor is see-through so the surface under it stays readable; the OS
// crosshair is the precise aim point, this dot just shows the surface hit.
const CURSOR_OK = 0xcffbe4;   // braceghost.js eases it to amber on a refused brace spot
const drawCursor = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14),
  new THREE.MeshBasicMaterial({ color: CURSOR_OK, depthTest: false, transparent: true, opacity: 0.6 }));
const drawDot2 = new THREE.Mesh(drawDot.geometry, drawDot.material);   // a curve's other end
// The band is a straight line, or a curve's arc: a fixed buffer, drawn to its length.
const BAND_MAX = 129;
const bandGeom = new THREE.BufferGeometry();
bandGeom.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(BAND_MAX * 3), 3));
const BAND_OK = 0x6dffab, BAND_BAD = 0xff6b6b;   // red: the wall in progress can't build (too tight)
const drawBand = new THREE.Line(bandGeom,
  new THREE.LineBasicMaterial({ color: BAND_OK, depthTest: false, transparent: true }));
drawBand.frustumCulled = false;   // its endpoints move every frame; stale bounds would cull it
initBraceGhost(drawCursor.material);
for (const o of [drawDot, drawDot2, drawCursor, drawBand]) {
  o.visible = false;
  o.renderOrder = 11;             // above the hoverFace (renderOrder 1) and the part
  scene.add(o);
}

// Pointer is in wall-placement mode (draw mode, or Suggest with the add toggle on).
// Gates the draw interaction, the gizmo, and face-lay.
export const drawActive = () => finsVisible && (finMode === 'draw' || drawAugment);
// Auto / Full with Sway braces on: the pointer stands braces on upright sides
// (hover previews, a click stands one) without "+ Add walls by hand". Every other
// click still just orbits -- the ghost shows before the click, and Ctrl-Z takes
// a brace back, so a stray click is never a silent change.
export const braceActive = () => finsVisible && autoLike() && !drawAugment && el('sway').checked;
// Hand-drawn walls contribute to the display and the export. In Draw mode that's
// always; in Suggest it's whenever the user has drawn any (they persist after the
// add toggle is switched off, so you can orbit and export without losing them).
export const drawShown = () =>
  finsVisible && (finMode === 'draw' || (autoLike() && (drawAugment || drawnWalls.length > 0)));

// Marker radii in CSS pixels, whatever the zoom.
const DOT_PX = 5, CURSOR_PX = 4;
/** Scale the draw markers so they keep a fixed on-screen size at any zoom. */
export function sizeMarkers() {
  // World mm per CSS pixel at a point's depth, for the perspective camera.
  const mmPerPx = (p) => 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)
    * camera.position.distanceTo(p) / Math.max(1, viewport.clientHeight);
  if (drawDot.visible) drawDot.scale.setScalar(DOT_PX * mmPerPx(drawDot.position));
  if (drawDot2.visible) drawDot2.scale.setScalar(DOT_PX * mmPerPx(drawDot2.position));
  if (drawCursor.visible) drawCursor.scale.setScalar(CURSOR_PX * mmPerPx(drawCursor.position));
}

/** Drop any wall-in-progress and hide every transient draw visual. */
export function clearPreview() {
  cancelManualPreview();
  drawStart = drawEnd = null;
  ghostQueued = null;   // a frame already queued would rebuild the dropped wall's ghost
  drawDot.visible = drawDot2.visible = drawCursor.visible = drawBand.visible = false;
  dropGhost();
  showGhostMsg('');
  syncBack();
}

/** Backspace: take back the last point of the wall in progress (a curve's end, or
 *  its start -- which drops the wall). True when there was one. */
export function undoDrawPoint() {
  cancelManualPreview();
  if (!drawStart) return false;
  if (drawEnd) {
    drawEnd = null;
    ghostQueued = null;   // nor a queued curve ghost bring its message back
    drawDot2.visible = false;
    showGhostMsg('');
    if (ghostMesh) { scene.remove(ghostMesh); ghostMesh.geometry.dispose(); ghostMesh = null; }
    part.updateMatrixWorld();
    if (drawCursor.visible) updatePreview(drawCursor.position);
    else drawBand.visible = false;
    syncBack();
  } else {
    clearPreview();
  }
  updateReadout(lastBuilt);
  return true;
}

/** The band's points: the straight line, or a curve's arc ending at the cursor. */
function setBand(pts) {
  const pos = bandGeom.attributes.position, n = Math.min(pts.length, BAND_MAX);
  for (let i = 0; i < n; i++) pos.setXYZ(i, pts[i].x, pts[i].y, pts[i].z);
  pos.needsUpdate = true;
  bandGeom.setDrawRange(0, n);
}

/** World points round the arc a -> b through m (a straight line when in line). */
function arcPoints(a, b, m) {
  const c = arcThrough([a.x, a.y], [b.x, b.y], [m.x, m.y]);
  if (!c) return [a, b];
  const step = Math.max(0.25, Math.abs(c.sweep) * c.r / (BAND_MAX - 1));
  return arcStations([a.x, a.y, a.z], [b.x, b.y, b.z], [m.x, m.y, m.z], step, 3)
    .slice(0, BAND_MAX).map((p) => new THREE.Vector3(p[0], p[1], p[2]));
}

// A curve the ghost can't build says why in the readout, as soon as it can't
// (a placed wall's refusal already does): changed only when the reason does.
let ghostMsg = '';
function showGhostMsg(msg) {
  drawBand.material.color.setHex(msg ? BAND_BAD : BAND_OK);
  if (msg === ghostMsg) return;
  ghostMsg = msg;
  drawMsg = msg ? t('can’t place this curve: {reason}', { reason: t(msg) }) : '';
  updateReadout(lastBuilt);
}

// Ends snap to another drawn wall's end within this many CSS pixels, so curves chain
// into a ring (two arcs; one closed loop could not be pulled off the part).
const SNAP_PX = 10;
/** A copy of `p` (world), or the drawn wall end it is within SNAP_PX of on screen. Curves
 *  only: a straight wall lands where it is clicked, as it always has. */
function snapEnd(p) {
  if (drawShape !== 'curve') return p.clone();
  const tol = SNAP_PX * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)
    * camera.position.distanceTo(p) / Math.max(1, viewport.clientHeight);
  let best = null, bd = tol;
  const q = new THREE.Vector3();
  for (const w of drawnWalls) {
    if (w.kind === 'sway') continue;
    for (const end of [w.a, w.b]) {
      part.localToWorld(q.copy(end));
      const d = q.distanceTo(p);
      if (d < bd) { bd = d; best = q.clone(); }
    }
  }
  return best ?? p.clone();   // a copy: callers turn it into the part's frame in place
}

function dropGhost() {
  if (ghostMesh) { scene.remove(ghostMesh); ghostMesh.geometry.dispose(); ghostMesh = null; }
  braceShown = null;
  dropBrace();
}

/** Rebuild the committed drawn walls for the current orientation. */
let drawGeneration = 0, drawBusy = false, placing = false, previewGeneration = 0;
export const manualPending = () => drawBusy || placing;
export function manualOptions() {
  return {
    sway: swayOpts(),
    tunables: finOpts().tunables,
    draw: {
      tines: el('tines').checked,
      tineDensity: el('tine-density').valueAsNumber / 100,
      layerHeight: el('layer-height').valueAsNumber,
      plateOnly: el('plate-only').checked,
      braceTall: el('tall-ribs').checked,
    },
  };
}
export function requestsFor(walls, toWorld) {
  const a = new THREE.Vector3(), b = new THREE.Vector3(), m = new THREE.Vector3();
  return walls.map((w) => {
    toWorld(w.a, a);
    if (w.b) toWorld(w.b, b);
    if (w.m) toWorld(w.m, m);
    return {
      kind: w.kind,
      face: w.face,
      capped: w.capped,
      fitFeature: w.fitFeature === true,
      a: a.toArray(),
      b: w.b ? b.toArray() : undefined,
      through: w.m ? m.toArray() : undefined,
    };
  });
}
export function applyDrawItems(walls, items) {
  walls.forEach((w, i) => {
    const item = items[i];
    if (item) {
      Object.assign(w, {
        ok: item.ok,
        info: item.info,
        triStart: item.triStart,
        triEnd: item.triEnd,
      });
    }
  });
}
export async function sweepDrawn({ topology: topo, res, rot, walls, toWorld, auto: built, gone }) {
  const options = manualOptions();
  options.auto = built;
  options.gone = [...(gone ?? [])];
  const reply = await geometryQueue.run('build', topo, {
    kind: 'build',
    rot: [...rot],
    result: res,
    requests: requestsFor(walls, toWorld),
    options,
  });
  return reply?.built ?? null;
}
export async function rebuildDrawn() {
  const generation = ++drawGeneration, model = topology, mesh = part, records = drawnWalls;
  geometryQueue.cancel('place');
  cancelManualPreview();
  if (drawnMesh) {
    scene.remove(drawnMesh);
    drawnMesh.geometry.dispose();
    drawnMesh = null;
  }
  drawnTris = [];
  drawBusy = false;
  reportTask('build', false);
  braceMemo.stamp = null;
  if (braceShown) dropGhost();
  if (!drawShown() || !topology || !lastResult || !drawnWalls.length) {
    geometryQueue.cancel('build');
    syncSelection();
    return;
  }
  part.updateMatrixWorld();
  drawBusy = true;
  reportTask('build', true);
  let failure = null;
  try {
    const built = await sweepDrawn({
      topology,
      res: lastResult,
      rot: rotM3.elements,
      walls: records,
      toWorld: (v, out) => mesh.localToWorld(out.copy(v)),
      auto: finsVisible && autoLike() ? lastBuilt : null,
      gone: removedIds,
    });
    if (
      generation !== drawGeneration || topology !== model || part !== mesh || drawnWalls !== records
    ) return;
    if (!built) return;
    applyDrawItems(records, built.items);
    drawnTris = built.triangles;
    drawMaterial.transparent = false;
    drawMaterial.opacity = 1;
    drawnMesh = meshFrom(drawnTris, drawMaterial, ifaceMaterial);
    reportTask('build', false);
    syncSelection();
    updateReadout(lastBuilt);
    updateFit();
  } catch (error) {
    if (generation !== drawGeneration) return;
    console.error('Background manual support build failed', error);
    failure = error;
    reportTask('build', false, error);
    for (const w of records) {
      w.ok = false;
      w.info = { reason: 'background support calculation failed — retry' };
    }
    syncSelection();
    updateReadout(lastBuilt);
  } finally {
    if (generation === drawGeneration) {
      drawBusy = false;
      reportTask('build', false, failure);
    }
  }
}

// ---- selecting a hand-placed support, to remove it -------------------------
// A click on a drawn wall or sway brace selects it (drawn in amber); Delete /
// Backspace or the "Remove selected" button takes it out, and Undo brings it back.
// Held as the wall OBJECT, not an index, so an undo/clear that replaces the list
// simply drops a selection that no longer exists.
export let selectedWall = null;
let selMesh = null;
const selMaterial = new THREE.MeshStandardMaterial({
  color: 0xffb347, roughness: 0.6, metalness: 0.0, side: THREE.DoubleSide,
  polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  clippingPlanes: clip,
});

/** Re-draw the highlight for the current selection, or clear a stale one. */
function syncSelection() {
  if (selMesh) { scene.remove(selMesh); selMesh.geometry.dispose(); selMesh = null; }
  if (selectedWall && (!drawShown() || !drawnWalls.includes(selectedWall) || !selectedWall.ok)) {
    selectedWall = null;
  }
  if (selectedWall) {
    selMesh = meshFrom(drawnTris.slice(selectedWall.triStart * 3, selectedWall.triEnd * 3), selMaterial);
    selMesh?.layers.disable(MODEL);   // an overlay: the section's glass draws the wall once
  }
  el('draw-remove').hidden = !selectedWall;
}

/** The hand-placed support under the pointer, if it is nearer than the part. */
function pickSupport(ev) {
  if (!drawnMesh) return null;
  const r = renderer.domElement.getBoundingClientRect();
  pointer.set(((ev.clientX - r.left) / r.width) * 2 - 1,
              -((ev.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = keptHit(raycaster.intersectObject(drawnMesh, false));
  if (!hit || hit.faceIndex == null) return null;
  const onPart = part ? keptHit(raycaster.intersectObject(part, false)) : null;
  if (onPart && onPart.distance < hit.distance) return null;   // the part is in front
  return drawnWalls.find((w) => w.ok && hit.faceIndex >= w.triStart && hit.faceIndex < w.triEnd) ?? null;
}

/** One readout line naming what is selected and how to remove it. */
export function selectedNote() {
  const i = selectedWall.info ?? {};
  const what = selectedWall.kind === 'sway'
    ? t('sway brace {mm}mm tall', { mm: Math.round(i.height ?? 0) })
    : t('wall {mm}mm long', { mm: Math.round(i.length ?? 0) });
  const tines = i.tines ? `, ${t('{n} tines', { n: i.tines })}` : '';
  return t('selected: {what}{tines}. Press Delete or Remove selected to take it out (Esc to keep it)', { what, tines });
}

export function selectWall(w) {
  selectedWall = selectedWall === w ? null : w;   // a second click deselects
  drawMsg = '';
  syncSelection();
  updateReadout(lastBuilt);
}

export function removeSelected() {
  if (!selectedWall) return;
  histPush();
  drawnWalls = drawnWalls.filter((w) => w !== selectedWall);
  selectedWall = null;
  drawMsg = '';
  rebuildDrawn();
  syncDrawControls();   // the last one gone in Auto hides Clear again
  updateReadout(lastBuilt);
  updateFit();
}

/** Show the endpoint / cursor / band, and a live ghost of the wall in progress. A
 *  curve with both ends down bends through the cursor: its third click. */
function updatePreview(hitPoint) {
  previewGeneration++;
  // a wall end snaps onto another wall's end; a curve's third click goes where it's put
  const p = drawEnd ? hitPoint : snapEnd(hitPoint);
  drawCursor.position.copy(p);
  drawCursor.visible = true;
  if (!drawStart) { drawBand.visible = false; return; }
  part.updateMatrixWorld();
  const aWorld = part.localToWorld(drawStart.clone());
  const bWorld = drawEnd ? part.localToWorld(drawEnd.clone()) : null;
  drawDot.position.copy(aWorld);
  drawDot.visible = true;
  if (bWorld) { drawDot2.position.copy(bWorld); drawDot2.visible = true; }
  setBand(bWorld ? arcPoints(aWorld, bWorld, p) : [aWorld, p]);
  drawBand.visible = true;

  // Build the ghost wall at most once per frame: one wall over the whole part is
  // a few ms, fine occasionally but not at raw pointer-move rates.
  const already = !!ghostQueued;
  ghostQueued = bWorld ? [aWorld, bWorld, p.clone()] : [aWorld, p.clone()];
  if (already) return;
  requestAnimationFrame(async () => {
    const q = ghostQueued;
    ghostQueued = null;
    if (!q || !drawStart || !drawActive()) return;
    if (ghostMesh) { scene.remove(ghostMesh); ghostMesh.geometry.dispose(); ghostMesh = null; }
    const revision = previewGeneration, model = topology, start = drawStart, end = drawEnd;
    try {
      const reply = await geometryQueue.run('preview', model, { kind: 'ghost', rot: [...rotM3.elements],
        result: lastResult, a: q[0].toArray(), b: q[1].toArray(), through: q[2]?.toArray(),
        options: { tunables: finOpts().tunables, braceTall: el('tall-ribs').checked } });
      if (!reply || revision !== previewGeneration || model !== topology || start !== drawStart || end !== drawEnd) return;
      const r = reply.built;
      if (r.ok) { ghostMesh = meshFrom(r.tris, ghostMaterial); ghostMesh?.layers.disable(MODEL); }
      showGhostMsg(q[2] && !r.ok && /too tight/.test(r.reason) ? r.reason : '');
    } catch (error) { console.warn('Support preview unavailable', error); }
  });
}

/** Commit the wall from `drawStart` to `bWorld` (through `mWorld` for a curve), if it can build. */
async function placeWall(bWorld, mWorld = null) {
  if (placing || !drawStart) return;
  const start = drawStart, end = drawEnd, model = topology, mesh = part, analysis = lastResult,
        pose = rotM3.elements.join(), stamp = settingsKey(), records = drawnWalls;
  mesh.updateMatrixWorld();
  const a = mesh.localToWorld(start.clone()).toArray(), b = bWorld.clone(), m = mWorld?.clone();
  const current = () => topology === model && part === mesh && lastResult === analysis &&
    drawnWalls === records && drawStart === start && drawEnd === end &&
    rotM3.elements.join() === pose && settingsKey() === stamp;
  placing = true; reportTask('place', true); let failure = null;
  try {
    const reply = await geometryQueue.run('place', model, { kind: 'validate', rot: [...rotM3.elements],
      result: analysis, a, b: b.toArray(), through: m?.toArray(), options: { tunables: finOpts().tunables } });
    if (!reply || !current()) return;
    const r = reply.built;
    if (!r.ok) {
      if (m && /too tight/.test(r.reason)) { showGhostMsg(r.reason); return; }
      clearPreview(); drawMsg = t('couldn’t place that wall: {reason}', { reason: t(r.reason) });
      updateReadout(lastBuilt); return;
    }
    histPush(); drawnWalls.push({ a: start.clone(), b: mesh.worldToLocal(b),
      ...(m ? { m: mesh.worldToLocal(m) } : {}) });
    clearPreview(); rebuildDrawn(); updateReadout(lastBuilt); updateFit();
  } catch (error) { if (current()) { failure = error; console.error(error); } }
  finally { placing = false; reportTask('place', false, failure); }
}

// ---- sway brace preview: hover an upright side to see what a click stands ----
// The ghost IS the brace the click builds (both go through braceAt). Its top follows
// the cursor; in the top quarter of what a brace could reach there it snaps to the
// whole face, the height a brace always had before the clicked-height cap. A spot
// that can't take one turns the cursor amber and says why, before any click.
// braceghost.js fades and eases what this shows, so moving about doesn't flash.
const SNAP_TOP = 0.75;
const STEP_Z = 1;   // capped tops in 1 mm steps, so a creeping cursor reuses its ghost
const MEMO_MAX = 200;
let braceMemo = { stamp: null, map: new Map() };
let braceShown = null;   // the braceAt key the ghost and tip show now

/**
 * The brace a click at print-space point `p` on face `faceIndex` stands, as
 * { r: swayAtFace's result, full, point, key }: `point` is the spot it stands at
 * (x, y to the mm, a capped top to STEP_Z), which placeSway stores. Memoised until
 * the pose, the settings or the supports it stands clear of change.
 */
async function braceAt(faceIndex, p, channel = 'preview') {
  const options = manualOptions();
  options.sway.fitFeature = drawActive() && options.sway.fitFeature;
  options.auto = finsVisible && autoLike() ? lastBuilt : null;
  options.gone = [...removedIds];
  const stamp = [
    topology,
    lastResult,
    lastBuilt,
    drawnWalls,
    drawnWalls.length,
    removedIds,
    rotM3.elements.join(),
    JSON.stringify(options.tunables),
    JSON.stringify(options.sway),
  ];
  if (!braceMemo.stamp || braceMemo.stamp.some((v, i) => v !== stamp[i])) {
    braceMemo = { stamp, map: new Map() };
  }
  const n = topology.nrm, r = rotM3.elements, f = faceIndex * 3;
  const nx = r[0] * n[f] + r[3] * n[f + 1] + r[6] * n[f + 2],
    ny = r[1] * n[f] + r[4] * n[f + 1] + r[7] * n[f + 2];
  const rx = Math.round(p[0]),
    ry = Math.round(p[1]),
    off = ((rx - p[0]) * nx + (ry - p[1]) * ny) / (nx * nx + ny * ny || 1);
  const point = [rx - off * nx, ry - off * ny, p[2]],
    key = channel + '|' + faceIndex + '|' + point.map((v) => Math.round(v * 1000) / 1000).join();
  const map = braceMemo.map;
  if (!map.has(key)) {
    const avoid = {
      braces: drawnWalls.filter((w) => w.kind === 'sway' && w.ok).map((w) => {
        const { tris, ...info } = w.info;
        return info;
      }),
      walls: drawnWalls.filter((w) => w.kind !== 'sway' && w.ok).map((w) => w.info.top),
    };
    const promise = geometryQueue.run(channel, topology, {
      kind: 'brace',
      face: faceIndex,
      point,
      rot: [...rotM3.elements],
      result: lastResult,
      options,
      avoid,
      external: drawnTris,
    }).then((reply) => {
      if (!reply) {
        map.delete(key);
        return null;
      }
      return { ...reply.built, key };
    }).catch((error) => {
      map.delete(key);
      throw error;
    });
    map.set(key, promise);
    if (map.size > MEMO_MAX) map.delete(map.keys().next().value);
  }
  return map.get(key);
}

/** Hovering an upright side with Sway braces on: ghost + tip for the brace a click there stands. */
function updateBracePreview(hit, ev) {
  previewGeneration++;
  drawCursor.position.copy(hit.point);
  drawCursor.visible = true;
  drawBand.visible = drawDot.visible = false;
  moveTip(ev.clientX + 16, ev.clientY + 16);
  // the full brace is built once the cursor rests, not per move: a new spot is tens of ms
  // on a big part, and the cursor dot above already follows every move (ui/rest.js)
  braceRest.poke({ face: hit.faceIndex, p: [hit.point.x, hit.point.y, hit.point.z] });
}

const braceRest = onRest(async (q) => {
  // the model may have gone while the cursor rested (removed by key or drop)
  if (!q || drawStart || !topology || !lastResult || !(drawActive() || braceActive())) return;
  const revision = previewGeneration;
  let b; try { b = await braceAt(q.face, q.p); } catch (error) { console.warn(error); return; }
  if (!b || revision !== previewGeneration || drawStart || !(drawActive() || braceActive())) return;
  if (b.key === braceShown) return;
  braceShown = b.key;
  const mm = Math.round(b.r.height ?? 0);
  showBrace(b.r.ok ? b.r.tris : null, b.r.height ?? 0,
            !b.r.ok ? t(b.r.reason)
            : b.full ? t('Brace · full height {mm} mm', { mm })
            : t('Brace · {mm} mm · move up for full height', { mm }),
            !b.r.ok);
});

function cancelManualPreview() {
  previewGeneration++; geometryQueue.cancel('preview'); braceRest.cancel();
}

renderer.domElement.addEventListener('pointerleave', () => {
  cancelManualPreview();
  if (!drawStart) { drawCursor.visible = false; braceShown = null; hideBrace(false); }
});

/** The pointer is on the part but off an upright side: the dot follows it, and the
 *  brace stays a moment (an edge or a small facet on the way) before it fades. */
function slipOff(hit, keepCursor) {
  cancelManualPreview();
  // back on the part inside a grace begun off it: Draw's cursor stays after all
  if (!braceShown && keepCursor && braceGrace()) hideBrace(true, null);
  if (!braceShown) return false;
  braceShown = null;
  drawCursor.position.copy(hit.point);
  hideBrace(true, keepCursor ? null : () => { drawCursor.visible = false; });
  return true;
}

/** Stand a sway brace on the upright face the user clicked: the one its preview showed. */
async function placeSway(hit) {
  if (placing) return;
  cancelManualPreview();
  const model = topology,
    mesh = part,
    pose = rotM3.elements.join(),
    stamp = settingsKey(),
    records = drawnWalls;
  placing = true;
  reportTask('place', true);
  let failure = null;
  try {
    const built = await braceAt(hit.faceIndex, hit.point.toArray(), 'place');
    if (
      !built || topology !== model || part !== mesh || drawnWalls !== records ||
      rotM3.elements.join() !== pose || settingsKey() !== stamp
    ) return;
    const { r, full, point } = built;
    dropGhost();
    if (!r.ok) {
      drawMsg = t('couldn’t place that brace: {reason}', { reason: t(r.reason) });
      updateReadout(lastBuilt);
      return;
    }
    drawMsg = '';
    histPush();
    mesh.updateMatrixWorld();
    drawnWalls.push({
      kind: 'sway',
      face: hit.faceIndex,
      fitFeature: drawActive() && el('sway-fit').checked,
      ...(full ? {} : { capped: true }),
      a: mesh.worldToLocal(new THREE.Vector3(...point)),
    });
    rebuildDrawn();
    syncDrawControls();
    updateReadout(lastBuilt);
    updateFit();
  } catch (error) {
    if (topology === model && part === mesh && settingsKey() === stamp) {
      console.error(error);
      failure = error;
      reportTask('place', false, error);
    }
  } finally {
    placing = false;
    reportTask('place', false, failure);
  }
}

/** Show Clear whenever hand-drawn walls are shown (they stay in Suggest after
 *  "+ Add" is switched off), but the click hint only while a click places one. */
export function syncDrawControls() {
  el('sway-fit-fld').hidden = !drawActive() || !el('sway').checked || el('tine-dir').value === 'vertical';
  el('draw-controls').hidden = !drawShown();
  el('draw-hint').hidden = el('draw-shape').hidden = !drawActive();
  for (const b of el('draw-shape').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.shape === drawShape));
  el('draw-hint').innerHTML = drawShape === 'curve'
    ? t('Click the two ends of a curved wall on the red faces, then a point it runs through — out past the ends for a bigger arc. Ends snap to another wall’s end, so two curves close a ring. Backspace takes back a point; Esc or right-click cancels.')
    : t('Click two points across an overhang — straight onto the red faces — to lay a breakaway wall along that line. Hover an upright side to preview a sway brace: its top follows the cursor, and near the top of the side it runs full height. Click to stand it. Esc or right-click cancels.');
  syncBack();
}

/** "Back one point" shows while a wall is half drawn. */
function syncBack() { el('draw-back').hidden = !drawStart; }

for (const b of el('draw-shape').querySelectorAll('button')) {
  b.addEventListener('click', () => {
    if (drawShape === b.dataset.shape) return;
    drawShape = b.dataset.shape;
    try { localStorage.setItem(SHAPE_KEY, drawShape); } catch { /* storage off */ }
    clearPreview();   // a wall half drawn as the other shape starts over
    updateReadout(lastBuilt);
    syncDrawControls();
  });
}
el('draw-back').addEventListener('click', () => undoDrawPoint());

// Clear acts on the hand-drawn breakaway walls -- the thing both Draw and the
// Suggest "+ Add" augment now place. Undo is the sidebar's (and Ctrl-Z).
el('draw-clear').addEventListener('click', () => {
  if (!drawnWalls.length) return;
  histPush();
  drawnWalls = [];
  drawMsg = '';
  clearPreview();
  rebuildDrawn();
  updateReadout(lastBuilt);
  updateFit();
});
el('draw-remove').addEventListener('click', removeSelected);

export function setDrawMsg(v) { drawMsg = v; }
/** The part turned or changed: the cached print-space triangles are stale. */
export function markPrintTrisDirty() { cancelManualPreview(); braceMemo.stamp = null; }

// ---- the draw pointer (app.js dispatches here while drawActive()) ----------

/** Pointer move: the cursor, band and ghost wall track the surface under it. */
export function drawHover(ev) {
  const hit = pickFace(ev);
  if (hit && swayHit(hit)) {
    updateBracePreview(hit, ev);
    renderer.domElement.style.cursor = 'crosshair';
  } else if (hit) {
    slipOff(hit, true);   // Draw's own cursor carries on over the rest of the part
    updatePreview(hit.point);
    renderer.domElement.style.cursor = 'crosshair';
  } else if (!drawStart) {
    drawBand.visible = false;
    braceAway();   // off the part: a gap crossed on the way doesn't blink the brace
    renderer.domElement.style.cursor = '';
  } else {
    cancelManualPreview();
    drawCursor.visible = drawBand.visible = false;
    braceShown = null;
    hideBrace(false);
    if (ghostMesh) { scene.remove(ghostMesh); ghostMesh.geometry.dispose(); ghostMesh = null; }
    renderer.domElement.style.cursor = '';
  }
}

/** braceActive's pointer move: true when it showed a brace (the cursor is on an
 *  upright side); otherwise it hides its preview and the caller's hover runs. */
export function braceHover(ev) {
  const hit = pickFace(ev);
  if (hit && swayHit(hit)) {
    updateBracePreview(hit, ev);
    renderer.domElement.style.cursor = 'crosshair';
    return true;
  }
  if (hit && (slipOff(hit, false) || braceGrace())) {
    drawCursor.position.copy(hit.point);   // still fading in its grace: keep following
    return false;
  }
  braceAway();   // off the part, or on it with no brace shown: the dot goes too
  return false;
}

/** The pointer left the part (a gap, the background) or is over the rotate rings
 *  without dragging: the same grace as slipOff, then the preview and its dot go. */
export function braceAway() {
  cancelManualPreview();
  if (!braceShown && !braceGrace()) {
    // the crosshair too, even with the dot already gone (a build landing hides it)
    drawCursor.visible = false;
    renderer.domElement.style.cursor = '';
    return;
  }
  braceShown = null;
  hideBrace(true, () => { drawCursor.visible = false; renderer.domElement.style.cursor = ''; });
}

/** Fade braceActive's ghost and tip and hide its cursor (an orbit or a ring drag
 *  has the pointer). */
export function dropBracePreview() {
  cancelManualPreview();
  braceShown = null;
  hideBrace(false);
  drawCursor.visible = false;
  renderer.domElement.style.cursor = '';
}

/** braceActive's click: select a support placed by hand, or stand a brace on an
 *  upright side; true when it did. Anywhere else is left to the caller (an orbit,
 *  the rings). */
export function braceClick(e) {
  const sup = pickSupport(e);
  if (sup) { selectWall(sup); return true; }
  const hit = pickFace(e);
  if (!hit || !swayHit(hit)) return false;
  if (selectedWall) { selectedWall = null; syncSelection(); }
  placeSway(hit);
  return true;
}

/** With Sway braces on, a click on an UPRIGHT side (no wall half-drawn) stands a brace. */
const swayHit = (hit) => !drawStart && el('sway').checked && (faceIsUpright(topology, rotM3.elements, hit.faceIndex) || (drawActive() && el('sway-fit').checked));

/** A click: select a placed support, stand a sway brace, or set / commit a wall end. */
export function drawClick(e) {
  if (placing) return;
  // A click on a support you placed selects it (for Delete / Remove selected),
  // unless a wall is half-drawn -- then the click is its second point.
  if (!drawStart) {
    const sup = pickSupport(e);
    if (sup) { selectWall(sup); return; }
  }
  const hit = pickFace(e);
  if (!hit) return;
  if (selectedWall) { selectedWall = null; syncSelection(); }
  // With Sway braces on, a single click on an UPRIGHT side stands a brace there;
  // a click on anything else still starts a two-point wall as before.
  if (swayHit(hit)) {
    placeSway(hit);
    return;
  }
  if (!drawStart) {
    dropGhost();   // a brace still fading in its grace is not what this click starts
    drawStart = part.worldToLocal(snapEnd(hit.point));
    drawMsg = '';
    updatePreview(hit.point);
    updateReadout(lastBuilt);
    syncBack();
  } else if (drawShape === 'curve' && !drawEnd) {
    drawEnd = part.worldToLocal(snapEnd(hit.point));
    updatePreview(hit.point);
  } else if (drawEnd) {
    placeWall(part.localToWorld(drawEnd.clone()), hit.point.clone());
  } else {
    placeWall(hit.point.clone());
  }
}

el('background-retry').addEventListener('click', () => { rebuildDrawn(); dispatchEvent(new Event('retry-supports')); });
