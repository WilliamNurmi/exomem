# Epic plan template

Use a plan for any change that takes more than one sitting: a new source, a migration, a
refactor across modules. Plans live in `private/plans/<number>-<slug>.md` and are not
tracked. The point is that you, or another agent after an interruption or a context reset,
can resume from the plan without rediscovering what was already learned. The idea follows
OpenAI's ExecPlan guidance for Codex (`PLANS.md`); the sections below are this project's.

Writing it:

- Read the code the epic touches first, and name files by repository path.
- Write for a capable engineer who has never seen this repository.
- Replace every `<placeholder>`. Keep the lines in italics: they tell the next reader how to
  maintain each section.
- Update the plan while working, not at the end: tick steps when they are done and write
  decisions down when they are made.

```md
# <number>. <Epic title>

_Working document. Update Steps and Decisions as you go: whoever continues starts from here._

## Goal

<What is different for the user or the system when this is done, and how to see that it works.>

## Starting point

<The current state that matters: modules, tables and commands, with paths. Define each term
this plan introduces.>

## Steps

_Ordered checklist. Split large steps into sub-items that name the module or function they
change. No code._

- [ ] <step>
  - [ ] <sub-step>
- [ ] Checks pass: `pnpm check:build`, `pnpm check:test`, and `pnpm config:sync` if parameters changed

## Data model changes

_Only when the schema changes: one item per new or changed table, with its columns and
indexes as sub-items. Migrations are append-only._

## Decisions

_Choices and open questions for the project owner. Note the option you took and why, and
continue on that basis; leave a question open only when it blocks the work._

- <question>: <decision and reason>

## Notes

_What is worth keeping: surprises in the code or data, dead ends, measurements._
```
