import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// GitHub Pages project sites are served from /<repo-name>/, so assets must be
// requested with that prefix in production. Local dev keeps the root path.
export default defineConfig(({ command }) => ({
	base: command === "build" ? "/react-virtuoso-deviation-flicker/" : "/",
	plugins: [react()],
}));
