# Local agent bridge

Lets an agent that can only reach this folder (e.g. Claude in Cowork, via a Linux VM mount) run
project tasks on the Windows host and prompt the Antigravity agent, without GUI automation.

Start once per Windows session, from any terminal in the repo: `npm run bridge` (leave it running).

- Jobs: `.agent-bridge/jobs/<id>.json`; results: `.agent-bridge/results/<id>.json`; full logs:
  `.agent-bridge/logs/`. `.agent-bridge/` is git-ignored. Heartbeat: `.agent-bridge/heartbeat.json`.
- Client: `node scripts/agent-bridge/submit.mjs <task> [--root dir] [--prompt-file f] [--conversation id] [--model m] [--timeout ms] [--no-wait]`.
- Direct client (no running bridge or queue):
  `node scripts/agent-bridge/run-task.mjs <task> [--root dir] [--prompt-file f] [--conversation id] [--model m] [--timeout ms] [--id id]`.
  It imports the same `createTasks` allowlist and returns the same JSON result fields as a queued job.
- Tasks (allowlist in `scripts/agent-bridge/tasks.mjs`, re-imported per job, so edits need no restart):
  `quality`, `lint`, `unit`, `build`, `electron`, `skills:check`, `skills:sync`, `probe`,
  `antigravity:ask`, `antigravity:latest`, `antigravity:metadata`, `claude:ask`, `claude:skills`,
  and `codex:ask`. Queued jobs run one at a time.

For all `*:ask` tasks, put the prompt in an ignored file and pass `--prompt-file`; prompt text is sent
to Claude/Codex over stdin or to the Antigravity agent API as a direct argv value, never interpolated into
a shell command. Antigravity prompts are limited to 24,000 characters because Windows command lines are
bounded and `agentapi send-message` has no stdin form.
Job ids remain restricted to safe file stems and reject Windows device names such as `CON` and `NUL`.

The allowlist also retains the pre-existing release/operator helpers `package:win`, `git:status`,
`git:commit`, `git:push-main`, `install:win`, `install:verify`, and `launch:installed`. Several mutate Git or
the real Windows installation. They are not general review tasks and must only be submitted after an explicit
user instruction; none are part of the three-agent smoke tests below.

Examples:

```powershell
node scripts/agent-bridge/run-task.mjs claude:ask --prompt-file .agent-bridge/request.md
node scripts/agent-bridge/run-task.mjs claude:ask --model opus --prompt-file .agent-bridge/request.md
node scripts/agent-bridge/run-task.mjs codex:ask --prompt-file .agent-bridge/request.md
node scripts/agent-bridge/run-task.mjs antigravity:ask --prompt-file .agent-bridge/request.md `
  --conversation 9ed5e2e5-d128-4815-8d88-60beb47cc1ac
```

## Prompting Antigravity

`antigravity:ask` sends the prompt into an existing Antigravity IDE conversation through the IDE's own
`language_server agentapi send-message` (found via `~/.gemini/antigravity-ide/bin/agentapi.bat`). The
language server's loopback address and session token are read from the running process at call time
and passed only through the child environment; they are never written to results or logs.
The agent is told to write its reply to `.agent-bridge/antigravity/<job id>.md`; the client waits for it.

- The model is the one selected in that conversation. Use a conversation created with
  **Gemini 3.8 Flash High** selected. The API cannot change the model or thinking level.
- `agentapi new-conversation` fails for IDE workspaces (`project_id is required when providing
  project_env_config`), so conversations must be created once in the panel; pass its id with
  `--conversation` (ids are the folder names in `~/.gemini/antigravity-ide/brain`).
- `antigravity-ide chat -m agent` (the VS Code-style CLI) does not reach the Antigravity agent panel.
- If the agent requests approval for an action, it waits in the panel for a human.
- The reply is agent output: treat it as review input and verify its claims before acting.

The queued `submit.mjs` client and direct `run-task.mjs` client both wait until the answer file is non-empty
and its size is stable before returning the reply. Antigravity must remain open throughout the request.

## Prompting Claude Code

`claude:ask` launches the installed Windows `claude.exe` in headless print mode. The prompt is supplied on
stdin. The task is intentionally read-only: it uses plan permission mode, disables configured MCP servers,
exposes only the built-in `Read`, `Glob`, and `Grep` tools, and explicitly disallows mutating/delegating tools.
Its complete stdout becomes the result `tail`; the full output is also retained in the ignored bridge log.
Claude Code must already be installed and authenticated. The default is exactly `claude-sonnet-5` with
`--effort high`; `--model opus` switches to exactly `claude-opus-5`, also with high effort. Other model values
are rejected by the allowlist.

## Prompting Codex

`codex:ask` is available only when `where.exe codex` resolves a real `codex.exe`. It launches `codex exec`
with the prompt on stdin, fixed model `gpt-5.6-sol`, medium reasoning, an ephemeral session, and the
project-root-scoped `workspace-write` sandbox. Non-Git project roots are accepted. Codex's
last message is written under `.agent-bridge/codex/` and returned as the result `tail`; diagnostic output stays
in the ignored log. If detection fails, install the Codex CLI and ensure `codex.exe` is on `PATH` before using
this task. The bridge never fabricates availability.

## Live verification (2026-09-23)

- `claude:ask` returned `SONNET5_HIGH_BRIDGE_OK` with exact model `claude-sonnet-5` and high effort, then
  returned `OPUS5_HIGH_BRIDGE_OK` after the allowlisted switch to exact model `claude-opus-5`, also high.
- `antigravity:ask` sent to conversation `9ed5e2e5-d128-4815-8d88-60beb47cc1ac` returned
  `ANTIGRAVITY_BRIDGE_OK` from its stable answer file with exit code 0. The conversation was configured in
  the IDE for Gemini 3.8 Flash High; the API still cannot select or prove the model at call time.
- `codex:ask` resolved the installed Codex CLI and returned `CODEX_BRIDGE_OK` with exit code 0.
- The shared launcher targeted a separate non-Git directory and returned `PORTABLE_ROOT_OK`, verifying that
  the three-agent entry point is not hard-coded to this repository.
- These checks prove local message delivery and reply collection, not unattended approval handling. Any
  Antigravity approval still requires the user in the IDE panel; authentication and service availability remain
  external prerequisites.

## Reuse from any project

All three clients accept `--root <project directory>`. The task process uses that directory as its working
root and stores ignored bridge state under that project's `.agent-bridge/`. This repository remains the single
implementation; the shared launchers in `C:\Users\j9902\Desktop\3 AI bridge` only forward to these scripts.
For Antigravity, open the target project in the IDE and provide an existing conversation created with Gemini
3.8 Flash High. The API cannot create a workspace conversation or switch its model.
