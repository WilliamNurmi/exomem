# data/

Your raw exports live here, one folder per source (`data/facebook/`, `data/whatsapp/`, ...).
`pnpm sources:status` shows which folders hold an export, and `pnpm sources:guide <key>`
explains how to request one and where to put it.

Nothing in this folder is committed: `.gitignore` excludes everything except this file and
the `.gitkeep` placeholders that keep the folders in a fresh clone. Format notes for each
source are in `docs/sources/<source>/`.
