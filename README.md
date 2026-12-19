# DevCanon

A user-wide Node.js CLI and source library for portable
Agent-Friendly Documentation Standard (AFDS) skills, thin agent roles, and
generated Claude Code, Codex and OpenCode V2 files.

DevCanon helps development projects run an AFDS-based product workflow across
Claude Code, Codex and OpenCode while preserving one source of truth for reusable skills
and agent roles.

## What It Does

- **Portable AFDS toolkit** provides reusable skills, thin agent roles, and
  supporting guidance for projects adopting AFDS with GitHub Issues or Linear.
- **Skills** are reusable operational workflows (review checklists, debugging
  methodologies, planning frameworks) shared across AI tools.
- **Agent roles** are defined once in neutral YAML and rendered into native
  formats for each target.
- **Sync** writes installed managed outputs into user home directories via
  symlink or copy, with manifest-based ownership tracking.

Source files are authoritative. Generated outputs are disposable.

## Quick Start

**Prerequisites:** Node.js `>=24.0.0` and pnpm `10.33.0`.

### Breaking Rename From agents-manager

If you are migrating from `agents-manager`, run the old CLI's uninstall command
before installing DevCanon.

```sh
agents-manager uninstall
```

DevCanon uses new CLI, config, environment variable, and manifest names.

### Configure PATH

Before installing or refreshing DevCanon, make sure your platform's global
executable directory is on `PATH`.

- **Native Windows** (PowerShell, cmd, or Git Bash). Run
  `npm config get prefix` to find npm's global prefix and add that directory
  to `PATH` if needed. Open a new shell after changing `PATH` so it picks up
  the change. DevCanon uses npm for global registration on native Windows.
- **macOS, Linux, or WSL.** Use pnpm's user-global bin directory. If pnpm
  reports that the directory is missing, run `pnpm setup` and follow its
  shell-reload guidance before continuing.

DevCanon does not modify `PATH`.

### First install

Clone into a stable location and keep the checkout there. The globally
registered CLI points to it, and the checkout remains the source library
and default configuration root.

```sh
git clone https://github.com/ryumiel/devcanon.git
cd devcanon
pnpm install
pnpm run setup:cli
devcanon sync
```

`pnpm run setup:cli` builds the CLI and registers it from the checkout.
`devcanon sync` separately installs the managed skills and agents into your
configured target directories. Contributors can use `pnpm run setup` to
configure Git hooks and the commit template. See
[contributor hook setup](CONTRIBUTING.md#getting-started).

### Refreshing an existing checkout

For a v2 installation, follow the [v3 cutover](docs/specs/configuration.md#cut-over-to-v3)
before updating the checkout.

Check your [PATH setup](#configure-path), then update the stable checkout,
refresh dependencies, register the updated CLI, and sync managed outputs.

```sh
cd "/absolute/path/to/devcanon"
git pull
pnpm install
pnpm run setup:cli
devcanon sync
```

After syncing, you can run this read-only check from the same stable checkout
to compare its generated outputs with the installed managed outputs:

```sh
devcanon diff --check
```

Exit status `0` means the comparison succeeded and found no drift. Status `4`
means it detected drift. Statuses `1`–`3` indicate errors. See the
[`diff` command specification](docs/specs/cli-commands.md#diff) for details.

### Selecting the checkout config from another directory

To run the registered CLI from another directory with the stable checkout's
config, pass its absolute config path before the subcommand.

```sh
devcanon --config "/absolute/path/to/devcanon/devcanon.config.yaml" config path
```

The command prints the absolute path to the selected config file. Check that
it matches the `devcanon.config.yaml` in your intended stable checkout before
running sync with the same path.

```sh
devcanon --config "/absolute/path/to/devcanon/devcanon.config.yaml" sync
```

### Enable OpenCode V2

OpenCode is opt-in. In your v3 config, add `opencode: { enabled: true }`
under `targets`. Keep the existing Claude and Codex blocks for a mixed
installation. To select only OpenCode, replace the `targets` mapping with:

```yaml
targets:
  opencode:
    enabled: true
```

Keep the existing v3 model catalog. For this repository's seven roles, add
an `opencode` model ID to **each** of `efficient`, `balanced`, `implementation`
and `frontier` under `modelProfiles`. Use the exact `provider/model` or
`provider/model#variant` available to your client. Also add `opencode: gh`
under `toolNames.github-cli` and `opencode: WORKFLOW.md` under
`fileArtifacts.workflow-guide`. See [configuration](docs/specs/configuration.md#opencode-selection)
for the selection and validation rules.

```sh
devcanon render --target opencode
devcanon validate
devcanon sync --target opencode --dry-run
devcanon sync --target opencode
devcanon diff --target opencode --check
devcanon doctor
```

The default destination is `~/.config/opencode/{skills,agents}` or the
equivalent under an absolute `XDG_CONFIG_HOME`. DevCanon leaves OpenCode's
settings alone. For a duplicate skill ID the native global copy takes
precedence over `~/.agents/skills`; a project or explicit skills entry can
override it. Check the selected path and `opencode debug agents` before
dispatch. A role appearing in the list does not establish provider access.

Before disabling the target or changing homes, run
`devcanon uninstall --target opencode` with the original configuration.
OpenCode may then rediscover compatibility copies owned by other clients.
While OpenCode is enabled, an unfiltered uninstall selects enabled targets
only. Remove a peer's managed files before disabling that peer.

## Documentation

| Topic                  | Location                                                 |
| ---------------------- | -------------------------------------------------------- |
| Repository orientation | [AGENTS.md](AGENTS.md)                                   |
| Navigation index       | [MAP.md](MAP.md)                                         |
| Product requirements   | [docs/product-requirements/](docs/product-requirements/) |
| Behavior specs         | [docs/specs/](docs/specs/)                               |
| Architecture           | [docs/arch/overview.md](docs/arch/overview.md)           |
| Contributing           | [CONTRIBUTING.md](CONTRIBUTING.md)                       |
| Decision records       | [docs/adr/](docs/adr/)                                   |
| Roadmap                | [docs/roadmap/](docs/roadmap/)                           |

## Status

Active development. Host qualification scenarios are in the
[testing specification](docs/specs/testing.md#opencode-v2-acceptance).
