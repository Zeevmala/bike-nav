#!/usr/bin/env bash
# The gate. The factory runs the default branch's copy of this file after every
# build, on a runner with a read-only token. Exit non-zero to fail the run.
# Mirrors the first step of .github/workflows/ci.yml: npm run verify.
# Not here: build:tiles, build:overlay and qa:smoke (docker, network and headless
# Chromium; they stay in ci.yml), and the routing gates (they stay in routing.yml).
set -euo pipefail
export CI=true

npm run verify   # eslint, vitest (incl. the overlay schema check), tsc -b && vite build
