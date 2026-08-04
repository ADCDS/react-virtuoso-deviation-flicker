/**
 * Paint-truth "visible jump" detector, shared by both panes.
 *
 * WHAT COUNTS AS A JUMP
 * ---------------------
 * Once per rendering frame, at a point where the frame's final layout is
 * known but not yet painted, the detector samples for each pane:
 *   - the viewport position (boundingClientRect.top) of a reference row, and
 *   - the scroller's scrollTop.
 * For visually stable content, the reference row's position changes by
 * exactly the amount the scroller scrolled: Δrect.top === −ΔscrollTop.
 * The residual |Δrect.top + ΔscrollTop| is therefore the painted displacement
 * of the content in that frame — 0 during plain scrolling AND when a
 * mis-estimated row is compensated before paint; ~264 px when a displaced
 * layout actually reaches the screen. A residual > 8 px is a VISIBLE JUMP.
 * (Validated against CDP screencast pixel analysis: the residual matches the
 * frame-to-frame movement of the rendered rows.)
 *
 * WHY NOT THE LAYOUT SHIFT API
 * ----------------------------
 * We tried it first. Chrome records a layout-shift entry for EVERY layout
 * pass that moves an element — including intermediate layouts that are
 * corrected inside the same frame and never painted — and it does not
 * account for same-frame programmatic scrolls. In practice both panes
 * produce byte-identical entry streams while the screen shows the unpatched
 * pane stuttering and the patched one smooth. rAF-time samplers are equally
 * blind: they run BEFORE ResizeObserver delivery, so they always see the
 * pre-correction layout in both panes.
 *
 * HOW THE SAMPLER GETS ITS PRE-PAINT HOOK
 * ---------------------------------------
 * A 1-px sentinel element is resized on every animation frame, and a
 * dedicated ResizeObserver — created AFTER both panes mounted, so it is
 * notified after all of the library's own observers — queues a microtask
 * from its callback. That microtask runs after the library's ResizeObserver
 * work (including a flushSync correction, if any) and before the frame
 * paints: exactly the layout that is about to hit the screen.
 *
 * SCROLL WRITE INSTRUMENTATION
 * ----------------------------
 * Each pane's scroller has scrollBy/scrollTo wrapped and its scrollTop setter
 * redefined on the instance (delegating to the Element.prototype accessors),
 * counting every programmatic scroll write (driver ticks + any compensating
 * write the library performs). The counter is displayed as a diagnostic —
 * the residual rule needs no write-based exclusions because scrolling is
 * subtracted by construction.
 */

export const JUMP_THRESHOLD_PX = 8;
const FLASH_MS = 250;

export function createJumpDetector(paneIds) {
	const panes = new Map(
		paneIds.map((id) => [
			id,
			{
				id,
				scroller: null, // the Virtuoso scroller element (from scrollerRef)
				box: null, // the bordered [data-pane] wrapper — flashed red on each jump
				scrollWrites: 0, // diagnostic: programmatic scroll writes observed
				refEl: null, // reference row element being tracked across frames
				lastRectTop: null,
				lastScrollTop: null,
				jumps: 0, // PRIMARY counter: frames painted with |residual| > threshold
				maxJumpPx: 0, // largest single visible jump seen
				framesSampled: 0, // diagnostic: how many frames were measured
				flashTimer: null,
			},
		]),
	);

	let armed = false;
	let version = 0;
	let snapshot = null;
	const listeners = new Set();

	// ---- snapshot / subscription ---------------------------------------------

	function rebuildSnapshot() {
		version += 1;
		snapshot = {
			version,
			panes: Object.fromEntries(
				[...panes.values()].map((p) => [
					p.id,
					{
						jumps: p.jumps,
						maxJumpPx: Math.round(p.maxJumpPx),
						framesSampled: p.framesSampled,
						scrollWrites: p.scrollWrites,
					},
				]),
			),
		};
		for (const cb of listeners) cb();
	}
	rebuildSnapshot();

	// throttle UI updates for the framesSampled counter (jumps update instantly)
	let uiDirty = false;
	function markDirty() {
		if (uiDirty) return;
		uiDirty = true;
		setTimeout(() => {
			uiDirty = false;
			rebuildSnapshot();
		}, 250);
	}

	// ---- write instrumentation ---------------------------------------------------

	function instrumentScrollWrites(el, onWrite) {
		// scrollTop: redefine on the INSTANCE, delegating to the prototype accessors.
		const protoDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
		Object.defineProperty(el, "scrollTop", {
			configurable: true,
			get() {
				return protoDescriptor.get.call(this);
			},
			set(value) {
				onWrite();
				protoDescriptor.set.call(this, value);
			},
		});
		for (const method of ["scrollBy", "scrollTo"]) {
			const original = Element.prototype[method];
			el[method] = function instrumented(...args) {
				onWrite();
				return original.apply(this, args);
			};
		}
	}

	function attachScroller(id, el) {
		const pane = panes.get(id);
		if (!el) {
			pane.scroller = null;
			pane.refEl = null;
			pane.lastRectTop = null;
			return;
		}
		if (pane.scroller === el) return; // already instrumented
		pane.scroller = el;
		pane.box = el.closest("[data-pane]");
		pane.refEl = null;
		pane.lastRectTop = null;
		instrumentScrollWrites(el, () => {
			pane.scrollWrites += 1;
			markDirty();
		});
	}

	function getScroller(id) {
		return panes.get(id).scroller;
	}

	// ---- per-frame pre-paint sampling ----------------------------------------------

	function samplePane(pane) {
		const scroller = pane.scroller;
		if (!scroller || !scroller.isConnected) return;

		// Reference row: keep tracking the same element while it stays mounted;
		// adopt the first rendered row otherwise (and skip that frame's delta).
		let ref = pane.refEl;
		const refWasValid = !!(ref && ref.isConnected && pane.lastRectTop !== null);
		if (!refWasValid) {
			ref = scroller.querySelector("[data-index]");
			pane.refEl = ref;
		}
		if (!ref) return;

		const rectTop = ref.getBoundingClientRect().top;
		const scrollTop = scroller.scrollTop;

		if (refWasValid) {
			pane.framesSampled += 1;
			// Content is visually stable iff it moved exactly opposite to the
			// scroll: residual = painted displacement of this frame.
			const residual = rectTop - pane.lastRectTop + (scrollTop - pane.lastScrollTop);
			if (armed && Math.abs(residual) > JUMP_THRESHOLD_PX) {
				pane.jumps += 1;
				if (Math.abs(residual) > pane.maxJumpPx) pane.maxJumpPx = Math.abs(residual);
				flash(pane);
				rebuildSnapshot();
			} else {
				markDirty();
			}
		}

		pane.lastRectTop = rectTop;
		pane.lastScrollTop = scrollTop;
	}

	function sampleAllPanes() {
		for (const pane of panes.values()) samplePane(pane);
	}

	// Sentinel machinery: resize a hidden 1px element every frame so a
	// ResizeObserver (created LAST, i.e. notified after the library's own
	// observers) can queue the pre-paint sampling microtask each frame.
	let sentinelEl = null;
	let sentinelObserver = null;
	let sentinelFlip = false;
	let rafId = 0;

	function frameLoop() {
		if (sentinelEl) sentinelEl.style.height = sentinelFlip ? "1px" : "2px";
		sentinelFlip = !sentinelFlip;
		rafId = requestAnimationFrame(frameLoop);
	}

	/**
	 * (Re)create the sentinel. MUST be called after the panes have mounted
	 * (fresh mounts create fresh library ResizeObservers, and observers are
	 * notified in creation order — ours has to be last to sample the final
	 * layout).
	 */
	function startSampling() {
		stopSampling();
		sentinelEl = document.createElement("div");
		sentinelEl.setAttribute("aria-hidden", "true");
		Object.assign(sentinelEl.style, {
			position: "fixed",
			left: "0",
			bottom: "0",
			width: "1px",
			height: "1px",
			opacity: "0",
			pointerEvents: "none",
		});
		document.body.appendChild(sentinelEl);
		sentinelObserver = new ResizeObserver(() => {
			// Microtask ⇒ runs after this frame's remaining observer callbacks and
			// any flushSync work they did, but before the frame is painted.
			queueMicrotask(sampleAllPanes);
		});
		sentinelObserver.observe(sentinelEl);
		rafId = requestAnimationFrame(frameLoop);
	}

	function stopSampling() {
		cancelAnimationFrame(rafId);
		sentinelObserver?.disconnect();
		sentinelEl?.remove();
		sentinelObserver = null;
		sentinelEl = null;
	}

	// ---- misc -------------------------------------------------------------------------

	function flash(pane) {
		if (!pane.box) return;
		pane.box.setAttribute("data-flash", "1");
		clearTimeout(pane.flashTimer);
		pane.flashTimer = setTimeout(() => pane.box.removeAttribute("data-flash"), FLASH_MS);
	}

	function setArmed(value) {
		armed = value;
	}

	function reset() {
		for (const pane of panes.values()) {
			pane.jumps = 0;
			pane.maxJumpPx = 0;
			pane.framesSampled = 0;
			pane.scrollWrites = 0;
			pane.refEl = null;
			pane.lastRectTop = null;
			pane.lastScrollTop = null;
			clearTimeout(pane.flashTimer);
			pane.box?.removeAttribute("data-flash");
		}
		rebuildSnapshot();
	}

	// useSyncExternalStore-compatible subscription
	function subscribe(cb) {
		listeners.add(cb);
		return () => listeners.delete(cb);
	}

	function getSnapshot() {
		return snapshot;
	}

	return {
		attachScroller,
		getScroller,
		subscribe,
		getSnapshot,
		reset,
		setArmed,
		startSampling,
		stopSampling,
	};
}
