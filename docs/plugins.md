# Plugins

Plugins ship in the repo and are off by default. One is live only when both gates allow it:

| Gate | Who | Where |
| --- | --- | --- |
| Server | operator | which bundled plugins the instance serves |
| User | any logged-in user | `/plugins` |

State, configs, chats and the passkey vault live in Postgres per account.

## Nixre Assistant

AI copilot with modes Ask, Plan, Agent and Debug, on the dashboard and per repo.

- **Providers**: DeepSeek, OpenAI, Anthropic, Ollama or any OpenAI-compatible endpoint. Validated live, models fetched automatically. Keys are encrypted server-side and never sent to the browser. A validated provider is required.
- **Workspaces**: Nixre repos, github.com repos (via your stored PAT, pushes go straight to GitHub) and an unrestricted sandbox.
- **Tools**: read files, search code, show images, run shell in a clone, web search. Each is gated by a per-repo access profile (`/plugins` + repo **Settings**).

Permission presets, command approvals and project memory: [agent-task-controls.md](agent-task-controls.md).

## Add a plugin

1. Describe it in `ui/src/lib/plugins.ts` (id, name, icon, category, tools, `providerFields`/`accessFields`, repo-scoped or not).
2. It appears on `/plugins` once the operator enables the server gate.
3. Render its UI with `PluginConfigForm` or `AssistantProfileForm`.
