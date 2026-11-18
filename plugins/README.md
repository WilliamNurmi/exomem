# Plugins

Sources for the Exomemory plugin (the directory name of Exomem; "Exomem" was already taken in the ChatGPT directory) in the ChatGPT/Codex and Claude directories.
Generated packages go to `output/plugins/` (gitignored).

| Path | What |
| --- | --- |
| `openai/plugin.json` | OpenAI manifest: listing, onboarding skill, reviewer test cases, release notes. Its `version` is the plugin version |
| `claude/.claude-plugin/plugin.json` | Claude manifest (version added at packaging time) |
| `shared/skills/exomemory/` | Retrieval workflow skill, plus its MCP dependency for OpenAI (`agents/openai.yaml`) |
| `shared/skills/setup/` | Self-host onboarding skill (OpenAI `onboardingSkill`; `/exomemory:setup` in Claude Code) |
| `shared/brand/icon.svg` | Icon master; PNGs are rendered when packaging |
| `shared/README.md` | README of the published plugin repository |

```sh
pnpm plugins:package     # output/plugins/exomemory-plugin (repository layout), output/plugins/openai/exomemory + ZIP, readiness.json
pnpm plugins:validate    # package, then `claude plugin validate` on the plugin repository layout
pnpm plugins:mirror      # package, commit into ../exomemory-plugin, tag v<version>, rebuild the OpenAI ZIP from that tag (never pushes)
```

The mirror is the record of everything sent to either directory. The OpenAI
package is the repository layout minus the Claude-only files
(`.claude-plugin/`, `.mcp.json`, `LICENSE`; `CLAUDE_ONLY_PACKAGE_PATHS` in
`src/plugins/constants.ts`), and `plugins:mirror` rebuilds the uploadable ZIP
with `git archive` from the version tag, so the ZIP can only contain what the
tagged mirror commit holds. Push the branch and the tag together
(`git push origin main v<version>`); the OpenAI portal keeps no link to a
repository, so the tag is the only pointer from an uploaded version back to
its source.

The packager only emits the permanent endpoint `https://mcp.exomem.io/mcp`.
Listing, skill, asset or manifest changes need a new directory review; live tool
metadata changes reach the directories through their automated scans; backend
changes under the same contract need only a deploy. Bump `version` in `openai/plugin.json` for every
release; `plugins:mirror` refuses changed content under an unchanged version.
