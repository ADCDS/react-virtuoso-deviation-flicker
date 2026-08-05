/**
 * Frame-rate-independent probe for testing petyosi's claim on PR #1482
 * ("I think that this should be fixed with the change in #1388 - can you
 * check?"): does react-virtuoso's ResizeObserver-driven "deviation" marginTop
 * commit SYNCHRONOUSLY within the RO callback (flushSync-style — safe), or
 * does it slip to a microtask/task/animation-frame boundary (plain-setState
 * style — a paint can land in the gap)?
 *
 * This does NOT depend on sustained requestAnimationFrame cadence (unlike
 * jumpDetector.js's paint-truth sampler) — it only needs ONE ResizeObserver
 * delivery that actually changes the list's marginTop, then a handful of
 * one-shot checkpoints (microtask / macrotask / next rAF) after it. That
 * makes it usable even when the environment throttles requestAnimationFrame
 * to well under 1fps.
 *
 * MUST be imported before react-virtuoso mounts (first import in main.jsx):
 * `useSize`'s `useMemo(() => new ResizeObserver(...), ...)` runs during
 * React's render phase, before any effect could install this override in
 * time — by then the library would already hold a reference to the
 * unpatched constructor.
 */

const OriginalResizeObserver = window.ResizeObserver;
const events = [];

function getListEl() {
	return document.querySelector('[data-testid="virtuoso-item-list"]');
}

window.ResizeObserver = class extends OriginalResizeObserver {
	constructor(callback) {
		super((entries, observer) => {
			const before = getListEl()?.style.marginTop ?? null;
			callback(entries, observer);
			const afterSync = getListEl()?.style.marginTop ?? null;
			const rec = {
				t: performance.now(),
				before,
				afterSync,
				afterMicrotask: null,
				afterTask: null,
				afterRaf: null,
			};
			events.push(rec);
			queueMicrotask(() => {
				rec.afterMicrotask = getListEl()?.style.marginTop ?? null;
			});
			setTimeout(() => {
				rec.afterTask = getListEl()?.style.marginTop ?? null;
			}, 0);
			requestAnimationFrame(() => {
				rec.afterRaf = getListEl()?.style.marginTop ?? null;
			});
		});
	}
};

// Only the deliveries where marginTop actually changed at some checkpoint —
// filters out unrelated ResizeObserver instances (e.g. the viewport one)
// that never touch the list's marginTop.
export function getFlushProbeEvents() {
	return events.filter(
		(e) => e.before !== e.afterSync || e.before !== e.afterMicrotask || e.before !== e.afterTask || e.before !== e.afterRaf,
	);
}

export function classifyFlushTiming(e) {
	if (e.afterSync !== e.before) return "sync"; // committed before the RO callback returned — flushSync-style
	if (e.afterMicrotask !== e.before) return "microtask";
	if (e.afterTask !== e.before) return "task"; // a paint can land in the gap before this — the bug under test
	if (e.afterRaf !== e.before) return "raf";
	return "not-yet-landed";
}
