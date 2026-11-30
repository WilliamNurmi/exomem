# Getting WhatsApp history

## Local iPhone backup

1. Connect the iPhone by USB to the computer making the backup. Unlock it and approve **Trust** on the phone if prompted. Open **Apple Devices** on Windows or **Finder** on Mac, select the phone and open **General**. [Windows backup guide](https://support.apple.com/en-us/108967) · [Mac backup guide](https://support.apple.com/en-us/108796)
2. Use the manual **Back Up Now** action for a local backup while preserving the scheduled backup preference. Check for growing backup files. If the transfer stalls, bring Apple Devices into view and check whether the phone needs unlocking. Wait for the last backup time to update. Under **Manage Backups**, right-click the completed backup and choose **Show in Explorer** or **Show in Finder**. Select the folder containing `Manifest.plist`, `Manifest.db` and `Status.plist`. [Locate a backup](https://support.apple.com/en-us/108809)
3. From a checkout on the computer holding the backup, give the exporter that folder. In WSL, `wslpath -u 'C:\path\to\backup'` converts the Explorer path for the Linux shell. An encrypted backup prompts privately for its backup password in an interactive terminal. The exporter reads the manifest and stages WhatsApp files. If the consumer app's `ChatStorage.sqlite` is missing, use an individual chat export. [Encrypted backup reader](https://github.com/jsharkey13/iphone_backup_decrypt)

   ```sh
   pnpm export:whatsapp "/path/to/completed backup"
   ```

   When the archive host is elsewhere, stage to a fresh data directory on the backup computer and transfer the resulting `whatsapp/ios/` store directly to the host. The launcher loads the checkout's `.env`, so preserve the per-run data directory explicitly. Keep the full phone backup on the computer that made it.

   ```sh
   EXOMEM_DX_PRESERVE_ENV_KEYS=DATA_DIR DATA_DIR="/path/to/fresh staging" pnpm export:whatsapp "/path/to/completed backup"
   ```

4. Run `pnpm ingest:whatsapp --dry-run` for counts, then `pnpm ingest:whatsapp` to import. The configured embedding endpoint receives transcript text. For local ingestion, use the local embedding service.

The source directory defaults to `data/whatsapp/`. The exporter stores database files and their SQLite sidecars, available media and supporting WhatsApp content in `ios/objects/` by SHA-256. Each completed snapshot has a file inventory in `ios/snapshots/`. The importer reads the most recently staged inventory at `ios/snapshot.json`. Identical file content shares one local copy. Repeating the two commands imports a later backup. To preview an earlier snapshot, pass its inventory file to `pnpm ingest:whatsapp --source-dir="/path/to/ios/snapshots/<sha256>.json" --dry-run`.

## Individual chats

On Android or iPhone, open a conversation, select **Export chat**, choose **Without media**, save the result and unzip it. Pass the transcript or its directory to `pnpm ingest:whatsapp --source-dir="/path/to/chat exports"`. This workflow exports one conversation at a time. WhatsApp's account information report covers account settings and metadata. [WhatsApp export instructions](https://faq.whatsapp.com/1180414079177245/)

## Android device backups

A separate tool, WhatsApp-Chat-Exporter, can read supported Android backups with the matching owner-held key and produce JSON or HTML. Exomem's Android input is the per-chat text export. [Upstream exporter](https://github.com/KnugiHK/WhatsApp-Chat-Exporter)
