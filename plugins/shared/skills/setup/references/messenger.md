# Select Messenger conversations

For Messenger, separate export dates from ZIP parts that belong to the same
download. Process exports oldest first so a later export can preserve earlier
messages and names. Check the installed importer's `--help` for
`--list-threads` and `--thread-ids-file`. With those options available, run
`pnpm --silent ingest:messenger --list-threads --metadata-archive-path=<zip>`
for each metadata archive. This local preview shows conversation metadata.

When a folder mixes personal chats and unsolicited groups, or titles are
generic, offer a thread-level review. Show the title, folder, message count,
participant count, known participant matches, and a short reason to include,
skip, or ask. Check for two-way conversation and overlap with accepted direct
chats. A familiar name in a large group is weak evidence. A deleted-account
label or a short conversation can still belong to someone the user knows.
Use earlier titles and matches for the same thread ID across exports. Keep
counts per export so overlapping history is counted once in each. Show message
excerpts only when the user asks for examples.

Apply the user's choices by stable thread ID. Save the chosen IDs as a local
JSON array of strings and pass `--thread-ids-file=<file>` to each import.
The file is the complete selection for that run, including any intended inbox
chats. Skip an archive if it contains none of the chosen IDs. On an older
checkout, inspect ZIP thread metadata locally and tell the user which approved
chats need a release with selective import support.
