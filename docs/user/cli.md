# CLI reference (`slop`)

The `slop` command runs and manages codeslop servers, background services, remote access, threads, workflows, and diagnostics. Run `slop --help` or `slop <command> --help` for full flags.

See [Install codeslop](./install.md#command-line) for installation (`curl -fsSL https://raw.githubusercontent.com/Fallstop/codeslop/main/scripts/install.sh | sh`, `irm https://raw.githubusercontent.com/Fallstop/codeslop/main/scripts/install.ps1 | iex`, or `npx slop@latest`).

## Running and connecting

| Command                      | Description                                                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `slop [path]` / `slop start` | Start a foreground server and open the web app (optionally in a project directory).                                              |
| `slop serve`                 | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                     |
| `slop app [path]`            | Open a directory as a project/thread in the running desktop app.                                                                 |
| `slop up`                    | Interactive setup for remote access (T3 Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `slop connect`               | Manage T3 Connect (`slop connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).                   |
| `slop status`                | Show how other devices can reach this host (`--json`).                                                                           |
| `slop pair`                  | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                    |

## Background service and updates

| Command                 | Description                                                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slop service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `slop update [version]` | Update `slop` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                                  |
| `slop install`          | Install this version as the `slop` command. To install the background service, run `slop service install`.                                          |
| `slop uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.t3/userdata` and `service.env`).                                        |

## Threads, projects, and workflows

| Command         | Description                                                                                                                                                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slop thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `list`; supports `--wait`, `--json`, `--worktree`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-slop-thread). |
| `slop project`  | Manage projects on the host (e.g. `slop project add <path> --track <folder>`).                                                                                                                                               |
| `slop workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                       |

## Environments, auth, themes, and policy

| Command            | Description                                                                                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slop environment` | Name this environment on every device (`slop environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `slop auth`        | Manage pairing codes, sessions, and T3 Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                  |
| `slop theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                     |
| `slop policy`      | Validate, inspect, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`).                                               |

## Diagnostics and maintenance

| Command              | Description                                                                                                |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `slop doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `slop browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `slop browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `slop trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `slop triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the T3 triage playbook.                    |
| `slop feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
