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

**Conclusion: upgrading past `4.18.5` does not fix this.**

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

See the main [`README.md`](./README.md) for the full repro mechanics
(iframe isolation, the paint-truth jump detector, the iOS-branch pin).
