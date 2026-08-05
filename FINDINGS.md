# Investigation notes

Source-level verification behind this reproduction, done against the real
`react-virtuoso` package (npm tarballs + the GitHub source), not just the
repro's own claims.

## 1. The pattern in `dist/index.mjs` (4.18.4) matches exactly

`node_modules/react-virtuoso/dist/index.mjs` from the published `4.18.4`
tarball, function `_e` (the item-measurement `ResizeObserver` hook):

```js
function _e(t, e, n) {
  const o = E.useRef(null);
  let r = (i) => {};
  const s = E.useMemo(() => typeof ResizeObserver < "u" ? new ResizeObserver((i) => {
    const l = () => {
      const c = i[0].target;
      c.offsetParent !== null && t(c);
    };
    n ? l() : requestAnimationFrame(l);          // <-- never flushSync
  }) : null, [t, n]);
  ...
}
```

`n` is `skipAnimationFrameInResizeObserver`. `zn` (the item-list size-range
computer) calls `_e`, and its `t` is `Ct("sizeRanges")` (a stream publisher).
That stream feeds `upwardScrollFixSystem` (below), which ultimately calls
`S(F)` — a plain `useState` setter — in the `Cn` list component, which uses
the value to set `marginTop`:

```js
tn("deviation", (F) => { a !== F && S(F); });
...
marginTop: a !== 0 ? a : ...
```

The library already wraps the equivalent native `scroll` handler in
`ReactDOM.flushSync` (`ao.flushSync(f)`, function `eo`) — this is the
existing, working precedent the one-line fix mirrors.

## 2. Still present in the latest release and `main`

Checked 2026-08-04.

- **Latest published version:** `react-virtuoso@4.18.11` (`npm view
  react-virtuoso version` / `dist-tags.latest`). Its `dist/index.mjs` has the
  identical `n ? l() : requestAnimationFrame(l)` dispatch and exactly one
  `flushSync` call in the whole bundle (the scroll handler). Unchanged from
  `4.18.4`.
- **Current `main` branch** (real TypeScript source, not minified):
  [`packages/react-virtuoso/src/hooks/useSize.ts`](https://github.com/petyosi/react-virtuoso/blob/main/packages/react-virtuoso/src/hooks/useSize.ts)
  — same unwrapped dispatch. `git log` on that file shows its last
  functional-adjacent commit is a March 2026 lint-rule-only change; no fix in
  flight.
- The scroll-handler precedent lives at
  [`packages/react-virtuoso/src/hooks/useScrollTop.ts`](https://github.com/petyosi/react-virtuoso/blob/main/packages/react-virtuoso/src/hooks/useScrollTop.ts)
  (`ReactDOM.flushSync(call)`).
- The actual `deviation` publish sites are in
  [`packages/react-virtuoso/src/upwardScrollFixSystem.ts`](https://github.com/petyosi/react-virtuoso/blob/main/packages/react-virtuoso/src/upwardScrollFixSystem.ts).
  That file confirms the "deviation" (React-state / `marginTop`) branch is
  **unconditional on real iOS Safari** during upward scrolling
  (`isMobileSafari()` — `/iP(ad|od|hone)/i` + `/WebKit/i`), and is also used
  on **all platforms** during prepend/unshift transactions
  (`beforeUnshiftWith` subscription, which uses a double
  `requestAnimationFrame` instead of `flushSync`). None of the three
  `u.publish(deviation, ...)` call sites in that file are flushSync-wrapped.

A complete fix likely needs both: `useSize.ts` (the ResizeObserver dispatch)
and the `deviation` publishes in `upwardScrollFixSystem.ts` — the latter is
what actually drives the visible `marginTop` in the iOS-scroll and
prepend/unshift cases.

## 3. The one closely-related fix does NOT cover this

[PR #1388](https://github.com/petyosi/react-virtuoso/pull/1388) (merged
2026-04-14, shipped in `4.18.5`, closing
[#1387](https://github.com/petyosi/react-virtuoso/issues/1387)/[#1386](https://github.com/petyosi/react-virtuoso/issues/1386))
fixed a **different** React 19 bug: the version-check that selects
`useSyncExternalStore` vs. a legacy `useState`+`useLayoutEffect` bridge —

```diff
- I = H.version.startsWith("18") ? m : w;
+ I = parseInt(H.version) >= 18 ? m : w;
```

— was excluding React 19 (`"19".startsWith("18")` is `false`), causing
tearing crashes in `useEmitterValue` (the *read-current-value-during-render*
hook family: `A`/`M`/`Ct`/`bt`/`wt`/`st` aliases in the minified bundle).

The `deviation` value, however, is **not** read via `useEmitterValue`. It's
consumed via `useEmitter` — an effect-based subscription
(`Ie(() => Y(H, a), [a, H])`, `Ie` = `useLayoutEffect`) that calls a plain
`useState` setter directly whenever the underlying `urx` stream publishes.
That code path is untouched by PR #1388 and unaffected by which bridge
`useEmitterValue` selects. Confirmed by tracing the minified bundle's
`useEmitter`/`usePublisher`/`useEmitterValue` object (`ot(Jn, nr)` /
`or` in `4.18.4`) and cross-checking against `upwardScrollFixSystem.ts`'s
`u.publish(deviation, ...)` call sites.

**Conclusion: `deviation`'s own dispatch is unchanged by `4.18.5`+, and remains
a plain, non-`flushSync`'d `setState`.** Whether that's still *observable* as
a visible flicker turns out to be scenario-dependent — see §6.

## 4. Related upstream issues (symptom matches, none root-caused to this)

- [#1231](https://github.com/petyosi/react-virtuoso/issues/1231) (Apr 2025)
  — "flickers on React 19, works fine on React 17" during
  scroll-up-and-prepend. Maintainer's only reply pointed to a different
  component (`VirtuosoMessageList`) as a workaround; no code fix.
- [#1230](https://github.com/petyosi/react-virtuoso/issues/1230) (Apr 2025)
  — maintainer's own comment: *"If you remove
  `skipAnimationFrameInResizeObserver={true}`, the example behaves as
  expected. The animation frame there is necessary in this case."* — an
  implicit acknowledgment of this exact timing sensitivity, never diagnosed
  to its root cause.
- [#914](https://github.com/petyosi/react-virtuoso/issues/914),
  [#681](https://github.com/petyosi/react-virtuoso/issues/681),
  [#1373](https://github.com/petyosi/react-virtuoso/issues/1373),
  [#1291](https://github.com/petyosi/react-virtuoso/issues/1291) — older
  prepend/reverse-scroll flicker reports across several years and versions,
  same symptom family, none resolved at the dispatch-scheduling level.
- No open or closed issue found that names `flushSync` and the
  `ResizeObserver`/`deviation` dispatch as the cause.

## 5. Why React version matters (and why this repro pins React 19)

`useSize`'s `ResizeObserver` callback → `urx` stream publish → `useEmitter`'s
`setState` call is a plain state update from a non-React-event context in
*every* React version. What differs is how forgiving each version's
scheduler is about a same-frame correction slipping to the next task:

- **React 18** (measured `0` visible jumps): appears to mask the flicker for
  this scenario, independent of the `useEmitterValue` bridge (`deviation`
  doesn't go through that bridge at all — see §3).
- **React 19** (measured `115` visible jumps in 20s): the correction is
  reliably deferred a frame.

## 6. Testing petyosi's #1388 hypothesis directly

On [PR #1482](https://github.com/petyosi/react-virtuoso/pull/1482) — the fix
this repro backs — petyosi
[replied](https://github.com/petyosi/react-virtuoso/pull/1482#issuecomment-5188272825):
*"I think that this should be fixed with the change in #1388 - can you
check?"* We did. The third pane in the live demo runs react-virtuoso built
from `main` at commit `e1186cd` (== published `4.18.11`, see
`vendor/README.md`), unpatched. **It does not visibly flicker in this
scenario.** But not for the reason it might look like.

### It's not that `deviation` became synchronous

`useEmitter` (what `deviation` uses) is byte-identical in `4.18.11` to
`4.18.4` — same `Ie(() => Y(H, a), [a, H])`, still an unconditional
`useLayoutEffect` subscription calling a plain `useState` setter, completely
independent of the `useEmitterValue` bridge #1388 touches. Confirmed by
building `main` from source and diffing the compiled hook factory:

```js
}, R = parseInt(E.version, 10) >= 18 ? I : w;   // #1388's fix — only gates `I`
return {
  Component: v,
  useEmitter: (f, a) => {                        // unconditional — never reads R
    const H = E.useContext(l)[f];
    Ie(() => Y(H, a), [a, H]);
  },
  useEmitterValue: R,
  usePublisher: p
};
```

And the List component's `deviation` subscription still calls the
`useEmitter` export (`useEmitter: on` at the call site, not `useEmitterValue:
A`):

```js
on("deviation", (F) => { a !== F && S(F); });
```

So the root-cause code from §1–§3 stands: this exact `setState` is still not
wrapped in `flushSync`, on `main` today.

### What's actually happening: a same-tick side effect

The same component also reads `listState` via `useEmitterValue`
(`const n = A("listState")`). `listState` and `deviation` are both
recomputed inside the *same synchronous callback* — one `ResizeObserver`
firing triggers one `urx` publish that cascades through `sizeRangeSystem` →
`sizeSystem` → `listStateSystem` (which directly imports both, and `urx` has
no async scheduling anywhere in it) → `upwardScrollFixSystem`. Confirmed via
[`listStateSystem.ts`](https://github.com/petyosi/react-virtuoso/blob/main/packages/react-virtuoso/src/listStateSystem.ts).

On React 19 + #1388, that `listState` read now uses the *real*
`useSyncExternalStore`, not the pre-#1388 legacy shim. `useSyncExternalStore`'s
internal store-change handler doesn't do a normal update — it calls
`scheduleUpdateOnFiber(fiber, SyncLane, NoTimestamp)`, confirmed directly in
[`ReactFiberRootScheduler.js`](https://github.com/facebook/react/blob/main/packages/react-reconciler/src/ReactFiberRootScheduler.js)
in `facebook/react`. Whenever a root has `SyncLane` work pending, React
schedules `scheduleMicrotask(processRootScheduleInMicrotask)` — a
**microtask** — to flush it. Browsers drain all queued microtasks before
painting, so that flush (and everything else pending on the same fiber in
that window, including `deviation`'s plain `setState`, riding along in the
same batch) commits before the frame paints. Same practical outcome as
`flushSync`, via a completely different, incidental mechanism.

We built a frame-rate-independent probe (`src/flushTimingProbe.js`) that
patches `ResizeObserver` to record whether the list's `marginTop` changes
synchronously within the RO callback, at the next microtask, or only at the
next task/animation-frame. Results matched the theory exactly:

| Pane | Classification |
|---|---|
| `4.18.4` unpatched | `task` (late — the bug) |
| `4.18.4` + `flushSync` patch | `sync` |
| `main`/`4.18.11` unpatched | `microtask` — lands before paint, but not via `flushSync` |

### Why this isn't a general fix

The rescue only applies to `deviation` updates that co-occur with a
`listState` publish in the same tick — true for the upward-scroll-during-
active-measurement case this repro demonstrates (both driven by the same
resize cascade), but not obviously true for the other two `deviation` call
sites in `upwardScrollFixSystem.ts`: the scroll-stop "restore" throttle, and
the prepend/unshift double-`requestAnimationFrame` sequence. Those may not
touch `listState` in the same synchronous tick and could still exhibit the
original bug on `main`/`4.18.11`. Untested as of this writing — see the repo
issues/PR thread for the latest status.

See the main [`README.md`](./README.md) for the full repro mechanics
(iframe isolation, the paint-truth jump detector, the iOS-branch pin).
