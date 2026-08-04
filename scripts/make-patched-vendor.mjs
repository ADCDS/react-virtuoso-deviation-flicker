#!/usr/bin/env node
/**
 * Copies node_modules/react-virtuoso/dist/index.mjs into
 * src/vendor/virtuoso-patched.mjs, applying EXACTLY the one-line fix under
 * test. In the minified `_e` helper (the useSizeWithElRef hook that owns the
 * measurement ResizeObserver):
 *
 *     n ? l() : requestAnimationFrame(l);
 *  →  n ? ao.flushSync(l) : requestAnimationFrame(l);
 *
 * where `n` is the `skipAnimationFrameInResizeObserver` prop, `l` runs the
 * size measurement + state dispatch, and `ao` is the react-dom default import
 * that already exists on line 3 of the bundle (the pristine library already
 * uses `ao.flushSync` for scroll events — this fix applies the same treatment
 * to the ResizeObserver measurement path).
 *
 * The script fails loudly if the pattern is not found exactly once, which
 * guards against react-virtuoso version drift: this repro is pinned to 4.18.4.
 *
 * Wired as the npm `postinstall` script. The generated file is also committed
 * so the repro works even when postinstall does not run.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(projectRoot, "node_modules/react-virtuoso/dist/index.mjs");
const outPath = path.join(projectRoot, "src/vendor/virtuoso-patched.mjs");

// Hunk 1 — flushSync in the ResizeObserver measurement path (scheduling bug).
const NEEDLE = "n ? l() : requestAnimationFrame(l);";
const REPLACEMENT = "n ? ao.flushSync(l) : requestAnimationFrame(l);";

// Hunk 2 — widen the iOS-only gate on deviation-based scroll compensation to
// every touch device: programmatic scrollBy compensation during an ACTIVE
// touch drag gets stomped by the compositor on Android too (verified on-device
// with a write ledger: scrollBy(+125) reverted by the next touch frame), so
// touch devices need the layout-based deviation path, not just iOS.
const NEEDLE2 = "const Xo = Xn(() => /iP(ad|od|hone)/i.test(navigator.userAgent) && /WebKit/i.test(navigator.userAgent)), Jo = j(";
const REPLACEMENT2 = "const Xo = Xn(() => /iP(ad|od|hone)/i.test(navigator.userAgent) && /WebKit/i.test(navigator.userAgent) || navigator.maxTouchPoints > 0), Jo = j(";

const code = readFileSync(sourcePath, "utf8");

const occurrences = code.split(NEEDLE).length - 1;
if (occurrences !== 1) {
	console.error(
		`make-patched-vendor: expected exactly 1 occurrence of ${JSON.stringify(NEEDLE)} ` +
			`in ${sourcePath}, found ${occurrences}.\n` +
			"react-virtuoso version drift? This repro is pinned to react-virtuoso@4.18.4.",
	);
	process.exit(1);
}
const occurrences2 = code.split(NEEDLE2).length - 1;
if (occurrences2 !== 1) {
	console.error(
		`make-patched-vendor: expected exactly 1 occurrence of the Xo iOS-gate line, found ${occurrences2}.\n` +
			"react-virtuoso version drift? This repro is pinned to react-virtuoso@4.18.4.",
	);
	process.exit(1);
}

// Sanity check: the replacement relies on the react-dom default import `ao`
// that the pristine bundle already declares (it uses ao.flushSync for scroll
// events). If the local name ever changes, fail instead of emitting a broken file.
if (!/^import ao from ["']react-dom["'];?$/m.test(code)) {
	console.error(
		`make-patched-vendor: ${sourcePath} no longer contains 'import ao from "react-dom"'. ` +
			"The minified local name changed — update NEEDLE/REPLACEMENT for this exact version.",
	);
	process.exit(1);
}

mkdirSync(path.dirname(outPath), { recursive: true });
writeFileSync(outPath, code.replace(NEEDLE, REPLACEMENT).replace(NEEDLE2, REPLACEMENT2));
console.log(`make-patched-vendor: wrote ${path.relative(projectRoot, outPath)} (exactly 2 lines changed)`);
