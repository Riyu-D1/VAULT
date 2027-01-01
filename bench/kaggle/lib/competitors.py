"""Python competitor adapters for the Engram Kaggle benchmarks.

Each adapter gets a uniform interface:
    ingest_lme(item) / ingest_locomo(conv)  — build the system's memory
    context(question, budget_tokens)        — → context string (+n_items)
Then the shared runner below answers + judges through the same local
OpenAI-compatible endpoint the TS systems use, and appends the same Rec
JSONL schema (qid, type, correct, f1, ctxTokens, promptTokens, ...).

Adapters are best-effort: if the package can't be installed/run on Kaggle
(e.g. graphiti needs a graph DB server), the run is recorded as SKIPPED in
results/<dataset>_<system>.skipped.txt — never silently faked.
"""

import json
import re
import time
import urllib.request
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, as_completed, wait
from datetime import datetime
from pathlib import Path
import threading

from nbcommon import (
    DATA_DIR, EMBED_BASE_URL, EMBED_MODEL, LLM_BASE_URL, LLM_MODEL,
    RESULTS_DIR, done_qids, gpu_info, secret,
)

def render_source_turn(turn: dict) -> str:
    ref = turn.get("source_ref")
    label = turn["role"]
    return f"**{label}** ({ref}): {turn['content']}" if ref else f"{label}: {turn['content']}"


# ---------------- shared LLM + scoring ----------------

try:
    import tiktoken
    _enc = tiktoken.get_encoding("cl100k_base")
    def tok(t: str) -> int:
        return len(_enc.encode(t, allowed_special="all"))
except Exception:
    def tok(t: str) -> int:  # rough fallback
        return max(1, len(t) // 4)


def chat(prompt: str, model: str = LLM_MODEL, max_tokens: int = 1024) -> tuple[str, int]:
    if __import__("os").environ.get("BENCH_MOCK_LLM") == "1":
        m = re.search(r"(?:History Chats:|Context:)\s*\n+([\s\S]*?)\n\n", prompt)
        return (m.group(1)[:160] if m else "mock answer"), tok(prompt)
    body = json.dumps({
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0, "max_tokens": max_tokens, "seed": 0,
    }).encode()
    req = urllib.request.Request(f"{LLM_BASE_URL}/chat/completions", data=body,
                                 headers={"Content-Type": "application/json"})
    key = secret("OPENAI_API_KEY") or __import__("os").environ.get("BENCH_LLM_API_KEY", "")
    if key:
        req.add_header("Authorization", f"Bearer {key}")
    j = json.loads(urllib.request.urlopen(req, timeout=600).read())
    return j["choices"][0]["message"]["content"].strip(), j.get("usage", {}).get("prompt_tokens", tok(prompt))


def f1(pred: str, ref: str) -> float:
    norm = lambda s: [w for w in re.sub(r"[^\w\s]", " ", s.lower()).split() if w]
    p, r = norm(pred), norm(ref)
    if not p or not r:
        return 0.0
    from collections import Counter
    rc = Counter(r)
    common = sum(1 for t in p if rc.get(t, 0) > 0 and not rc.update({t: rc[t] - 1}))
    if not common:
        return 0.0
    pr, re_ = common / len(p), common / len(r)
    return 2 * pr * re_ / (pr + re_)


def lme_judge_prompt(task: str, question: str, answer: str, response: str, abstention: bool) -> str:
    """Official LongMemEval judge prompts, mirroring bench/lib/judge.ts."""
    if abstention:
        return (
            "I will give you an unanswerable question, an explanation, and a response from a model. "
            "Please answer yes if the model correctly identifies the question as unanswerable. "
            "The model could say that the information is incomplete, or some other information is given "
            "but the asked information is not.\n\n"
            f"Question: {question}\n\nExplanation: {answer}\n\nModel Response: {response}\n\n"
            "Does the model correctly identify the question as unanswerable? Answer yes or no only."
        )
    if task == "temporal-reasoning":
        return (
            "I will give you a question, a correct answer, and a response from a model. "
            "Please answer yes if the response contains the correct answer. Otherwise, answer no. "
            "If the response is equivalent to the correct answer or contains all the intermediate "
            "steps to get the correct answer, you should also answer yes. If the response only "
            "contains a subset of the information required by the answer, answer no. In addition, "
            "do not penalize off-by-one errors for the number of days. If the question asks for the "
            "number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting "
            "19 days when the answer is 18), the model's response is still correct. \n\n"
            f"Question: {question}\n\nCorrect Answer: {answer}\n\nModel Response: {response}\n\n"
            "Is the model response correct? Answer yes or no only."
        )
    if task == "knowledge-update":
        return (
            "I will give you a question, a correct answer, and a response from a model. "
            "Please answer yes if the response contains the correct answer. Otherwise, answer no. "
            "If the response contains some previous information along with an updated answer, "
            "the response should be considered as correct as long as the updated answer is the required answer.\n\n"
            f"Question: {question}\n\nCorrect Answer: {answer}\n\nModel Response: {response}\n\n"
            "Is the model response correct? Answer yes or no only."
        )
    if task == "single-session-preference":
        return (
            "I will give you a question, a rubric for desired personalized response, and a response from a model. "
            "Please answer yes if the response satisfies the desired response. Otherwise, answer no. "
            "The model does not need to reflect all the points in the rubric. The response is correct as long "
            "as it recalls and utilizes the user's personal information correctly.\n\n"
            f"Question: {question}\n\nRubric: {answer}\n\nModel Response: {response}\n\n"
            "Is the model response correct? Answer yes or no only."
        )
    return (
        "I will give you a question, a correct answer, and a response from a model. "
        "Please answer yes if the response contains the correct answer. Otherwise, answer no. "
        "If the response is equivalent to the correct answer or contains all the intermediate "
        "steps to get the correct answer, you should also answer yes. If the response only "
        "contains a subset of the information required by the answer, answer no. \n\n"
        f"Question: {question}\n\nCorrect Answer: {answer}\n\nModel Response: {response}\n\n"
        "Is the model response correct? Answer yes or no only."
    )


def judge(dataset: str, it: dict, response: str, model: str = LLM_MODEL) -> bool:
    answer_text = str(it["answer"])
    if __import__("os").environ.get("BENCH_MOCK_LLM") == "1":
        return f1(response, answer_text) > 0
    if dataset == "locomo":
        prompt = lme_judge_prompt("", it["question"], answer_text, response, False)
    else:
        prompt = lme_judge_prompt(
            str(it["type"]).removesuffix("/abs"), it["question"], answer_text, response,
            str(it["qid"]).endswith("_abs"))
    txt, _ = chat(prompt, model, max_tokens=10)
    return bool(re.search(r"\byes\b", txt, re.I))


_LME_ANSWER = (
    "I will give you several history chats between you and a user. "
    "Please answer the question based on the relevant chat history.\n\n\n"
    "History Chats:\n\n{ctx}\n\nCurrent Date: {date}\nQuestion: {q}\nAnswer:"
)
_LOCOMO_ANSWER = (
    json.loads((Path(__file__).resolve().parents[2] / "lib" / "locomo-prompt.json").read_text())
    + "\n\nContext:\n{ctx}\n\nQuestion: {q}\nAnswer:"
)


def answer(dataset: str, ctx: str, q: str, date: str = "", model: str = LLM_MODEL) -> tuple[str, int]:
    p = (_LOCOMO_ANSWER if dataset == "locomo" else _LME_ANSWER).format(ctx=ctx, q=q, date=date)
    return chat(p, model, max_tokens=256 if dataset == "locomo" else 512)


# ---------------- generic run loop ----------------

def run_competitor(name: str, adapter, items: list[dict], dataset: str,
                   out_file: Path, resume: bool = True,
                   adapter_factory=None, workers: int = 1, *, budget: int = 3000,
                   answer_model: str = LLM_MODEL, judge_model: str = LLM_MODEL) -> None:
    done = done_qids(out_file) if resume else set()
    write_lock = threading.Lock()
    failure_lock = threading.Lock()
    failure_state = {"fingerprint": None, "count": 0, "aborted": False}

    def deadline_hit() -> bool:
        deadline = float(os.environ.get("BENCH_DEADLINE_EPOCH", "0") or 0)
        return bool(deadline and time.time() >= deadline)

    def base_rec(it):
        return {"qid": it["qid"], "type": it["type"], "system": name, "dataset": dataset}

    def error_rec(it, e, ingest_ms=0):
        rec = base_rec(it)
        rec["error"] = f"{type(e).__name__}: {e}"[:300]
        rec["errorFingerprint"] = getattr(e, "error_fingerprint", f"{type(e).__name__}: {e}")
        rec.update(correct=False, f1=0, hypothesis=str(e)[:300], ctxTokens=0,
                   promptTokens=0, retrievalMs=0, answerMs=0, nItems=0,
                   ingestMs=ingest_ms)
        return rec

    def answer_with_adapter(ad, it, ingest_ms=0):
        rec = base_rec(it)
        try:
            t1 = time.time()
            ctx, n_items = ad.context(it["question"], budget)
            ret_ms = int((time.time() - t1) * 1000)
            a0 = time.time()
            if dataset == "locomo":
                hyp, ptok = answer(dataset, ctx, it["question"], model=answer_model)
            else:
                hyp, ptok = answer(dataset, ctx, it["question"], it.get("question_date", ""), model=answer_model)
            answer_ms = int((time.time() - a0) * 1000)
            j0 = time.time()
            ok = judge(dataset, it, hyp, model=judge_model)
            judge_ms = int((time.time() - j0) * 1000)
            rec.update({
                "correct": ok, "f1": round(f1(hyp, str(it["answer"])), 4),
                "hypothesis": hyp[:1000], "answer": str(it["answer"]),
                "ctxTokens": tok(ctx), "promptTokens": ptok,
                "retrievalMs": ret_ms, "answerMs": answer_ms,
                "judgeMs": judge_ms, "ingestMs": ingest_ms,
                "nItems": n_items,
            })
        except Exception as e:  # infra error — record, resume can retry
            rec = error_rec(it, e, ingest_ms)
        return rec

    def close_adapter(ad):
        # Only factory-created adapters are owned per-question; the shared
        # fallback instance must stay open for the remaining questions.
        close = getattr(ad, "close", None)
        if ad is not None and ad is not adapter and close:
            close()

    def process(it):
        t0 = time.time()
        ad = None
        try:
            try:
                ad = adapter_factory() if adapter_factory is not None else adapter
                ad.reset(it["qid"])
                ad.ingest(it)
                ingest_ms = int((time.time() - t0) * 1000)
            except Exception as e:
                return error_rec(it, e, int((time.time() - t0) * 1000))
            return answer_with_adapter(ad, it, ingest_ms)
        finally:
            close_adapter(ad)

    def failure_aborted() -> bool:
        with failure_lock:
            return bool(failure_state["aborted"])

    def note_failure(rec) -> None:
        fp = rec.get("errorFingerprint") if rec.get("error") else None
        abort_reason = None
        with failure_lock:
            if fp is None:
                failure_state["fingerprint"] = None
                failure_state["count"] = 0
            elif fp == failure_state["fingerprint"]:
                failure_state["count"] += 1
            else:
                failure_state["fingerprint"] = fp
                failure_state["count"] = 1
            if (
                fp is not None
                and failure_state["count"] >= 5
                and not failure_state["aborted"]
            ):
                failure_state["aborted"] = True
                abort_reason = (
                    "aborted after 5 consecutive identical errors "
                    f"({fp}); last error: {rec.get('error', '')}"
                )
        if abort_reason:
            record_skipped(name, dataset, abort_reason)

    def write_rec(f, rec):
        public_rec = dict(rec)
        public_rec.pop("errorFingerprint", None)
        with write_lock:
            f.write(json.dumps(public_rec) + "\n")
            f.flush()
            print(f"  {rec['qid']} {'PASS' if rec.get('correct') else 'fail'} ctx={rec['ctxTokens']}t")
        note_failure(rec)

    def group_key(it):
        if it.get("group"):
            return str(it["group"])
        qid = str(it["qid"])
        return qid.rsplit("_q", 1)[0] if "_q" in qid else qid

    def process_group(f, key, group_items):
        t0 = time.time()
        ad = None
        try:
            try:
                ad = adapter_factory() if adapter_factory is not None else adapter
                ad.reset(key)
                ad.ingest(group_items[0])
                ingest_ms = int((time.time() - t0) * 1000)
            except Exception as e:
                write_rec(f, error_rec(group_items[0], e, int((time.time() - t0) * 1000)))
                return
            first = True
            for it in group_items:
                if deadline_hit():
                    print("benchmark deadline reached; remaining competitor questions left for resume")
                    break
                if failure_aborted():
                    break
                rec = answer_with_adapter(ad, it, ingest_ms if first else 0)
                first = False
                write_rec(f, rec)
        finally:
            close_adapter(ad)

    todo = [it for it in items if it["qid"] not in done]
    with open(out_file, "a") as f:
        if dataset == "locomo":
            groups = {}
            for it in todo:
                groups.setdefault(group_key(it), []).append(it)
            if workers > 1 and adapter_factory is not None:
                with ThreadPoolExecutor(max_workers=workers) as pool:
                    futures = []
                    for key, group_items in groups.items():
                        if deadline_hit():
                            print("benchmark deadline reached; remaining competitor groups left for resume")
                            break
                        if failure_aborted():
                            break
                        futures.append(pool.submit(process_group, f, key, group_items))
                    for fut in as_completed(futures):
                        fut.result()
            else:
                for key, group_items in groups.items():
                    if deadline_hit():
                        print("benchmark deadline reached; remaining competitor groups left for resume")
                        break
                    if failure_aborted():
                        break
                    process_group(f, key, group_items)
            return

        if workers > 1 and adapter_factory is not None:
            # Keep at most `workers` LME questions in flight. Submitting the full
            # todo list would queue hundreds of expensive ingestions behind the
            # executor and they would continue long after the checkpoint deadline.
            with ThreadPoolExecutor(max_workers=workers) as pool:
                pending = set()
                idx = 0
                while idx < len(todo) or pending:
                    while idx < len(todo) and len(pending) < workers:
                        if deadline_hit():
                            print("benchmark deadline reached; remaining competitor questions left for resume")
                            idx = len(todo)
                            break
                        if failure_aborted():
                            idx = len(todo)
                            break
                        pending.add(pool.submit(process, todo[idx]))
                        idx += 1
                    if not pending:
                        break
                    finished, pending = wait(pending, timeout=5, return_when=FIRST_COMPLETED)
                    for fut in finished:
                        write_rec(f, fut.result())
        else:
            for it in todo:
                if deadline_hit():
                    print("benchmark deadline reached; remaining competitor questions left for resume")
                    break
                if failure_aborted():
                    break
                write_rec(f, process(it))

def record_skipped(name: str, dataset: str, reason: str) -> None:
    p = RESULTS_DIR / f"{dataset}_{name}.skipped.txt"
    p.write_text(f"{name} SKIPPED on {dataset}: {reason}\n")
    print(f"[{name}] SKIPPED: {reason}")

# ---------------- adapters ----------------

class Mem0Adapter:
    """mem0ai backed by the local OpenAI-compatible LLM + embedder."""
    def __init__(self):
        from mem0 import Memory
        import tempfile
        history_db = Path(tempfile.mkdtemp(prefix="mem0-history-")) / "history.db"
        self._m = Memory.from_config({
            "llm": {"provider": "openai", "config": {
                "model": LLM_MODEL, "openai_base_url": LLM_BASE_URL,
                "api_key": "unused", "temperature": 0}},
            "embedder": {"provider": "openai", "config": {
                "model": EMBED_MODEL, "openai_base_url": EMBED_BASE_URL,
                "api_key": "unused", "embedding_dims": 768}},
            "vector_store": {"provider": "qdrant", "config": {
                "collection_name": "bench", "embedding_model_dims": 768,
                "path": ":memory:", "on_disk": False}},
            "history_db_path": str(history_db),
        })
        self._uid = "bench"

    def reset(self, qid):
        self._uid = f"bench_{qid}"

    def ingest(self, it):
        for sess in it.get("sessions", []):
            msgs = [{
                "role": t["role"] if t["role"] in ("user", "assistant", "system") else "user",
                "content": render_source_turn(t) if t.get("source_ref") else t["content"],
            } for t in sess]
            self._m.add(msgs, user_id=self._uid)

    def context(self, question, budget):
        try:
            hits = self._m.search(question, filters={"user_id": self._uid}, top_k=20)
        except (TypeError, ValueError):
            hits = self._m.search(question, user_id=self._uid, limit=20)
        mems = [h["memory"] for h in hits.get("results", hits if isinstance(hits, list) else [])]
        ctx, n = [], 0
        for m in mems:
            if n + tok(m) > budget:
                break
            ctx.append(m); n += tok(m)
        return "\n".join(ctx), len(ctx)


import os
import subprocess
import tempfile


class BasicMemoryAdapter:
    """basic-memory (pip install basic-memory): markdown store + sqlite FTS.

    Uses the `bm` CLI against an isolated BASIC_MEMORY_HOME per question so
    runs don't leak into each other. SKIPs if the CLI isn't available."""

    def __init__(self):
        import basic_memory  # noqa: F401
        self._home = Path(tempfile.mkdtemp(prefix="bm-home-"))
        self._env = dict(os.environ)
        self._dir = self._home
        self.reset("initial")

    def reset(self, qid):
        self._dir = Path(tempfile.mkdtemp(prefix=f"bm-{qid}-"))
        self._env = {
            **os.environ,
            "HOME": str(self._dir),
            "BASIC_MEMORY_HOME": str(self._dir / "basic-memory"),
            "BASIC_MEMORY_CONFIG_DIR": str(self._dir / ".basic-memory"),
        }

    def ingest(self, it):
        # one markdown note per session; current basic-memory versions index on write
        for i, sess in enumerate(it.get("sessions", [])):
            body = "\n\n".join(render_source_turn(t) for t in sess)
            r = subprocess.run(
                ["bm", "tool", "write", "--title", f"session_{i}", "--directory", "sessions"],
                env=self._env, input=body, capture_output=True, text=True, timeout=120)
            if r.returncode != 0:
                raise RuntimeError(f"bm write failed: {r.stderr[:200]}")

    def context(self, question, budget):
        r = subprocess.run(
            ["bm", "tool", "search", question, "--page-size", "20", "--json"],
            env=self._env, capture_output=True, text=True, timeout=120)
        if r.returncode != 0:
            raise RuntimeError(f"bm search failed: {r.stderr[:200]}")
        data = json.loads(r.stdout or "{}")
        ctx, n = [], 0
        for hit in data.get("results", []):
            text = hit.get("content", "")
            if text and n + tok(text) <= budget:
                ctx.append(text); n += tok(text)
        return "\n".join(ctx), len(ctx)


class _ClientLoopThread:
    """One asyncio event loop running in a daemon thread, shared by all adapters.

    hindsight-client's sync wrappers run coroutines with
    ``loop.run_until_complete`` on the calling thread's loop, which raises
    ``RuntimeError: This event loop is already running`` inside Jupyter/Kaggle
    kernels (their main thread never stops looping). Routing every client
    coroutine onto this dedicated loop via ``run_coroutine_threadsafe`` keeps
    the adapter synchronous for the benchmark without nesting event loops.
    The client's aiohttp session is created lazily on first request, so it is
    always bound to this loop as long as all I/O goes through it.
    """

    def __init__(self):
        import asyncio
        self._loop = asyncio.new_event_loop()
        self._thread = threading.Thread(target=self._run, name="hindsight-client-loop", daemon=True)
        self._thread.start()

    def _run(self):
        import asyncio
        asyncio.set_event_loop(self._loop)
        self._loop.run_forever()

    def submit(self, coro, timeout: float):
        import asyncio
        return asyncio.run_coroutine_threadsafe(coro, self._loop).result(timeout)


_LOOP_LOCK = threading.Lock()
_CLIENT_LOOP: _ClientLoopThread | None = None


def _client_loop() -> _ClientLoopThread:
    global _CLIENT_LOOP
    with _LOOP_LOCK:
        if _CLIENT_LOOP is None or not _CLIENT_LOOP._thread.is_alive():
            _CLIENT_LOOP = _ClientLoopThread()
        return _CLIENT_LOOP


class HindsightAPIError(RuntimeError):
    """Hindsight HTTP error with a stable fingerprint for repeated-failure aborts."""

    def __init__(self, status: int, body: str):
        self.status = status
        self.body = body
        self.error_fingerprint = self._fingerprint(status, body)
        super().__init__(f"hindsight-api HTTP {status} detail: {body}")

    @staticmethod
    def _fingerprint(status: int, body: str) -> str:
        try:
            detail = json.loads(body).get("detail")
        except Exception:
            detail = None
        if isinstance(detail, list):
            parts = []
            for item in detail:
                if not isinstance(item, dict):
                    continue
                loc = ".".join(str(part) for part in item.get("loc", []))
                msg = re.sub(r"'[^']*'", "'<input>'", str(item.get("msg", "")))
                parts.append(f"{item.get('type', 'error')}@{loc}:{msg}")
            if parts:
                return f"hindsight-api HTTP {status}: " + ";".join(parts)
        return f"hindsight-api HTTP {status}"


_LME_SESSION_DATE_RE = re.compile(
    r"^(\d{4})/(\d{1,2})/(\d{1,2})(?:\s*\([^)]*\))?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*$"
)


def hindsight_timestamp(value) -> str | None:
    """Convert benchmark session dates to the ISO shape hindsight-api 1.3.0 accepts.

    LongMemEval uses strings like ``2023/05/01 (Mon) 09:00`` and LoCoMo uses
    strings like ``1:30 pm on 12 March, 2023``. Neither is valid for the
    server's timestamp field, which only accepts ISO 8601 datetimes, null, or
    the literal ``unset``. Unknown formats are sent as ``unset`` rather than
    silently becoming the retention time.
    """
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.isoformat()
    text = str(value).strip()
    if not text:
        return None
    if text.lower() == "unset":
        return "unset"
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).isoformat()
    except ValueError:
        pass

    match = _LME_SESSION_DATE_RE.match(text)
    if match:
        year, month, day, hour, minute, second = match.groups()
        try:
            return datetime(
                int(year), int(month), int(day),
                int(hour or 0), int(minute or 0), int(second or 0),
            ).isoformat()
        except ValueError:
            pass

    for fmt in (
        "%I:%M %p on %d %B, %Y",
        "%d %B, %Y",
        "%B %d, %Y",
        "%Y/%m/%d %H:%M",
        "%Y/%m/%d",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%d",
    ):
        try:
            return datetime.strptime(text, fmt).isoformat()
        except ValueError:
            pass

    try:
        import dateparser  # type: ignore
        parsed = dateparser.parse(text)
        if parsed is not None:
            return parsed.isoformat()
    except Exception:
        pass
    return "unset"


class HindsightAdapter:
    """Client for the central `hindsight-api` server started by the notebook.

    The server owns fact extraction, consolidation, temporal indexing, and
    pgvector storage. Keeping one server across questions avoids the v6/v7
    failure mode where every question paid for a fresh embedded server (and
    where the external API was often absent entirely). Memory banks remain
    per-question, so benchmark isolation is unchanged.
    """

    def __init__(self):
        try:
            from hindsight_client import Hindsight
        except ImportError as e:
            raise RuntimeError("hindsight-client not installed") from e
        base_url = os.environ.get("HINDSIGHT_URL", "http://localhost:8888")
        self._timeout = float(os.environ.get("HINDSIGHT_CLIENT_TIMEOUT", "600"))
        self._client = Hindsight(base_url=base_url, timeout=self._timeout)
        self._loop = _client_loop()
        try:
            self._call(self._client.aget_version())
        except Exception as e:
            raise RuntimeError(f"hindsight-api is not ready at {base_url}: {e}") from e
        self._bank = "default"

    def _call(self, coro):
        try:
            return self._loop.submit(coro, self._timeout + 30)
        except Exception as e:
            status = getattr(e, "status", None)
            body = getattr(e, "body", None)
            if status is not None and body is not None:
                if int(status) == 422:
                    print(f"[hindsight] HTTP 422 detail body: {body}", flush=True)
                raise HindsightAPIError(int(status), str(body)) from e
            raise

    def reset(self, qid):
        self._bank = "b_" + re.sub(r"[^A-Za-z0-9_]", "_", qid)[:48]

    def ingest(self, it):
        items = []
        sessions = it.get("sessions", [])
        dates = it.get("dates", [])
        for si, sess in enumerate(sessions):
            body = "\n\n".join(render_source_turn(t) for t in sess)
            if not body.strip():
                continue
            items.append({
                "content": body,
                "timestamp": hindsight_timestamp(dates[si] if si < len(dates) else (sess[0].get("date") if sess and isinstance(sess[0], dict) else None)),
                "context": "conversation session",
                "document_id": f"{self._bank}_s{si}",
            })
        if items:
            self._call(self._client.aretain_batch(bank_id=self._bank, items=items, retain_async=False))

    def context(self, question, budget):
        response = self._call(self._client.arecall(
            bank_id=self._bank,
            query=question,
            max_tokens=max(256, int(budget)),
            budget=os.environ.get("HINDSIGHT_RECALL_BUDGET", "mid"),
            include_entities=True,
            include_chunks=True,
            max_chunk_tokens=max(512, int(budget * 0.45)),
        ))
        ctx, n = [], 0
        for result in getattr(response, "results", []) or []:
            t = getattr(result, "text", "") or str(result)
            cost = tok(t)
            if t and n + cost <= budget:
                ctx.append(t)
                n += cost
        return "\n".join(ctx), len(ctx)

    def close(self):
        try:
            self._call(self._client.aclose())
        except Exception:
            pass


class GraphitiAdapter:
    """Zep's graphiti-core — needs Neo4j/FalkorDB via Kaggle Secrets
    (NEO4J_URI/NEO4J_USER/NEO4J_PASSWORD). SKIPs without a reachable graph DB."""

    def __init__(self):
        from graphiti_core import Graphiti
        uri, user, pw = secret("NEO4J_URI"), secret("NEO4J_USER"), secret("NEO4J_PASSWORD")
        if not uri:
            raise RuntimeError("no NEO4J_URI secret — graph DB required")
        self._g = Graphiti(uri, user, pw)

    def reset(self, qid):
        self._gid = qid

    def ingest(self, it):
        import asyncio
        for i, sess in enumerate(it.get("sessions", [])):
            body = "\n".join(render_source_turn(t) for t in sess)
            asyncio.run(
                self._g.add_episode(f"{self._gid}_s{i}", body, source=__import__(
                    "graphiti_core.nodes", fromlist=["EpisodeType"]).EpisodeType.message,
                    source_description="chat session"))

    def context(self, question, budget):
        import asyncio
        edges = asyncio.run(self._g.search(question, num_results=20))
        ctx, n = [], 0
        for e in edges:
            t = getattr(e, "fact", str(e))
            if n + tok(t) <= budget:
                ctx.append(t); n += tok(t)
        return "\n".join(ctx), len(ctx)


def make_mem0():
    import mem0  # noqa: F401
    return Mem0Adapter()


def make_basic_memory():
    return BasicMemoryAdapter()


def make_hindsight():
    return HindsightAdapter()


def make_graphiti():
    return GraphitiAdapter()


ADAPTERS = {
    "mem0": make_mem0,
    "basic-memory": make_basic_memory,
    "hindsight": make_hindsight,
    "graphiti": make_graphiti,
}
