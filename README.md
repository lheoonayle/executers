# CoderX BACKEND_MACHINE (Executor + Coordinator)

This service can run in 3 modes:

- `EXECUTOR_MODE=both` (default): main CoderX backend + local execution
- `EXECUTOR_MODE=coordinator`: main backend only (no public executor-node job API mounted)
- `EXECUTOR_MODE=executor`: **executor node only** (no MongoDB required) — deploy many copies of this

## What this is
- Main backend for CoderX (auth/projects/files/templates/executions/admin) in coordinator/both mode
- Independent execution node in executor mode
- Real process execution via local toolchains (`spawn`, arg arrays; no shell-string command injection for normal runs)
- Remote executor dispatch support (coordinator -> executor node)

## No-API-key mode (your requested setup)
- Executor nodes can run with **no API key** (`EXECUTOR_AUTH_REQUIRED=false`, no secret set).
- Coordinator admin panel can register executor URL with empty API key.
- For safety on public internet, set `EXECUTOR_SECRET` and `EXECUTOR_AUTH_REQUIRED=true` when possible.

## Render deployment (recommended)
Deploy the same repo/folder as multiple Render Web Services.

### 1) Main Coordinator (1 service)
- Root/dir: `BACKEND_MACHINE`
- Env:
  - `EXECUTOR_MODE=coordinator` (or `both`)
  - `MONGODB_URI=...`
  - `MONGODB_DB=coderx`
  - `SESSION_SECRET=...`
  - `APP_BASE_URL=https://your-frontend`
  - `BACKEND_PUBLIC_URL=https://your-coordinator`
  - `ALLOWED_ORIGINS=https://your-frontend`

### 2) Executor Nodes (many services)
- Root/dir: `BACKEND_MACHINE`
- Docker deploy recommended (for multi-language toolchains)
- Env:
  - `EXECUTOR_MODE=executor`
  - `EXECUTOR_ID=render-exec-1`
  - `EXECUTOR_NAME=Render Executor 1`
  - `EXECUTOR_AUTH_REQUIRED=false` (no API key mode)
  - `EXECUTOR_SECRET=` (empty for no-auth)
  - `PORT` provided by Render

Then in CoderX Admin > Executors, register:
- Name: `Render Executor 1`
- Base URL: `https://your-executor-node.onrender.com`
- API key: leave blank

## Executor Node API (used by coordinator)
- `GET /health`
- `GET /capabilities`
- `POST /api/executions` (accepts `jobId`, `files`, `plan`)
- `GET /api/executions/:jobId`
- `GET /api/executions/:jobId/output?afterSeq=...`
- `POST /api/executions/:jobId/cancel`
- `WS /ws/executions/:jobId`

## Language/toolchain support (real, machine-dependent)
Supported only when binaries are installed on that executor machine/image.
- Node.js / npm / npx
- Python (python/python3)
- Java (`java`, `javac`)
- C/C++ (`gcc`, `g++`, `make`, `cmake`)
- Go
- Rust (`rustc`/`cargo`)
- PHP / Composer
- Ruby / Bundler
- Bash/sh
- Static web files

Use `GET /capabilities` to see what a deployed node actually supports.

## Docker image
`BACKEND_MACHINE/Dockerfile` installs common toolchains (Node/Python/Java/GCC/G++/Go/Rust/PHP/Ruby/bash/git).  
Actual availability still depends on build/runtime environment.

## Important limits (honest)
- Render free instances have CPU/RAM/sleep/ephemeral filesystem limits.
- "All languages" means "all languages installed on that machine image".
- Vite/React/Next dev servers are process-based; preview/public port exposure depends on host/network setup.
- No fake sandbox claim: this is a controlled execution service, not a full secure multi-tenant microVM platform.
