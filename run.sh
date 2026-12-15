#!/bin/sh
# Boolean Algebra Workbench: set up (first run only) and start the app.
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  echo "Creating virtual environment (Python 3.12)…"
  uv venv --python 3.12 .venv || python3.12 -m venv .venv || exit 1
  # PyEDA's bundled Espresso C code trips a newer clang check; relax it.
  CFLAGS="-Wno-error=incompatible-function-pointer-types -Wno-incompatible-function-pointer-types" \
    uv pip install --python .venv/bin/python -r requirements.txt \
    || CFLAGS="-Wno-incompatible-function-pointer-types" .venv/bin/pip install -r requirements.txt || exit 1
fi
PORT="${PORT:-5050}"
( sleep 1.5; open "http://127.0.0.1:$PORT" 2>/dev/null ) &
exec .venv/bin/python app.py
