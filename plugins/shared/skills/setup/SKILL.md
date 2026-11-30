---
name: setup
description: Install a self-hosted Exomem, request and import the user's chosen platform exports, resume pending imports, or connect an assistant to the archive.
---

# Set up Exomem

Help the user take custody of their data and make it searchable on their chosen archive host.
Run the work yourself and verify the result for each selected source. Interrupt the user only for
decisions or actions that need them. For a source addition, connection or resumed run, start at the
first unfinished step in scope.

## Check where setup can run

Choose the next step based on where the user's session is running.

- **ChatGPT web, hosted Dot or hosted Claude Duet.** Exomem needs a computer that can stay online
  to run the database and embedding service. Direct the user to open ChatGPT Work or Claude Cowork
  in the desktop app, or to open local Codex or Claude Code. Give them the prompt
  **Use the Exomemory setup skill to set up Exomem on this computer.**
  Carry over any other named assistant, host, revision and source choices. End the handoff there.
- **Regular chat in ChatGPT desktop.** Hand the task to Work with computer use on this computer
  using available handoff tools. If the session has no such tools, tell the user to select
  ChatGPT → Work in the desktop app and give them the prompt above with their choices.
- **Desktop ChatGPT Work or Claude Cowork, local Codex, Claude Code, Hermes, OpenClaw or another agent with computer access.**
  “Set up Exomem” means the current computer unless the user names another host. Check the model
  and specifications first. Confirm the intended host if it looks unsuitable, for example a laptop
  that regularly sleeps or a machine with insufficient memory. Otherwise, continue discovery
  immediately through the local terminal, a terminal opened with computer use,
  or SSH to the explicitly named host. If access to that host is unavailable, ask for the specific missing access.
  Determine installation state from the host itself.

## Show setup progress

When you can work on the archive host, start discovery immediately. Include a compact Markdown
checklist in the first reply reporting what you found and carry it through every subsequent setup answer,
including questions, waits, handoffs, resumed runs and the final report. Use stable labels and
update the status symbols and details in place.

- ⏳ Confirm the host and check system requirements
- ⏳ Identify missing dependencies and confirm any major system changes
- ⏳ Select data sources
- ⏳ Request exports and backups
- ⏳ Install Exomem and verify the database and embeddings
- ⏳ Import selected sources
- ⏳ Connect the requested assistant

Mark a stage ✅ when its stated outcome is verified. Add a few words beside an open stage
to show what is happening, the next check or the specific action needed from the user. Stages
can overlap. Mark the request stage complete once providers accept the requests, device
collections have started, and any export-only files are staged.

While selection is open, nest one short, comma-separated list per source type under **Select data
sources**. Use the selected revision's `docs/sources.md` to cover all available choices within
scope (e.g. messages, notes, recordings, listening history and location). Mark inputs found on
this host, sources that need an external tool and export-only choices.

Once the user chooses, remove the selection lists. Show each selected source exactly once, with
a short status under its current stage (request or import).

- **Request and collect exports and backups.** Keep a source here until the provider accepts the request or the device collection starts.
- **Import and verify the selected sources.** Move an importable source here after acceptance, even while email confirmation or delivery is pending. Local files start here.
  Use one status per line, such as “needs confirmation email,” “awaiting export,” “downloading
  part 2 of 3,” “transcribing,” “activating records,” or “✅ verified.”

If a source is blocked or the user defers it, record that on its existing line. On resume,
reconcile each line with the local setup note, the files on the host and the provider's status.
Run the service checks in [Host setup](references/host.md#verify-embeddings-before-bulk-import)
before resuming imports or promising assistant access.

## Discover the host and sources

- **Source discovery on a fresh host.** Use the native file tools first, including PowerShell on
  Windows before installing WSL. Read `docs/sources.md` from the selected revision, fetching
  that file directly if the checkout is missing. Identify the archive owner's existing desktop
  account. An SSH login or sandbox identity may have a different home. Use the owner's authorized
  workspace and known folders for discovery and staging. If a folder is outside the session's
  access, include the folder picker or permission the owner needs in the handoff. Resolve their
  Documents, Downloads and Desktop folders. Inspect likely subfolders such as Sound Recordings
  and Quick Share, folders the user named, and clearly labelled export, vault or Exomem staging
  folders directly under the owner's home as well as in the workspace. Inspect these folders a few
  levels deep for snapshots and directories of Markdown notes. A staged vault can lack both an
  Obsidian app registration and a `.obsidian` directory. Only iff unclear, offer plausible matches by folder and
  count. Repeat discovery in the owner's context if access changes. Offer loose recordings as
  candidates.
- **Host and checkout.** Check the OS, available disk, RAM, GPU and installed prerequisites.
  Follow [Host setup](references/host.md) to locate an existing installation and choose a suitable
  runtime. A missing runtime is an installation task. Continue source discovery and prepare the
  recommended install alongside it. When an existing checkout's dependencies are ready,
  `pnpm --silent sources:status --json` reports staged exports and imported counts.
  A null count means the database could not be contacted. Check browser control, background waits, access to user's email inbox/inboxes configured with each platform account. Consider both your connectors, machine mail apps, and browser webmail for email access.
- **Likely sources.** Use the conversation, available assistant memory and relevant connected
  sources to find prior choices or platforms the user has mentioned. Keep lookups focused on open
  choices and honor stated exclusions. If Exomem is serving its synthetic demo, use the user's
  own context for recommendations.

## Brief the user and choose sources

After discovery, offer local imports and fresh exports together. Make the first question about
the sources the user wants, including sources that require a new download or device backup.
Ground the choices in what you found on this host. Highlight the recommended sources in the
checklist and give the proposed scope (which account, export or date range) and a short reason.
For example, suggest importing a detected vault while a chat export is being prepared. Mention a
hardware constraint only if it changes the plan.

Collect outstanding choices in one turn. Offer source multi-select when supported. Explain how
to enable any missing access needed for the proposed sources. Alongside those choices,
describe any major host change you recommend, why it is needed and its impact (such as enabling
virtualization, installing a Linux distribution or provisioning a VM, and a possible restart).
Ask for confirmation of that plan and any restart timing still needed. Let the user select sources
even if they defer the host change. Reuse approvals already given for the specific change.

After confirmation, perform the install with the platform's available permissions. If a step
genuinely needs the user, hand off just that action and resume from the observed machine state.
Start selected browser exports while the installation is pending. Request exports, check delivery
notifications or transfer personal files only after the user says yes to those sources and actions.
An explicit request supplies that authorization. If the sources and host changes are already
agreed, continue directly.

## Request and collect

Start the slow exports first. Follow each selected source’s playbook (`pnpm sources:guide <key>`
after installation). Reuse complete exports unless the user wants a refresh. Open the official
export pages together in the user's visible browser. Check for pending requests, submit the rest
with the chosen profile, date range and importable format, and verify acceptance. Collect the tabs
with steps that you are not allowed do on your own (eg. some agents are not allowed to do like logins), one handoff to minimize user disruptions.

Whenever you have grouped all blocking user actions available at the time, use your
question tool, if available, eg. `request_user_input_async` in Codex, for making the request
clear to the user. Name the window, action and completion choice. If connecting mail or browser control would let you do it and simplify the remainign flow for the user, offer that option too. Keep the turn active for the reply while doing independent work, and if the user has not replied by the time you run
out of otherwork such that you must end your turn, repeat the question(s)/requests as the last paragraph in your reply to make it clear for the user.

With email access, find the confirmation for this provider, account and request,
verify the destination, follow the routine export confirmation and check the provider status.

If browser control is unavailable, give the direct links and remaining clicks. A signed-in browser
can check delivery when email access is unavailable.

For a device export, use the computer or phone holding the data. Batch physical steps such as
connecting and trusting an iPhone with the other handoffs, then run the exporter on the backup
computer. Check a completed iPhone backup for each selected phone source. Follow the matching source guides for WhatsApp, Apple Messages and Location Log etc.
While waiting on any step(s), proactively advance the next actionable source. For a missing vault, offer a folder picker or guide the owner to the vault location on their other device.

Download ready exports promptly. Preserve the originals, collect all parts of each export and use
the playbook's placement and extraction instructions. If the browser and archive host differ,
transfer the selected files directly to the designated host over the authorized connection and
verify the copy. Keep separate accounts and export dates distinguishable.

Record progress in a gitignored local setup note on the host. For each chosen source keep its state,
request/check time, expected delivery channel, staged path and next action. Omit secrets, signed
download URLs and message content. On resume, reconcile the note with the provider, files and import
status. Existing records can still have a newer export to import.

## Install, import and wait

While providers prepare exports, reuse the discovered checkout or clone the verified release or
requested revision into the default location. Ask about a location only if discovery leaves a
real choice between existing archives. Follow [Host setup](references/host.md) and import ready
sources using their installed `ingestCommand`, requirements and format notes. Read
[Messenger selection](references/messenger.md) when handling multiple Messenger archives or reviewing which
conversations to include. Keep export-only inputs staged. For recordings, reuse existing v2
transcripts first. For selected loose audio, use an available local transcriber and follow the
recording guide to convert its timed segments with `pnpm prepare:recording`. Verify one
clip before processing the rest. For Telegram, wait for the full Desktop JSON and media directory
to finish copying before the dry run.

Wait for persistence and activation after embeddings reach 100%. Check the import's exit status
and source count. Verify a source-filtered search for text or list and open a record for structured
history such as locations or plays. Verify a live read through the requested assistant once paired.
Report missing media or partial device coverage. Investigate empty results before marking a source verified. Diagnose failures on the affected machine using the importer output, source guide
and `pnpm project:doctor` as appropriate. Apply the in-scope fix and verify the retry. Keep other
sources moving while a fix needs credentials, physical access or a consequential user decision.
Bring those remaining actions to the user together.

While requests are outstanding, use the assistant's native background wait or scheduled wake when
available. Check one hour after the request, then twice at two-hour intervals, then eight times every six
hours, and then on daily intervals. Prefer a provider's explicit availability time. Save the next due time per provider and combine due checks in a single wake. On wake, check only the selected providers' export pages or matching notification
emails since the request. Distinguish confirmation mail from a ready download, import arrivals,
update the note, and wait again for the rest. If a request fails, expires or exceeds the provider’s
estimated window, inspect its status and resolve the next action before scheduling another check.
Cancel provider timers once all deliveries are accounted for. End monitoring when each source
is verified, retained as export-only, deferred by the user, or blocked on a named action. Report those outcomes and the next check time for any pending
handoff. If the session cannot wake itself, save the pending work and give one resume instruction.

## Connect the requested assistant

Carry the user's intended assistant through any desktop handoff. For setup started in ChatGPT,
use the relay with the Exomem account the user just connected. Check `pnpm link:status`
and reuse an existing pairing to that account. For a requested direct connection on the archive
host, inspect the existing MCP configuration and use stdio.

- Codex: `codex mcp add exomem -- pnpm --dir <absolute-checkout> mcp:stdio`
- Claude Code: `claude mcp add exomem -- pnpm --dir <absolute-checkout> mcp:stdio`

If the requested exomem.io connection still needs pairing, run `pnpm link:pair`. Open the link
in the owner's browser when available, verify the device page and proceed to link. Otherwise give the user the link and code. Start the link with `pnpm link:start` or
install a persistent service when requested. Verify `pnpm link:status` and a read from the intended
assistant. See the checkout's `docs/link.md` for service setup and exposure.
