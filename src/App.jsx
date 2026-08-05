/**
 * Side-by-side repro of the react-virtuoso 4.18.4 upward-scroll flicker.
 *
 * PAGE STRUCTURE — one shell, two same-origin IFRAMES:
 *   ?variant=unpatched → this same bundle rendering ONE list with the
 *                        pristine react-virtuoso@4.18.4
 *   ?variant=patched   → same, with the one-line-patched copy of the library
 * The iframes are ESSENTIAL, not cosmetic: ReactDOM.flushSync flushes ALL
 * pending work of a react-dom instance. If both variants shared one page,
 * the patched library's flushSync (firing in the same ResizeObserver
 * delivery batch) would flush the unpatched pane's queued correction too and
 * mask the bug (measured — see README). Separate iframes = separate realms =
 * separate react-dom instances.
 *
 * THE SCENARIO — both variants render the SAME 3000-row list with the SAME
 * props, starting at the bottom. Row heights are deterministic from the
 * index: every 7th row is 300 px tall, everything else 36 px — while
 * `defaultItemHeight={36}` seeds the size tree, so every tall row that mounts
 * during upward scrolling is wrong by exactly 264 px and virtuoso must
 * compensate to keep the viewport stable.
 *
 * The compensation under test is the one applied through REACT STATE (the
 * "deviation" marginTop on the item list + recomputed list offsets),
 * dispatched from virtuoso's measurement ResizeObserver callback (the `_e`
 * helper in dist/index.mjs). An inline script in index.html pins virtuoso to
 * that code path (see there) so the repro is deterministic on any machine.
 *
 * UNPATCHED — a setState from a ResizeObserver callback is not a discrete
 *             event, so React schedules the re-render as a separate task.
 *             The browser paints the displaced layout FIRST; the deviation
 *             correction paints one frame LATER → a visible down-then-up
 *             flicker on every tall-row mount.
 * PATCHED   — the same library file with a ONE-LINE change: the ResizeObserver
 *             measurement dispatch is wrapped in ReactDOM.flushSync (exactly
 *             what the library already does for scroll events), so
 *             measurement + compensation commit in the same frame, before
 *             paint — nothing displaced is ever shown.
 *
 * The "visible jumps" counters are paint-truth: once per rendering frame, at
 * a pre-paint hook that runs AFTER the library's ResizeObserver work, the
 * detector measures the residual |Δrect.top + ΔscrollTop| of a reference row
 * (see jumpDetector.js) — a jump is only counted if a frame actually painted
 * with displaced content. Validated against CDP screencast pixel analysis.
 */
import { useEffect, useRef, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import { Virtuoso as Virtuoso1388 } from "react-virtuoso-1388";

import { classifyFlushTiming, getFlushProbeEvents } from "./flushTimingProbe.js";
import { createJumpDetector } from "./jumpDetector.js";
import { Virtuoso as VirtuosoPatched } from "./vendor/virtuoso-patched.mjs";

const ROW_COUNT = 3000;
const NORMAL_ROW_HEIGHT = 36; // = defaultItemHeight → estimated correctly
const TALL_ROW_HEIGHT = 300; // every 7th row → estimate is wrong by 264px
const AUTO_SCROLL_INTERVAL_MS = 40;
const AUTO_SCROLL_STEP_PX = 80;
const ARM_DELAY_MS = 1500; // let the initial mount settle before counting
const STATS_POLL_MS = 250;

const VARIANTS = [
	{ id: "unpatched", label: "react-virtuoso 4.18.4 (unpatched)" },
	{ id: "patched", label: "patched (flushSync in ResizeObserver path)" },
	{ id: "1388", label: "react-virtuoso @ main (e1186cd, built from source, includes #1388)" },
];

const rows = Array.from({ length: ROW_COUNT }, (_, i) => i);
const isTall = (index) => index % 7 === 0;

// Deterministic row renderer shared verbatim by both variants. Explicit inline
// heights, pure divs, no images/network — nothing async can change a row size.
function rowContent(index) {
	if (isTall(index)) {
		return (
			<div
				style={{
					height: TALL_ROW_HEIGHT,
					background: "#334155",
					color: "#fff",
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					fontSize: 15,
				}}
			>
				Row {index} — {TALL_ROW_HEIGHT}px tall (list estimated {NORMAL_ROW_HEIGHT}px)
			</div>
		);
	}
	return (
		<div
			style={{
				height: NORMAL_ROW_HEIGHT,
				lineHeight: `${NORMAL_ROW_HEIGHT - 1}px`,
				padding: "0 12px",
				borderBottom: "1px solid #e2e8f0",
				fontSize: 13,
				color: "#334155",
			}}
		>
			Row {index}
		</div>
	);
}

// One shared props object → both variants are identical by construction.
const VIRTUOSO_PROPS = {
	data: rows,
	itemContent: rowContent,
	skipAnimationFrameInResizeObserver: true,
	defaultItemHeight: NORMAL_ROW_HEIGHT,
	initialTopMostItemIndex: ROW_COUNT - 1, // start at the bottom, scroll UP
	followOutput: false,
	increaseViewportBy: { top: 300, bottom: 0 },
	computeItemKey: (index) => index,
	style: { height: "100%" },
};

/* ---------------------------------------------------------------------------
 * PANE MODE (inside an iframe): one list + its own detector.
 * ------------------------------------------------------------------------- */

const LIST_BY_VARIANT = {
	patched: VirtuosoPatched,
	"1388": Virtuoso1388,
};

function PaneApp({ variant }) {
	const List = LIST_BY_VARIANT[variant] ?? Virtuoso;
	const [runId, setRunId] = useState(0);
	const detectorRef = useRef(null);
	if (!detectorRef.current) {
		detectorRef.current = createJumpDetector([variant]);
	}
	const detector = detectorRef.current;

	useEffect(() => {
		// Start (or restart) the pre-paint sampler AFTER the list mounted: its
		// sentinel ResizeObserver must be created after the library's own
		// observers so it is notified last each frame (see jumpDetector.js).
		// Arm only after the initial mount settled: the first layout of ANY
		// virtual list corrects its estimates (normal, not the bug).
		detector.startSampling();
		const timer = setTimeout(() => detector.setArmed(true), ARM_DELAY_MS);
		return () => clearTimeout(timer);
	}, [detector, runId]);

	useEffect(() => {
		// Same-origin API for the shell page (stats polling, driver, reset).
		window.__paneApi = {
			variant,
			getStats: () => detector.getSnapshot().panes[variant],
			getFlushEvents: () => getFlushProbeEvents().map((e) => ({ ...e, classification: classifyFlushTiming(e) })),
			scrollBy: (top) => detector.getScroller(variant)?.scrollBy({ top }),
			getScrollTop: () => detector.getScroller(variant)?.scrollTop ?? null,
			reset: () => {
				detector.setArmed(false);
				detector.reset();
				setRunId((v) => v + 1); // remount at the bottom; re-arms after ARM_DELAY_MS
			},
		};
	}, [detector, variant]);

	return (
		<div className="pane-fill" data-pane={variant}>
			<List
				key={runId}
				{...VIRTUOSO_PROPS}
				scrollerRef={(el) => detector.attachScroller(variant, el)}
			/>
		</div>
	);
}

/* ---------------------------------------------------------------------------
 * SHELL MODE (top page): header + controls + the two iframes + counters.
 * ------------------------------------------------------------------------- */

function useIframeStats(iframeRef) {
	const [stats, setStats] = useState(null);
	useEffect(() => {
		const poll = setInterval(() => {
			const api = iframeRef.current?.contentWindow?.__paneApi;
			if (api) setStats(api.getStats());
		}, STATS_POLL_MS);
		return () => clearInterval(poll);
	}, [iframeRef]);
	return stats;
}

function ShellPane({ variant, label, iframeRef }) {
	const stats = useIframeStats(iframeRef);
	// Propagate the ?noua flag (real-device Android test: skip the iframe's UA
	// pin so the unpatched pane takes the genuine stompable scrollBy branch).
	const noua = new URLSearchParams(window.location.search).has("noua") ? "&noua=1" : "";
	return (
		<div className="col">
			<h2>{label}</h2>
			<div className={`counter ${stats && stats.jumps > 0 ? "bad" : "ok"}`}>
				visible jumps: {stats ? stats.jumps : "…"}
			</div>
			<div className="sub">
				{stats
					? `max single jump: ${stats.maxJumpPx} px · frames measured: ${stats.framesSampled} · scroll writes: ${stats.scrollWrites}`
					: "loading…"}
			</div>
			<div className="pane">
				<iframe ref={iframeRef} src={`?variant=${variant}${noua}`} title={label} />
			</div>
		</div>
	);
}

function ShellApp() {
	const [running, setRunning] = useState(false);
	const iframeRefs = { unpatched: useRef(null), patched: useRef(null), "1388": useRef(null) };

	// The driver: ONE interval scrolls BOTH iframes' scrollers by the same
	// amount at the same time, so they exercise identically. Manual scrolling
	// inside either iframe works too — the detectors don't care who scrolls.
	useEffect(() => {
		if (!running) return undefined;
		const interval = setInterval(() => {
			for (const { id } of VARIANTS) {
				iframeRefs[id].current?.contentWindow?.__paneApi?.scrollBy(-AUTO_SCROLL_STEP_PX);
			}
			// Stop automatically when the top is reached.
			const top = iframeRefs.unpatched.current?.contentWindow?.__paneApi?.getScrollTop();
			if (top === 0) setRunning(false);
		}, AUTO_SCROLL_INTERVAL_MS);
		return () => clearInterval(interval);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [running]);

	function reset() {
		setRunning(false);
		for (const { id } of VARIANTS) {
			iframeRefs[id].current?.contentWindow?.__paneApi?.reset();
		}
	}

	// Handy for scripted/CI runs: read both variants' counters from the console.
	useEffect(() => {
		window.__virtuosoJumpStats = () => ({
			panes: Object.fromEntries(
				VARIANTS.map(({ id }) => [id, iframeRefs[id].current?.contentWindow?.__paneApi?.getStats() ?? null]),
			),
		});
		window.__flushTimingReport = () => ({
			panes: Object.fromEntries(
				VARIANTS.map(({ id }) => [id, iframeRefs[id].current?.contentWindow?.__paneApi?.getFlushEvents() ?? null]),
			),
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	return (
		<>
			<header>
				<h1>
					react-virtuoso 4.18.4 — one-frame flicker from ResizeObserver-scheduled scroll compensation
				</h1>
				<p>
					Both frames render the identical 3000-row list (every 7th row is 300&nbsp;px tall, the
					size tree estimates 36&nbsp;px) — the only difference is a one-line patch wrapping
					virtuoso&apos;s ResizeObserver measurement dispatch in <code>ReactDOM.flushSync</code>.
					Press <b>▶ Auto-scroll up</b>: the left (unpatched) pane visibly stutters and its counter
					climbs on every tall-row mount, while the right (patched) pane stays at ~0. The counters
					are paint-truth — a pre-paint probe measures whether content position and scroll position
					diverged in a painted frame (validated against screencast pixels). Each pane runs in its
					own iframe because flushSync flushes a whole react-dom instance: on a shared page the
					patched library would accidentally flush the unpatched one&apos;s corrections too.
				</p>
			</header>
			<div className="controls">
				<button type="button" onClick={() => setRunning((r) => !r)}>
					{running ? "⏸ Stop auto-scroll" : "▶ Auto-scroll up"}
				</button>
				<button type="button" onClick={reset}>
					Reset
				</button>
			</div>
			<div className="row-of-panes">
				{VARIANTS.map(({ id, label }) => (
					<ShellPane key={id} variant={id} label={label} iframeRef={iframeRefs[id]} />
				))}
			</div>
		</>
	);
}

export default function App() {
	const variant = new URLSearchParams(window.location.search).get("variant");
	if (VARIANTS.some((v) => v.id === variant)) return <PaneApp variant={variant} />;
	return <ShellApp />;
}
