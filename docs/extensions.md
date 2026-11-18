# Private extensions

Exomem is a general-purpose tool that every user runs against their own life. Some code is
useful to anyone; some only makes sense for the person who wrote it. Private extensions are
where the second kind lives: real, typechecked, tested code that sits next to the repository
without ever being part of it.

## General functionality or personal customisation?

Ask these in order and stop at the first yes.

| # | Question | Where it goes |
| --- | --- | --- |
| 1 | Would someone with a different life, tools and language use this unchanged? | Tracked source (`src/`) |
| 2 | Would they use it once a few values are theirs (a name, a folder, a language, a schedule)? | Tracked source, with those values as parameters in `config/parameter-registry.json`, neutral defaults, real values in `.env` |
| 3 | Does the logic itself encode one person's conventions: their note layout, their categories, their routines, the wording of their notes, glue for their other tools? | Private extension |
| 4 | Is it tooling for one maintainer's working process (release paperwork, agent orchestration, one-off repairs of their own database)? | Private extension |

Two checks help with the borderline between 2 and 3:

- **The description test.** Describe the feature in one sentence for the README. If the
  sentence describes a person rather than a capability, it is a customisation.
- **The defaults test.** If no neutral default exists, and every option would need the
  owner's value to make sense, the options are not configuration; they are the owner's
  conventions spelled as flags.

When in doubt, start as an extension. Promoting later is cheap; un-publishing is not.

### Promoting an extension to general functionality

1. Name the capability without its owner: neutral terms, no categories that reveal a life.
2. Turn every personal value into a registry parameter with a neutral default.
3. Replace fixtures and examples with invented content (`AGENTS.md`, "Privacy boundary").
4. Move the code into `src/` as its own change, with docs, and delete the extension.

The reverse move (a tracked feature turns out to be personal) is the same in the other
direction, plus a look at whether what was already published needs attention.

## Rules

1. **One direction of dependency.** Extensions import the public modules. Tracked code never
   imports from `private/` and never names a specific extension. ESLint enforces the import
   rule; `src/extensions/manifest.ts` is the only seam through which public code sees
   extensions, and it only knows the generic manifest format.
2. **Nothing public depends on an extension existing.** A fresh clone has no `private/`
   folder, and every public command, check and test passes without one.
3. **Extensions keep up with the source.** `pnpm check:build` typechecks and lints them and
   `pnpm check:test` runs their tests, so a refactor that breaks an extension fails on the
   machine that has it. Fix the extension in the same sitting.
4. **A missing hook is a public change.** If an extension needs public code to behave
   differently, add a generic, documented extension point to the public code first (as its
   own change), then use it. Do not patch around it from the extension.
5. **Private stays private.** Extension code may contain personal details, so it follows the
   rules of every other private zone: never copied into tracked files, commit messages or
   pull requests.

## Layout

```
private/extensions/<name>/
  extension.json     manifest (required)
  parameters.json    parameter targets (optional)
  *.ts               code
  tests/*.test.ts    tests (node:test)
```

`extension.json`:

```json
{
  "description": "Weekly digest of new notes, written to my journal",
  "commands": {
    "digest:weekly": {
      "script": "weekly-digest.ts",
      "description": "Write last week's digest note"
    }
  }
}
```

Command names are lower-case words joined by `:` or `-` and must be unique across all
extensions. `script` is a TypeScript entry point inside the extension folder.

Code imports the public modules by relative path:

```ts
import { REPOSITORY_ROOT } from '../../../src/config/repository-paths';
import { activeRecordWhere } from '../../../src/query/soft-delete';
```

`parameters.json` (optional) adds parameter targets in the same format as the `targets` of
`config/parameter-registry.json`, and may reference the public `sharedParameters`:

```json
{
  "targets": {
    "weekly_digest": {
      "name": "Weekly digest",
      "description": "Configuration parameters for the weekly digest",
      "parameters": [
        {
          "key": "journalFolder",
          "cliFlag": "journal-folder",
          "type": "string",
          "envVars": ["WEEKLY_DIGEST_JOURNAL_FOLDER"],
          "default": "Journal",
          "description": "Vault folder the digest notes are written into."
        }
      ]
    }
  }
}
```

Extension targets are available to the extension's scripts through the usual registry
helpers and are set in `.env` like any other parameter. They are left out of the generated
`docs/configuration.md` and `.env.example`, and a target key that already exists is an error.

## Commands

```bash
pnpm ext                        # list the extension commands on this machine
pnpm ext <command> [args]       # run one (the environment is loaded like for any pnpm script)
pnpm ext:check                  # typecheck and lint the extensions against the current source
pnpm ext:test                   # run their tests
```

`ext:check` and `ext:test` succeed with a note when there are no extensions.

## Keeping extensions under version control

`private/` is ignored by this repository. To keep history and to share extensions between
your own machines, make `private/` a repository of its own with a private remote:

```bash
cd private && git init
```

Clone it back into `private/` on every machine that runs your extensions. Because extensions
track the public source, update both checkouts together.
