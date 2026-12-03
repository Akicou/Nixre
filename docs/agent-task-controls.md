# Agent task controls

The Assistant workspace has no task controls panel. Choose the permission preset in the composer before the first message, and change it there on an idle conversation. Command approvals appear inline in the transcript.

| Feature | Behavior |
| --- | --- |
| Change review | `write_file` applies the edit right away (Ask first and Auto; Read only cannot edit). A file that changed since the agent read it is not overwritten. There are no checkpoints: undo through git in the sandbox, or ask the agent to revert. |
| Verification | `verify_project` runs detected test/lint/build scripts. The agent's request needs the same approval as a command. Exit codes and bounded output are saved. |
| Project memory | User-scoped repository memory persists across conversations. The agent updates it with `update_project_memory`. Do not store secrets there. |
| Permission presets | Read only: inspection tools only. Ask first (`workspace`): edits are applied immediately and every arbitrary command needs approval. Auto: applies edits immediately, and every shell command or check is reviewed before it runs, by the Jev decision model (`typesafe/jev-1.14`, via OpenRouter's decisions API). A command rated 40% or more likely unsafe is denied. Auto needs an OpenRouter provider: on any other provider every command is denied with a message saying so, and edits still apply. Review failures also deny, and the reason goes back to the agent. Saved tasks that used the old Restricted preset now behave as Workspace. Repository profile restrictions still apply. |
| Browser checks | Chromium visits a local HTTP preview, saves a screenshot in the sandbox, and reports HTTP status, JavaScript errors, and console output. |
| Specialist agents | The lead can delegate frontend/backend/testing/review inspections, up to six assignments per task. Specialists are read-only, get at most eight model rounds, and cannot delegate. Their reports and usage are kept. |
| Resume | Provider threads and tool outcomes are saved. A task can be resumed through the controls API (`POST /api/v1/ai/jobs/:id/controls` with `{"type":"resume"}`). Completed tool calls are reused. Unknown outcomes become warnings to the model instead of being replayed. |
| Usage | Token usage is recorded per task. There is no cost estimate and no spending limit. |

## Review and permissions

Shell commands can change files or publish changes, so the workspace preset shows the full command in the transcript for one-time approval. The auto preset skips the prompt and lets the reviewer decide; the verdicts are kept in the task's approvals list. Agent-requested checks are authorized the same way.

Inspection tools read the live sandbox, so applied edits are visible to the lead and specialists.

## Storage and recovery

Migration `027_agent_task_controls.sql` adds `agent_task_state` and `agent_project_memory`. Task rows are deleted with their conversation. Memory belongs to the user and repository. Credentials are not stored in task configuration; they come from the existing encrypted provider store.

Thread and journal records are written before tool execution and after completion. A crash in between can leave an uncertain outcome. Resume never replays that action: the model is told to inspect current state and ask if it cannot establish the outcome. Approvals are cancelled on resume. If Docker workspaces expire, database progress remains but files may be gone.

## Verification and browser scope

Verification finds `test`, `lint`, and `build` scripts in the root and in `backend`, `ui`, `frontend`, `server`, and `client`. Python projects with `pyproject.toml` or `pytest.ini` also run pytest. Each command gets up to 120 seconds and bounded output. Total verification is limited to 10 minutes. Missing tools, missing dependencies, and invalid scripts are reported as failures. "No checks discovered" is reported separately from a pass.

Browser checks need an HTTP URL on localhost, 127.0.0.1, or ::1 inside the sandbox, so start the preview server there first. Cross-origin HTTP requests and service workers are blocked. Pages that rely on CDNs may look unstyled, which shows up in the blocked resource counts. The viewport is 1280×800. Screenshots are limited to 2 MiB. Checks use the Playwright/Chromium install in the sandbox image.

## Usage

Counts use provider-reported usage, including specialist calls and compaction. Main agent turns have no spending limit, token budget, time deadline, round ceiling, or tool-call cap. Usage and the tool journal are still recorded, and usage saved by earlier versions (prices, spending, token and time limits) is ignored. Use Stop to interrupt a task. Specialist bounds, per-command and per-check timeouts, and other tool and sandbox limits still apply.

## Deploying

Apply the normal backend migrations and rebuild the core image with `docker compose up -d --build nixre-core`. Build the UI (`cd ui && npm ci && npm run build`). End-to-end use needs Docker, the sandbox image, a configured AI provider, and PostgreSQL. Check Docker and browser integration on the deployment host.
