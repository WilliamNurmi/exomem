# Getting Telegram history

Use Telegram Desktop for a whole-account export or open one conversation and choose **Export chat history** from its menu. On macOS the cross-platform client is called **Telegram Lite** in the App Store. [Telegram Lite](https://apps.apple.com/app/id946399090) · [Telegram Desktop](https://desktop.telegram.org/)

1. Open **Settings → Advanced → Export Telegram data**.
2. Select the wanted chats and media, set the per-file limit, and choose **Machine-readable JSON**. Account information supplies your native account ID. A whole-account export of public groups and channels includes your own messages. Device-specific Secret Chats stay on their originating device.
3. Start the export. A new Desktop session may require confirmation from another device or a 24-hour wait. When the wait expires, reopen the same app, confirm the pending request and click **Export**.
4. Wait for completion. Keep the entire export directory, including `result.json` and the media subdirectories. Use a fresh directory for each export. The data layout and the export menu are documented by Telegram. [Export schema](https://core.telegram.org/import-export) · [Export timing](https://bugs.telegram.org/c/60/3)

## Other acquisition methods

Telegram’s authenticated Takeout API supports paged history and media downloads. An acquisition client starts a session using `account.initTakeoutSession`, wraps requests with `invokeWithTakeout` and closes it with `account.finishTakeoutSession`. It manages login, rate limits and its own archive format. The Exomem importer expects the Desktop directory layout. [Takeout API](https://core.telegram.org/api/takeout)

The Bot API exposes messages visible to a particular bot. Whole-account acquisition uses an authenticated user session. [Bot API](https://core.telegram.org/bots/api)
