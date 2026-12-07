# Suika in TexLite AI

The embedded SVG editor is based on [Suika at d32f201](https://github.com/F-star/suika/commit/d32f201f8caa3f50891bba56aae553fe43c7a916). The local source adds the TexLite SVG import/save bridge and adjusts SVG parsing and export. This subtree contains the standalone editor and the workspace packages needed to build it; it does not include the upstream multiplayer service.

With Node.js 24 or newer and pnpm 12 installed, run these commands from this directory:

```bash
pnpm install --frozen-lockfile --filter '@suika/suika...'
pnpm -r --filter '@suika/suika...' run build
```

The output is in `apps/suika/build/`. The reviewed, ready-to-serve build is included at `src/client/public/suika/` in the repository root. When updating it, replace the old editor assets with this directory's build output, retain or update the accompanying license notices, then rebuild TexLite AI. The adjacent [MIT license](LICENSE) and [PathKit license](packages/pathkit/LICENSE) apply to their respective components.
