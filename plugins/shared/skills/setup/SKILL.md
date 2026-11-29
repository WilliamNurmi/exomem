---
name: setup
description: Install a self-hosted Exomem, request and import the user's chosen platform exports, resume pending imports, or connect an assistant to the archive.
---

# Set up Exomem

Help the user take custody of their data and make it searchable on their chosen archive host.
Run the work yourself and verify the result for each selected source. Interrupt the user only for
decisions or actions that need them. For a source addition, connection or resumed run, start at the
first unfinished step in scope.

## Check the setup before asking the user

- **Access.** Check for a terminal on the archive host or an SSH connection to it. The visible
  browser can be on another computer. Check which browser, computer-use, email and background-wait
  tools this session can use. If a named host is unreachable, include the missing connection detail
  in the first handoff. With chat access alone, give the
  [setup page](https://exomem.io/setup) and a handoff with the user's choices for a terminal-enabled
  assistant.
- **Host and data.** On the chosen host, check the OS, available disk, RAM and GPU. Use the
  owner's named checkout or revision, otherwise use the verified release in
  [Host setup](references/host.md). Read that revision's `docs/sources.md` for supported platforms.
  Inspect the expected export locations and folders the user named. When dependencies are ready,
  `pnpm --silent sources:status --json` reports detected exports and imported counts. A null count
  means the database could not be contacted.
- **Likely sources.** Use the conversation, available assistant memory and relevant connected
  sources to find prior choices or platforms the user has mentioned. Keep lookups focused on open
  choices and honor stated exclusions. If Exomem is serving its synthetic demo, use the user's
  own context for recommendations.

## Brief the user and choose sources

For a fresh setup, give one sentence on what Exomem will do on this host. Summarize the platforms
this revision can import, mark export-only options, and name any external tool a source requires.
Lead with the recommended sources and scope (which account, export or date range) and a short reason.
For example, suggest importing a detected vault while a chat export is being prepared. Mention a
hardware constraint only if it changes the plan.

Collect outstanding choices with the assistant's question tool. Offer multi-select when supported.
Otherwise, let the user accept or edit the recommended set in one reply. In that same turn, explain
how to enable missing access and what it unlocks. Cover any permission still needed to install,
request exports, check notifications or transfer files to the archive host.
Use account automation only after the user says yes to those sources and actions. An explicit
request supplies that authorization. If the scope is already clear, start work.

## Request and collect

Start the slow exports first. Follow each selected source’s playbook (`pnpm sources:guide <key>`
after installation). Reuse complete exports unless the user wants a refresh. Open the official
export pages together in the user's visible browser. Check for pending requests, submit the rest
with the chosen profile, date range and importable format, and verify acceptance. Group the tabs
that need login, MFA or account selection into one handoff, then resume them.
Never ask for, type or store passwords.
If browser control is unavailable, give the direct links and remaining clicks. A signed-in browser
can check delivery when email access is unavailable.

For a device export, use the computer or phone holding the data. Batch physical steps such as
connecting and trusting an iPhone with the other handoffs, then run the exporter on the backup
computer.

Download ready exports promptly. Preserve the originals, collect all parts of each export and use
the playbook's placement and extraction instructions. If the browser and archive host differ,
transfer the selected files directly to the designated host over the authorized connection and
verify the copy. Keep separate accounts and export dates distinguishable.

Record progress in a gitignored local setup note on the host. For each chosen source keep its state,
request/check time, expected delivery channel, staged path and next action. Omit secrets, signed
download URLs and message content. On resume, reconcile the note with the provider, files and import
status. Existing records can still have a newer export to import.

## Install, import and wait

While providers prepare exports, follow [Host setup](references/host.md) and import ready sources
using their installed `ingestCommand`, requirements and format notes. Read
[Messenger selection](references/messenger.md) when handling multiple Messenger archives or reviewing which
conversations to include. Keep export-only inputs staged. Personal recordings require an external
transcriber that produces the documented handoff artifacts.

Check each import's exit status and source count. Verify a source-filtered search for text, or list
and open a record for structured history such as locations or plays. An empty result needs an
explanation. Diagnose failures on the affected machine using the importer output, source guide
and `pnpm project:doctor` as appropriate. Apply the in-scope fix and verify the retry. Keep other
sources moving while a fix needs credentials, physical access or a consequential user decision.
Bring those remaining actions to the user together.

While requests are outstanding, use the assistant's native background wait or scheduled wake when
available. Set the next check roughly one to two hours out, or use the provider's stated
availability time. On wake, check only the selected providers' export pages or matching notification
emails since the request. Distinguish confirmation mail from a ready download, import arrivals,
update the note, and wait again for the rest. If a request fails, expires or exceeds the provider’s
estimated window, inspect its status and resolve the next action before scheduling another check.
End monitoring when every selected source is verified, retained as export-only, deferred by the
user, or blocked on a named action. Report those outcomes and the next check time for any pending
handoff. If the session cannot wake itself, save the pending work and give one resume instruction.

## Connect the requested assistant

On the archive host, use direct stdio. Inspect existing connections before adding one.

- Codex: `codex mcp add exomem -- pnpm --dir <absolute-checkout> mcp:stdio`
- Claude Code: `claude mcp add exomem -- pnpm --dir <absolute-checkout> mcp:stdio`

For access through exomem.io, explain which imported sources the relay may serve and how
`pnpm exposure:set <source> --local-only` restricts one. When the user chooses relay access,
run `pnpm link:pair` and hand over the approval link and code. Start the link with `pnpm link:start`, or
install a persistent service when requested. Verify `pnpm link:status` and a read from the intended
assistant. See the checkout's `docs/link.md` for service setup and exposure.
