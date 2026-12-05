#!/usr/bin/env bash
set -euo pipefail
cd /home/alan/solartwin/video
export PYTHONPATH=/home/alan/solartwin/web/.test-deps
MUSIC_PYTHON=${MUSIC_PYTHON:-/home/asus/miniconda3/bin/python}
CAPTURE_DIR=${CAPTURE_DIR:-captures-final}
FALLBACK_DIR=${FALLBACK_DIR:-$CAPTURE_DIR}
if ! curl -sf http://127.0.0.1:8765/web/ >/dev/null; then
  python3 -m http.server 8765 --directory /home/alan/solartwin >server.log 2>&1 &
  sleep 2
fi
if [[ ${1:-} == --capture ]]; then
  python3 capture.py --part main --cinematic --out "$CAPTURE_DIR" & main=$!
  python3 capture.py --part gs --cinematic --quick --out "$CAPTURE_DIR" & gs=$!
  wait "$main"; wait "$gs"
fi
[[ -s soundtrack.wav ]] || "$MUSIC_PYTHON" music.py
python3 render.py --captures "$CAPTURE_DIR" --fallback "$FALLBACK_DIR" --output solartwin_demo.mp4
./finish.sh
