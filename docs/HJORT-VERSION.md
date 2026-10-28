# Hjort Creations working version

Based on upstream `9551cf9` on 28 October 2026. The full upstream application is
present, including its recent import/export, multi-model and multi-plate work,
nozzle settings, material interface, geometry fixes and touch controls. See the
[upstream history](https://github.com/gittrahan/support-fins/commits/main/) for
individual changes. This fork's `main` and `codex/hjort-current` publish the same
working version. Future upstream contributions should branch from upstream main
and remain small, independently reviewable PRs.

## Moving back toward the upstream application

The goal is to use the maintained upstream application with the few additional
capabilities we need. Our fork is the integration/test version for that work.
The following changes are now upstream: rounded feet (#240), opposite-side Sway
clearance (#378), actual Sway Cross gauge (#379) and Windows MCP test paths (#380).
This update also includes the maintainer's rounded-foot illustration/translations
(#381), Separate walls in plugins/CLI/MCP (#377) and hand-placed anchors on
up-facing leaning backs (#352). Plugin Separate walls defaults to Auto: on for
resin tines and off for FDM, with explicit On/Off overrides.

The 28 October refresh includes Sway's triangle index and cross-rib crop (#402,
#404), rest-triggered Sway previews (#405), curved Draw walls (#397), Suggest
progress and analysis-only ranking above one million faces (#407), and the new
wall-end clearance, 3MF colour/negative-part and geometry fixes from main.

The remaining local product differences are retained, rather than proposed as one
combined upstream change. Cross/base controls and Fit are on hold for new PRs:
upstream's alternatives should be evaluated first. The background proposal #382
remains open while the maintainer remeasures Sway; this fork update is not a
rebased or newly approved version of that PR.

The remaining product differences are:

| Capability | What upstream already covers | Remaining work |
| --- | --- | --- |
| Full-height Cross and separate base controls | Correct Sway gauge and adjustable shorter cross ribs | Retained locally; no new PR planned while evaluating upstream’s alternative. Clearance and overhang limits remain. |
| Explicit Fit for a small feature | Ordinary manual placement and the newly accepted leaning-back anchors | Retained as an explicit local option; ordinary braces are tried first, with a three-tine minimum. New upstream work is on hold. |
| Background manual rebuilds/previews and failure retry | Indexed/cropped Sway, rest-triggered previews, Auto/orientation workers and parked-model Auto builds | Wait for upstream’s remeasurement. A future focused worker PR must retain upstream Auto fallback and keep export-policy changes separate. |

Draw as the initial mode is our preference; selecting Draw in upstream already
provides that workflow. Local branding/server setup and Windows test capability
probes are not product features that have to block moving to upstream.
This fork keeps its worker-only retry policy for Auto and Suggest. That is a local
choice: #382 retains upstream's Auto/pad inline fallback as the maintainer requested.
Neither policy should be described as approval of the other.

## Start locally

With a recent Node.js installed, run this from the repository root:

```sh
node scripts/serve-local.mjs
```

Open http://127.0.0.1:8735. Another port can be selected with `--port 8736`.
The server binds to this computer only and serves `web/` and the tracked public
stress fixtures at `/models/`. Use HTTP: module workers cannot reliably run from
a file opened directly on disk. No build step or upload is required.

## Our browser controls

- **Draw starts selected.** Auto and Full coverage remain available. The plugin
  schema and plugin defaults stay upstream's: Auto, without these extra controls.
- **Base reinforcement** is in More settings → Hold part. Tapered base with
  thickness ×1 and spread 0 preserves the original footprint. Thickness ×1–4
  and spread 0–300 mm per end are independent. Full-height Cross adds arms with
  a separate 5–80 mm reach control; each side is checked independently.
- **Full-height Cross** keeps the body's actual printable gauge almost to its
  top, leaving its existing breakaway neck/contact intact. It does not reinterpret
  the upstream short tall-wall rib's height control. Optional rounded feet apply
  to its foot too. Every addition belongs to its support, including selection,
  removal, undo/redo and export.
- **Rounded feet** are optional and start off. Existing sessions that did not
  save the choice also reopen with it off.
- **Fit feature** is an explicit Draw/Sway choice and starts off. An ordinary
  valid, shortened brace is preferred. Only when that fails does Fit try a
  bounded local search for a brace on a small feature. The result needs at least
  three tines; otherwise placement is refused. A placed brace remembers its own
  Fit choice through undo/redo and a single-model 3MF session.

These additions apply to FDM. Resin retains its upstream geometry. Nozzle and wall
line settings follow the new upstream rules: 0.2–2 mm nozzles and 2/4/6/8 wall
lines, including the upstream wall-thickness cap and the Sway height-based floor.
The older local nozzle profile formula is not reapplied over those rules.

## Background work and failure handling

Live support generation, hand-placement previews, placement validation and manual
rebuilds use one cached geometry worker. Pending hover requests are replaced by
the latest one; committed builds have priority. The upstream parked-model worker
also rebuilds those models' hand placements. Orientation suggestions retain their
own worker and also retry once without falling back to synchronous ranking.
Suggest handles progress messages without treating them as a finished ranking;
large-model candidates keep upstream's unknown support counts and capped confidence.

Sway uses upstream's index, oriented box rejection and small cross-rib crop.
Hover waits for the pointer to rest for 80 ms before requesting a brace. Draw's
wall ghost stays bare, with native ribs, matching upstream's preview semantics.
Curves carry their third point through the worker, undo/redo, parked rebuilds and
3MF sessions. Placement validation uses upstream's side-wall clearance inputs.

Draw and Sway share one transformed triangle array per topology/pose. Live hover
jobs reuse the cached Auto build until it changes; they do not clone that whole
build on every move. Changed models, restarts and explicit no-Auto jobs update
that cache. This reduces duplicate data; it is not a measured total-memory bound.
This is not the old adaptive worker
pool: there is no CPU-percentage target or automatic worker-count tuning.

Stale replies from a changed pose, model or settings cannot commit placements.
A failed calculation gets one retry in a fresh worker, then shows Retry. It never
falls back to heavy support generation on the UI thread. Export waits for builds
and is blocked after a calculation error, including a failed parked model, so
the failure cannot silently produce a partial plate. Loading, topology analysis,
rendering, messaging and file serialization still perform some work on the UI
thread; moving support generation does not promise a completely stall-free page.

## Geometric limits

Requested reinforcement is shortened or omitted when clearance from the model
or another support cannot be certified. The original support remains. The
readout reports limited additions; check them before printing. Full-height Cross
therefore describes the geometry of accepted arms, not a guarantee that every
support gets every requested arm. The part contact and breakaway tines are not
made thicker by the base multiplier.
In particular, an extra full-height Cross that would overhang past 45 degrees on
a leaning anchor is omitted. Its original printable anchor remains, following
the same overhang limit as upstream's native cross ribs.

A single-model 3MF preserves editable placements/settings, as in upstream.
Multi-model/plate exports preserve the printable geometry; upstream does not yet
save all their editable sessions. Older sessions missing our fields use neutral
reinforcement and Fit off. Reopening a file made by the older local geometry can
rebuild its placements differently under the current upstream engine.

No metre-high physical print or weak-computer performance has been measured for
this combined version. Geometric checks are not a physical stability guarantee.

## Validation on this version

- Full Deno suite on Windows: **930 passed, 0 failed, 3 ignored**. One existing
  ignored test remains; two symlink-specific checks are skipped only when Windows
  cannot create symlinks. Document-generation tests normalize CRLF for Windows.
- Public Auto sweep: **621/621 support mesh hashes identical** to a fresh archive
  of upstream `9551cf9` with neutral own-feature settings. Upstream Sway index/crop
  parity tests also pass; the Auto sweep alone does not prove Sway equality.
- Worker regressions pin curved wall/direct-engine parity, bare curved ghosts,
  transformed-array reuse and Auto-cache invalidation on changes/restarts.
- Chromium: a three-point curved wall, undo/redo and 3MF restoration; ordinary
  anchors, Fit, Cross, ownership/removal, multi-model rebuilds, all-plate export,
  live/parked failures and recovery, and Suggest progress/failure/retry pass.
- The private 200–400-million-triangle model has not been used for new timing or
  memory measurements. The earlier synthetic timing is historical and does not
  measure this upstream refresh. No physical tall-print validation is claimed.

Run `deno test -A` for the invariant/CLI suite. The public sweep procedure is in
`prototype/sweep/`; it must use public fixtures and an explicit upstream baseline.
Never include private input models in a fork commit or an upstream report.
