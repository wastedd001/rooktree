#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    echo "Rooktree needs Node.js 20.19+ and npm. Install Node.js from https://nodejs.org/ and run this file again."
    read -r -p "Press Enter to close..."
    exit 1
fi

if ! node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major > 20 || (major === 20 && minor >= 19) ? 0 : 1)"; then
    echo "Rooktree needs Node.js 20.19 or newer. Your version is $(node --version)."
    read -r -p "Press Enter to close..."
    exit 1
fi

if [ ! -d node_modules ]; then
    echo "Installing Rooktree dependencies..."
    npm install
fi

if [ ! -f public/engine/stockfish-19-lite-single.js ]; then
    echo "Downloading the optional local Stockfish engine..."
    if ! npm run engine:download; then
        echo "Stockfish download failed. Rooktree will still start without the local engine."
    fi
fi

echo "Starting Rooktree at http://127.0.0.1:5173"
npm run dev -- --host 127.0.0.1 &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT INT TERM
sleep 1
open "http://127.0.0.1:5173" || true
wait "$SERVER_PID"
