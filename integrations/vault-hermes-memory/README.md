# VAULT memory provider for Hermes Agent

Use VAULT as Hermes's long-term memory without giving up Markdown ownership.

The provider is intentionally small: before non-trivial user turns it asks the configured VAULT MCP server for token-budgeted `recall` context and injects cited local memory. It does not archive full transcripts automatically. Built-in Hermes memory additions are mirrored into today's VAULT daily note; recall failures never block a turn.

See `docs/hermes.md` in the VAULT repository for installation and configuration.
