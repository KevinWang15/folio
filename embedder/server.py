#!/usr/bin/env python3
"""Air-gapped OpenAI-compatible /v1/embeddings server backed by ONNX Runtime on CPU.

Optimized for cross-language semantic retrieval (e.g. bge-m3-int8 across Chinese, English,
Japanese, and 100+ languages) with single-threaded serialized inference so CPU and RAM stay flat.
"""

from __future__ import annotations

import json
import os
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

ort.disable_telemetry_events()
ort.set_default_logger_severity(3)

HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8080"))
MODEL_DIR = Path(os.environ.get("MODEL_DIR", "/models"))
MODEL_FILE = os.environ.get("MODEL_FILE", "model_int8.onnx")
MODEL_NAME = os.environ.get("MODEL_NAME", "bge-m3-int8")
POOLING = os.environ.get("POOLING", "cls").strip().lower()
MAX_LENGTH = int(os.environ.get("MAX_LENGTH", "512"))
ORT_THREADS = max(1, int(os.environ.get("ORT_THREADS", "1")))
MAX_BODY_BYTES = int(os.environ.get("MAX_BODY_BYTES", str(2 * 1024 * 1024)))
MAX_INPUTS = int(os.environ.get("MAX_INPUTS", "64"))


def load_model() -> tuple[Tokenizer, ort.InferenceSession, set[str], int]:
    if POOLING not in ("cls", "mean"):
        raise ValueError(f"Unsupported POOLING={POOLING!r}; expected 'cls' or 'mean'")
    onnx_path = MODEL_DIR / MODEL_FILE
    tok_path = MODEL_DIR / "tokenizer.json"
    if not onnx_path.is_file():
        raise FileNotFoundError(f"ONNX model not found: {onnx_path}")
    if not tok_path.is_file():
        raise FileNotFoundError(f"Tokenizer not found: {tok_path}")

    t0 = time.perf_counter()
    tokenizer = Tokenizer.from_file(str(tok_path))
    tokenizer.enable_truncation(max_length=MAX_LENGTH)
    tokenizer.no_padding()

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = ORT_THREADS
    opts.inter_op_num_threads = 1
    opts.enable_cpu_mem_arena = False
    opts.enable_mem_pattern = False
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC

    session = ort.InferenceSession(str(onnx_path), sess_options=opts, providers=["CPUExecutionProvider"])
    input_names = {inp.name for inp in session.get_inputs()}

    probe = _embed_single(tokenizer, session, input_names, "init")
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    print(
        json.dumps(
            {
                "event": "embedder_ready",
                "model": MODEL_NAME,
                "pooling": POOLING,
                "dimensions": len(probe),
                "threads": ORT_THREADS,
                "load_ms": round(elapsed_ms, 1),
            }
        ),
        flush=True,
    )
    return tokenizer, session, input_names, len(probe)


def _embed_single(
    tokenizer: Tokenizer,
    session: ort.InferenceSession,
    input_names: set[str],
    text: str,
) -> list[float]:
    enc = tokenizer.encode(text)
    ids = np.array([enc.ids], dtype=np.int64)
    mask = np.array([enc.attention_mask], dtype=np.int64)
    feed: dict[str, np.ndarray] = {"input_ids": ids, "attention_mask": mask}
    if "token_type_ids" in input_names:
        feed["token_type_ids"] = np.zeros_like(ids, dtype=np.int64)

    out = session.run(None, feed)[0]
    if out.ndim == 2:
        vec = out[0]
    elif POOLING == "mean":
        vec = out[0].mean(axis=0)
    else:
        vec = out[0, 0, :]

    norm = float(np.linalg.norm(vec))
    if norm > 1e-12:
        vec = vec / norm
    return vec.astype(np.float32).tolist()


def main() -> None:
    tokenizer, session, input_names, dimensions = load_model()
    infer_lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: object) -> None:
            return

        def _send_json(self, status: int, payload: dict[str, object]) -> None:
            body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            if self.path == "/health":
                self._send_json(200, {"status": "ok", "model": MODEL_NAME, "dimensions": dimensions})
                return
            self._send_json(404, {"error": {"message": "Not found"}})

        def do_POST(self) -> None:
            if self.path != "/v1/embeddings":
                self._send_json(404, {"error": {"message": "Not found"}})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._send_json(400, {"error": {"message": "Invalid Content-Length"}})
                return
            if length <= 0 or length > MAX_BODY_BYTES:
                self._send_json(413, {"error": {"message": "Request body size out of bounds"}})
                return
            raw = self.rfile.read(length)
            if len(raw) != length:
                self._send_json(400, {"error": {"message": "Truncated request body"}})
                return
            try:
                body = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json(400, {"error": {"message": "Invalid JSON body"}})
                return
            raw_input = body.get("input") if isinstance(body, dict) else None
            if isinstance(raw_input, str):
                inputs = [raw_input]
            elif isinstance(raw_input, list) and all(isinstance(item, str) for item in raw_input):
                inputs = raw_input
            else:
                self._send_json(400, {"error": {"message": "Field input must be a string or list of strings"}})
                return
            if len(inputs) == 0 or len(inputs) > MAX_INPUTS:
                self._send_json(400, {"error": {"message": f"Input count must be between 1 and {MAX_INPUTS}"}})
                return

            with infer_lock:
                vectors = [_embed_single(tokenizer, session, input_names, text) for text in inputs]

            self._send_json(
                200,
                {
                    "object": "list",
                    "model": MODEL_NAME,
                    "data": [{"object": "embedding", "index": idx, "embedding": vec} for idx, vec in enumerate(vectors)],
                },
            )

    server = ThreadingHTTPServer((HOST, PORT), Handler)

    def handle_signal(signum: int, _frame: object) -> None:
        print(json.dumps({"event": "embedder_shutdown", "signal": signum}), flush=True)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"event": "embedder_error", "error": str(exc)}), file=sys.stderr, flush=True)
        raise
