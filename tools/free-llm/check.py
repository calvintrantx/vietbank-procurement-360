#!/usr/bin/env python3
"""Test kết nối Free LLM API (Llama 3.3 70B, Qwen3 32B). Chỉ dùng thư viện chuẩn.

  python3 tools/free-llm/check.py            # test mọi provider đã có key
  python3 tools/free-llm/check.py --dry-run  # chỉ in kế hoạch, không gọi mạng

Exit code: 0 = mọi provider có key đều PASS; 1 = có FAIL; 2 = chưa có key nào.
"""
import json, os, sys, time, urllib.request, urllib.error
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load_env(path):
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            k, sep, v = line.strip().partition("=")
            if sep and not k.startswith("#") and v.strip():
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def call(url, key, body=None, timeout=60):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def check(base, key, model):
    try:  # /models: xác nhận model ID còn tồn tại (một số provider không hỗ trợ -> bỏ qua)
        ids = {m.get("id") for m in call(f"{base}/models", key).get("data", [])}
        listed = "yes" if model in ids else "no"
    except Exception:
        listed = "n/a"
    t = time.time()
    try:
        r = call(f"{base}/chat/completions", key, {
            "model": model, "max_tokens": 16, "temperature": 0,
            "messages": [{"role": "user", "content": "Reply with exactly: OK"}]})
        text = (r["choices"][0]["message"].get("content") or "").strip()
        return "PASS", listed, f"{time.time() - t:.1f}s reply={text[:30]!r}"
    except urllib.error.HTTPError as e:
        return "FAIL", listed, f"HTTP {e.code}: {e.read()[:160].decode(errors='replace')}"
    except Exception as e:
        return "FAIL", listed, f"{type(e).__name__}: {e}"


def main():
    load_env(HERE / ".env")
    cfg = json.loads((HERE / "providers.json").read_text(encoding="utf-8"))["providers"]
    dry = "--dry-run" in sys.argv
    rows, tested = [], 0
    for name, p in cfg.items():
        key = os.environ.get(p["key_env"], "")
        base = os.environ.get(f"{name.upper()}_BASE_URL", p["base_url"]).rstrip("/")
        for alias, model in p["models"].items():
            if not key:
                rows.append((name, alias, model, "SKIP", "-", f"chưa có {p['key_env']}"))
            elif dry:
                rows.append((name, alias, model, "PLAN", "-", base))
            else:
                tested += 1
                rows.append((name, alias, model, *check(base, key, model)))
    print(f"{'provider':<12}{'alias':<15}{'model':<38}{'result':<7}{'listed':<7}detail")
    for r in rows:
        print(f"{r[0]:<12}{r[1]:<15}{r[2]:<38}{r[3]:<7}{r[4]:<7}{r[5]}")
    if any(r[3] == "FAIL" for r in rows):
        return 1
    return 0 if (tested or dry) else 2


if __name__ == "__main__":
    sys.exit(main())
