## Architecture Upgrade
- Migrated backend from TanStack Start / Node.js SSR to a single-binary **MoonBit 1.0 Native** HTTP server (`src/backend/`) with SQLite3, OpenSSL `EVP_PBE_scrypt` (byte-for-byte compatible with legacy Node.js `crypto.scryptSync` view-password hashes), and `gcr.io/distroless/cc-debian12` minimal runtime image
- Migrated frontend to a pure **React 19 + Vite + Tailwind CSS v4 SPA** (`src/frontend/`) with build-time Brotli (`.br`) and Gzip (`.gz`) pre-compression
- Dramatically reduced Docker image size (< 40 MB vs 209 MB) and resident memory (< 8 MB vs 40.2 MB) while preserving 100% API, SQLite schema, backup/restore, and UI compatibility

## Security & Reliability
- Enforced strict HTTP `401 Unauthorized` on all business `/api/*` endpoints when no valid DooTask Bearer token is present (excluding public `/api/ping`, `/healthz`, `/api/me`, and short-lived random-token download links `/api/downloads/:id`)
- Added `/healthz` health check endpoint and strict static cache headers (`no-cache` for HTML, `immutable` for `/assets/*`, `404` + `no-store` for missing static assets)
