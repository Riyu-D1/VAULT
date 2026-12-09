# Local eval operational notes

- DEV60 manifest: `bench/devsets/longmemeval-dev60.json`; select with `--lmeSplit dev`. HOLDOUT is `--lmeSplit holdout` (`index % 5 == 0`). Never tune on holdout.
- CPU host is Intel-only. Ollama's default runner serializes (`-np 1`), so use the bundled llama-server directly for parallel continuous batching:
  `/Applications/Ollama.app/Contents/Resources/llama-server --model ~/.ollama/models/blobs/sha256-183715c435899236895da3869489cc30ac241476b4971a20285b1a462818a5b4 --port 11435 --host 127.0.0.1 -c 12288 -np 4 --flash-attn auto -b 1024 -ub 1024 --no-webui`
  then set `BENCH_LLM_BASE_URL=http://localhost:11435/v1`. The blob is qwen2.5:1.5b Q4_K_M.
- Use `ENGRAM_EMBED_BACKEND=transformers`; Ollama nomic embedding consumes all CPU for many minutes per haystack. The transformers ONNX path indexed one question in ~35s.
- Use `BENCH_REUSE_VAULTS=1` and a stable `BENCH_WORK_DIR` to reuse unchanged indexes across retrieval-only iterations. Delete the cache if extraction/indexing logic changes.
- Current baseline command output: `bench/out/dev60-base/dev60_base_{naive-fts,engram}.jsonl`; cache `bench/work/dev60-cache`; log `/tmp/dev60-base.log`; script `/tmp/run_dev60_base.sh`.
- Local proxy budget is 1500 tokens, answer/judge qwen2.5:1.5b, concurrency 4. This is a comparative proxy, not a Kaggle-equivalent absolute score.
