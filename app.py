"""Boolean Algebra Workbench: a Flask web app on top of PyEDA."""

import os
import traceback

from flask import Flask, jsonify, request, send_from_directory

import boolcore

HERE = os.path.dirname(os.path.abspath(__file__))
app = Flask(__name__, static_folder=os.path.join(HERE, 'static'), static_url_path='/static')


@app.get('/')
def index():
    return send_from_directory(app.static_folder, 'index.html')


def _run(fn):
    try:
        return jsonify({'ok': True, 'result': fn(request.get_json(force=True) or {})})
    except boolcore.BoolError as exc:
        return jsonify({'ok': False, 'error': str(exc)}), 400
    except Exception as exc:  # keep the UI alive and show the problem
        traceback.print_exc()
        return jsonify({'ok': False, 'error': f'{type(exc).__name__}: {exc}'}), 500


@app.post('/api/analyze')
def api_analyze():
    return _run(boolcore.analyze)


@app.post('/api/equiv')
def api_equiv():
    return _run(boolcore.equivalence)


if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5050))
    print(f'Boolean Algebra Workbench running at http://127.0.0.1:{port}')
    app.run(host='127.0.0.1', port=port, debug=False)
