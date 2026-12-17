"""Tests for _post_ollama_chat's Ollama → OpenAI translation.

The lab keeps building Ollama-shaped request bodies at the call sites for
readability. The wire shape is converted exactly once, inside
_post_ollama_chat, so the rest of the pipeline never has to know whether
it's talking to Ollama or to a bundled llama-server sidecar.

These tests validate the translation by spinning up a tiny mock HTTP server
that imitates llama.cpp's llama-server /v1/chat/completions endpoint, then
asserting both the request shape we send and the response we extract.
"""

from __future__ import annotations

import json
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

# pipeline.py lives at electron/creative-analysis/lab/src/gemma_video_lab/.
# Add the lab/src directory to sys.path so we can import it without an
# editable-install dance.
ROOT = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(ROOT))

from gemma_video_lab.pipeline import (  # noqa: E402
    ModelBackend,
    _ollama_body_to_openai_chat,
    _post_ollama_chat,
)


class _MockHandler(BaseHTTPRequestHandler):
    captured = None
    response_payload = None

    def do_POST(self):  # noqa: N802 (BaseHTTPRequestHandler API)
        length = int(self.headers.get("content-length") or 0)
        body = self.rfile.read(length).decode("utf-8") if length else ""
        try:
            parsed = json.loads(body) if body else None
        except json.JSONDecodeError:
            parsed = None
        _MockHandler.captured = {"path": self.path, "body": parsed, "raw": body}

        out = json.dumps(_MockHandler.response_payload or {}).encode("utf-8")
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *_args):  # silence the default stderr spam
        pass


def _start_mock_server() -> tuple[HTTPServer, str]:
    server = HTTPServer(("127.0.0.1", 0), _MockHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}"


def _make_backend(url: str) -> ModelBackend:
    return ModelBackend(
        provider="ollama",
        vision_model="gemma-4-E4B-it",
        ollama_url=url,
        temperature=0.0,
        seed=42,
        num_ctx=0,
        timeout_sec=10,
    )


class TestOllamaBodyToOpenAi(unittest.TestCase):
    def test_text_only_message_collapses_to_a_string_content(self):
        out = _ollama_body_to_openai_chat({
            "model": "gemma-4-E4B-it",
            "stream": False,
            "format": "json",
            "options": {"temperature": 0.2, "seed": 7},
            "messages": [{"role": "user", "content": "hello"}],
        })
        self.assertEqual(out["stream"], False)
        self.assertEqual(out["temperature"], 0.2)
        self.assertEqual(out["seed"], 7)
        self.assertEqual(out["response_format"], {"type": "json_object"})
        self.assertEqual(out["messages"], [{"role": "user", "content": "hello"}])
        self.assertNotIn("model", out)
        self.assertNotIn("options", out)
        self.assertNotIn("format", out)

    def test_drops_num_ctx_per_request(self):
        out = _ollama_body_to_openai_chat({
            "options": {"temperature": 0.0, "seed": 42, "num_ctx": 8192},
            "messages": [{"role": "user", "content": "x"}],
        })
        self.assertNotIn("num_ctx", out.get("options", {}))
        # And it doesn't leak elsewhere either.
        flattened = json.dumps(out)
        self.assertNotIn("num_ctx", flattened)

    def test_single_image_becomes_one_image_url_content_part_with_data_uri(self):
        out = _ollama_body_to_openai_chat({
            "options": {"temperature": 0.0, "seed": 42},
            "messages": [{"role": "user", "content": "describe", "images": ["AAAA"]}],
        })
        msg = out["messages"][0]
        self.assertEqual(msg["role"], "user")
        self.assertEqual(len(msg["content"]), 2)
        self.assertEqual(msg["content"][0], {"type": "text", "text": "describe"})
        self.assertEqual(msg["content"][1]["type"], "image_url")
        self.assertEqual(msg["content"][1]["image_url"]["url"], "data:image/jpeg;base64,AAAA")

    def test_batch_images_produce_multiple_image_url_blocks_in_order(self):
        out = _ollama_body_to_openai_chat({
            "options": {"temperature": 0.0, "seed": 42},
            "messages": [{
                "role": "user",
                "content": "describe each",
                "images": ["AAAA", "BBBB", "CCCC"],
            }],
        })
        parts = out["messages"][0]["content"]
        self.assertEqual(len(parts), 4)  # 1 text + 3 image_url
        self.assertEqual(parts[0]["type"], "text")
        for i, b in enumerate(["AAAA", "BBBB", "CCCC"]):
            self.assertEqual(parts[i + 1]["type"], "image_url")
            self.assertEqual(parts[i + 1]["image_url"]["url"], f"data:image/jpeg;base64,{b}")

    def test_image_only_message_omits_the_text_part(self):
        out = _ollama_body_to_openai_chat({
            "messages": [{"role": "user", "content": "", "images": ["AAAA"]}],
        })
        parts = out["messages"][0]["content"]
        self.assertEqual(len(parts), 1)
        self.assertEqual(parts[0]["type"], "image_url")


class TestPostOllamaChat(unittest.TestCase):
    def setUp(self):
        _MockHandler.captured = None
        _MockHandler.response_payload = None
        self.server, self.url = _start_mock_server()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def test_posts_to_v1_chat_completions_with_translated_body(self):
        _MockHandler.response_payload = {
            "choices": [{
                "index": 0,
                "message": {"role": "assistant", "content": '{"description":"a cat"}'},
                "finish_reason": "stop",
            }],
        }
        backend = _make_backend(self.url)
        body = {
            "model": "gemma-4-E4B-it",
            "stream": False,
            "format": "json",
            "options": {"temperature": 0.0, "seed": 42},
            "messages": [{"role": "user", "content": "describe", "images": ["IMG1"]}],
        }
        text, call_log = _post_ollama_chat(backend, body, stage="vision-frame")

        self.assertEqual(_MockHandler.captured["path"], "/v1/chat/completions")
        sent = _MockHandler.captured["body"]
        self.assertEqual(sent["temperature"], 0.0)
        self.assertEqual(sent["seed"], 42)
        self.assertEqual(sent["response_format"], {"type": "json_object"})
        self.assertEqual(sent["stream"], False)
        # Image got the data URI prefix.
        first_msg = sent["messages"][0]
        self.assertEqual(first_msg["content"][0], {"type": "text", "text": "describe"})
        self.assertEqual(
            first_msg["content"][1]["image_url"]["url"],
            "data:image/jpeg;base64,IMG1",
        )
        # Response unwrap matches the old Ollama contract: caller still gets
        # the assistant's content as a plain string.
        self.assertEqual(text, '{"description":"a cat"}')
        self.assertTrue(call_log.ok)
        self.assertGreater(call_log.response_bytes, 0)

    def test_returns_empty_object_on_network_error(self):
        bad = _make_backend("http://127.0.0.1:1")  # nothing listens on port 1
        text, call_log = _post_ollama_chat(
            bad,
            {"messages": [{"role": "user", "content": "x"}]},
            stage="text-fusion",
        )
        self.assertEqual(text, "{}")
        self.assertFalse(call_log.ok)
        self.assertIsNotNone(call_log.error)

    def test_logs_canary_when_finish_reason_is_not_stop(self):
        _MockHandler.response_payload = {
            "choices": [{
                "index": 0,
                "message": {"role": "assistant", "content": "{"},  # truncated
                "finish_reason": "length",
            }],
        }
        backend = _make_backend(self.url)
        # Capture stderr to confirm the canary fired.
        from io import StringIO
        old_stderr = sys.stderr
        try:
            sys.stderr = StringIO()
            text, _ = _post_ollama_chat(
                backend,
                {
                    "options": {"temperature": 0.0, "seed": 42},
                    "messages": [{"role": "user", "content": "x"}],
                },
                stage="vision-frame",
            )
            captured_stderr = sys.stderr.getvalue()
        finally:
            sys.stderr = old_stderr
        self.assertIn("finish_reason='length'", captured_stderr)
        self.assertIn("vision-frame", captured_stderr)
        # The (truncated) content still flows through — schema-repair loop will see it.
        self.assertEqual(text, "{")

    def test_clean_stop_does_not_emit_canary(self):
        _MockHandler.response_payload = {
            "choices": [{
                "index": 0,
                "message": {"role": "assistant", "content": "{}"},
                "finish_reason": "stop",
            }],
        }
        backend = _make_backend(self.url)
        from io import StringIO
        old_stderr = sys.stderr
        try:
            sys.stderr = StringIO()
            _post_ollama_chat(
                backend,
                {"messages": [{"role": "user", "content": "x"}]},
                stage="vision-frame",
            )
            captured_stderr = sys.stderr.getvalue()
        finally:
            sys.stderr = old_stderr
        self.assertNotIn("finish_reason", captured_stderr)


if __name__ == "__main__":
    unittest.main()
