# Hermes Agent ↔ VAULT memory

VAULT can act as the external long-term memory provider for [Hermes Agent](https://hermes-agent.nousresearch.com/). The integration has two parts:

1. A Hermes MCP server entry named `vault` (stdio or loopback HTTP).
2. The `vault-memory` provider in `integrations/vault-hermes-memory`, which injects cited recall before non-trivial turns.

The provider intentionally does **not** archive every transcript. Recall is read-only. Only explicit agent/user memory writes and committed Hermes built-in memory additions are mirrored into VAULT.

## 1. Point Hermes at VAULT

For a source checkout:

```bash
cd /path/to/VAULT
npm ci
npm run build
```

Then add the MCP server to `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  vault:
    command: "node"
    args: ["/absolute/path/to/VAULT/dist/cli.js", "mcp", "--vault", "/absolute/path/to/memory"]
    trust: full
```

If VAULT Desktop is already running, its sidecar also exposes streamable HTTP MCP on the loopback base URL shown in **Settings → Sidecar**. A remote-style entry can instead use:

```yaml
mcp_servers:
  vault:
    url: "http://127.0.0.1:7123/mcp"   # use the actual port shown in Settings
    trust: full
```

Stdio is preferred for a permanent setup because it starts with Hermes and does not depend on the desktop app being open.

## 2. Install and select the provider

Copy or symlink the directory-provider folder into the active Hermes home:

```bash
mkdir -p "$HERMES_HOME/plugins"
cp -R /path/to/VAULT/integrations/vault-hermes-memory "$HERMES_HOME/plugins/vault-memory"
```

(If `HERMES_HOME` is unset, Hermes normally uses `~/.hermes` for the default profile.)

Grant the provider access to the MCP entry and select it:

```yaml
memory:
  provider: vault-memory
  vault-memory:
    server: vault
    budget_tokens: 1400
    budget_ms: 900
    max_chars: 3200
plugins:
  entries:
    vault-memory:
      mcp_allowlist: [vault]
```

The `mcp_allowlist` grant is mandatory: without it Hermes refuses plugin-initiated MCP calls. Keep the brackets.

Alternatively run `hermes memory setup vault-memory`. It prompts for the server name and recall token budget and stores non-secret provider settings in `$HERMES_HOME/vault-memory.json`; no API keys are required.

Start a new Hermes session, or reload MCP/plugins if your Hermes version supports it.

## 3. What the provider does

- Before a non-trivial user turn, calls MCP `recall` with the turn text and a bounded token budget.
- Injects the returned cited context under `Recalled from VAULT`.
- Bounds the MCP call with `budget_ms`/`rpc_timeout_seconds`; if VAULT is slow or unavailable, Hermes continues without memory rather than failing the turn.
- Mirrors committed built-in Hermes memory additions through MCP `remember`, which writes evidence into today's VAULT daily note.
- Exposes no hidden cloud dependency and stores no credentials.

VAULT's memory evidence remains ordinary Markdown. Typed facts and provenance are derived by the local indexer, so they can be inspected in VAULT Desktop.

## 4. Privacy and operational notes

- Recall sends the full user turn text to the configured MCP server. In the recommended configuration that server is local and loopback/stdio only.
- Use a separate memory folder per trust domain if needed. Hermes profiles can point at different `vault` MCP entries or different VAULT folders.
- The provider does not write whole conversations. If you want transcript checkpoints, build that as an explicit policy on top of VAULT notes rather than silently mirroring all messages.
- `trust: full` is required only for local trusted use because plugin memory injection needs MCP access. Do not point this grant at an untrusted remote server.

## 5. Verify

In Hermes:

```bash
hermes mcp test vault
hermes memory status
```

Then ask:

> What do you remember about my current projects?

A successful setup returns VAULT context with note paths. The same evidence appears in VAULT Desktop's **Memory inspector**, where the recall explanation shows which hybrid-search channels contributed.
