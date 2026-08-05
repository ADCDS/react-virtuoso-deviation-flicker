# vendor/react-virtuoso-main-e1186cd.tgz

Built from source at [petyosi/react-virtuoso](https://github.com/petyosi/react-virtuoso)
`main`, commit [`e1186cd`](https://github.com/petyosi/react-virtuoso/commit/e1186cdd865e2eb781669a0d76a468dcb2d16552)
("Version Packages (#1481)") — the tip of `main` as of 2026-08-05, which is
the same commit `packages/react-virtuoso/package.json` reports as `4.18.11`
(i.e. `main` and the published `4.18.11` are identical; nothing newer is
merged). Includes [#1388](https://github.com/petyosi/react-virtuoso/pull/1388)
(the `useSyncExternalStore` bridge fix for React 19), unpatched otherwise.

Rebuild from scratch:

```bash
git clone --depth 1 https://github.com/petyosi/react-virtuoso.git
cd react-virtuoso
pnpm install --filter react-virtuoso... --frozen-lockfile
pnpm --filter react-virtuoso build
cd packages/react-virtuoso
npm pack --pack-destination /path/to/this/vendor/dir
```
