// Must run before react-virtuoso mounts — see flushTimingProbe.js.
import "./flushTimingProbe.js";

import { createRoot } from "react-dom/client";

import App from "./App.jsx";

// Deliberately NOT wrapped in <StrictMode>: strict-mode double mounting would
// re-instrument the scrollers and add nondeterministic noise to the
// paint-truth counters. The repro must stay boring and deterministic.
createRoot(document.getElementById("root")).render(<App />);
