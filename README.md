# react-virtuoso 4.18.4 — one-frame flicker from ResizeObserver-scheduled scroll compensation

**Live demo:** https://ADCDS.github.io/react-virtuoso-deviation-flicker/
(open it, press **▶ Auto-scroll up**)

Still present as of the latest published release (`react-virtuoso@4.18.11`)
and the current `main` branch on
[petyosi/react-virtuoso](https://github.com/petyosi/react-virtuoso) — see
[`FINDINGS.md`](./FINDINGS.md) for the source-level trace, version history,
and related upstream issues.

**Update:** a third pane runs react-virtuoso built from the tip of `main`
(commit `e1186cd`, same code as published `4.18.11`), which includes
[#1388](https://github.com/petyosi/react-virtuoso/pull/1388) — the fix
[petyosi suggested](https://github.com/petyosi/react-virtuoso/pull/1482#issuecomment-5188272825)
might already cover this. It visibly does **not** flicker in this scenario,
but not because `deviation`'s dispatch became synchronous — it's still the
same unwrapped `useState` call. See `FINDINGS.md` for why it's masked anyway
(a same-tick side effect of `useSyncExternalStore` scheduling a sync-lane
microtask flush for a *different*, co-updated piece of state), and why that
masking is scenario-specific rather than a general fix.

## The bug

react-virtuoso's flat list applies its upward-scroll compensation (the
"deviation" `marginTop` on the item list + recomputed list state) via a plain
React `setState` fired from its measurement ResizeObserver callback (the `_e`
helper in `dist/index.mjs`). A ResizeObserver callback is not a discrete
event, so React schedules that re-render as a separate task: when a row mounts
with a real height different from its size-tree estimate during upward
scrolling, the browser paints the displaced layout FIRST and the compensation
lands one frame LATER — a visible down-then-up flicker on every mis-estimated
row. The one-line fix wraps the ResizeObserver measurement dispatch in
`ReactDOM.flushSync` — exactly the treatment the library already gives scroll
events — so measure → recompute → compensate commit atomically before paint.

## How to run

```bash
nvm use        # .nvmrc → 22.22.2
npm i          # postinstall generates src/vendor/virtuoso-patched.mjs (also committed)
npm run dev
```

Open the printed URL. Press **▶ Auto-scroll up**.

## What you should see

Three panes with the identical 3000-row list (every 7th row is 300 px tall,
the size tree seeds 36 px via `defaultItemHeight`), identical props, driven
by one shared interval. The left pane (pristine `react-virtuoso@4.18.4`)
visibly stutters and its red **visible jumps** counter climbs ~5×/second, max
single jump 264 px (= the 300−36 estimate error); its border flashes red on
each jump. The middle pane (patched) scrolls smoothly and stays at **0**. The
right pane (`main`/`4.18.11`, unpatched, includes #1388) also stays smooth —
see the "Update" note above for why. Manual scrolling inside any pane works
too, and **Reset** returns all three to the bottom and zeroes the counters.

## The exact one-line diff

`scripts/make-patched-vendor.mjs` copies `node_modules/react-virtuoso/dist/index.mjs`
to `src/vendor/virtuoso-patched.mjs` applying exactly (it aborts if the
pattern isn't found exactly once — version-drift guard):

```diff
--- node_modules/react-virtuoso/dist/index.mjs   (pristine 4.18.4, function _e)
+++ src/vendor/virtuoso-patched.mjs
@@ -291,7 +291,7 @@ function _e(t, e, n) {
       const c = i[0].target;
       c.offsetParent !== null && t(c);
     };
-    n ? l() : requestAnimationFrame(l);
+    n ? ao.flushSync(l) : requestAnimationFrame(l);
   }) : null, [t, n]);
```

`n` is the `skipAnimationFrameInResizeObserver` prop; `ao` is the react-dom
default import that line 3 of the bundle already declares (the pristine code
already calls `ao.flushSync` for scroll events at line 2356).

## How the "visible jumps" detector works (paint-truth)

Once per rendering frame, at a pre-paint hook that runs AFTER the library's
ResizeObserver work — a sentinel element resized every frame, observed by a
ResizeObserver created after the library's own so it is notified last, which
queues a microtask — the detector samples a reference row's
`boundingClientRect.top` and the scroller's `scrollTop`. For visually stable
content `Δrect.top === −ΔscrollTop`; the residual `|Δrect.top + ΔscrollTop|`
is the displacement actually painted that frame, and > 8 px counts as a jump.
Each pane's `scrollBy`/`scrollTo`/`scrollTop` writes are also instrumented
(instance-level wrappers over the `Element.prototype` accessors) and shown as
a diagnostic.

We validated the detector against CDP screencast pixel analysis: the residual
stream matches the frame-to-frame movement of the rendered rows (unpatched:
steady `+80` scroll punctuated by `−172/+252`-style reversal pairs; patched:
steady `+80` only).

> **Why not the Layout Shift API?** We tried it first. Chrome records a
> layout-shift entry for every layout PASS that moves an element — including
> intermediate layouts corrected within the same frame that never paint — and
> it does not subtract same-frame programmatic scrolls. Both panes produce
> byte-identical entry streams while the screen visibly differs, so
> layout-shift entries cannot distinguish this bug. The pre-paint residual
> sampler measures only what actually paints.

## Repro design notes (all measured, not speculative)

- **React 19 required.** react-virtuoso selects its React bridge by version:
  `React.version.startsWith("18") ? useSyncExternalStore-bridge : useState-bridge`.
  On React 18 the uSES bridge makes React flush the pending correction in a
  same-frame microtask and the bug is fully masked (measured 0 vs 0 on
  18.3.1). On React 19 the plain-useState bridge defers it a task → the
  flicker (measured 115 vs 0 in 20 s). This repro pins React 19.
- **Each variant runs in its own same-origin iframe.** `ReactDOM.flushSync`
  flushes all pending work of a react-dom instance. With both variants on one
  page, the patched library's flushSync — firing in the same ResizeObserver
  delivery batch — flushes the unpatched pane's queued correction too and
  masks the bug (measured: identical DOM mutation streams side-by-side,
  diverging pixels when isolated). Iframes = separate realms = separate
  react-dom instances.
- **The inline script in `index.html` pins virtuoso's compensation to its
  deviation branch** (the library's `/iP(ad|od|hone)/ && /WebKit/` check,
  evaluated lazily). On that branch — taken on every upward scroll on iOS
  WebKit, and entered on all platforms during unshift/prepend transactions —
  the compensation travels purely through the ResizeObserver-dispatched React
  state under test. Desktop Chrome's default branch compensates with a
  synchronous `element.scrollBy` inside the same callback, which hides the
  scheduling difference behind noise in a lightweight demo (measured 45 vs 22
  there — still wrong, but not a 10-second demo). The pin makes the repro
  deterministic on any machine.
