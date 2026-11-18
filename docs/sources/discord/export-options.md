Export options for Discord account data (whole-account)

Best overall (official + broadest coverage): Discord “Data Package” export

This is the only Discord-supported way to export your account’s data in one bundle.

How to export
	1.	Discord (desktop/browser): User Settings → Data & Privacy → Request your data → Request Data (you can choose which categories to include).
	2.	Discord (mobile): Settings → Data & Privacy → Request all of my data.
	3.	Discord emails a download link (request can take up to 30 days; the link stays active for 30 days).

Export format
	•	Delivered as a ZIP containing JSON files.
	•	Top-level categories include (at least): Account, Activity/Activities, Messages, Servers, Ads, Support Tickets.

Message export details (important)
	•	The messages folder contains all messages you have sent on Discord.
	•	Messages are split into folders by DMs, Group DMs, and server channels, keyed by Channel ID, with a mapping file from Channel ID → channel name.
	•	Each channel folder includes:
	•	a JSON describing where the messages were sent (guild/channel for servers; channel + user IDs for DMs), and
	•	a JSON transcript of your messages including message ID, timestamp, contents, attachments (CDN links).

Limitations
	•	Not a full conversation transcript: it includes only messages you sent, not messages sent to you.
	•	Deleted messages are excluded (if you deleted it, it won’t appear).
	•	Attachments aren’t bundled as files; you get CDN links (availability depends on whether the asset still exists).
	•	Server coverage is time-of-request dependent: it includes servers you’re a member of at request time (and some recently departed servers), so leaving before requesting can omit a server.
	•	Doesn’t include certain communications that happen outside the app (e.g., support / Trust & Safety correspondence).
	•	Manual process + latency (up to 30 days) and email-link delivery.

⸻

Alternatives (mainly for full chat transcripts)

1) API export via a bot (good for servers you control; not “whole account”)

What you can get
	•	Full message history in channels the bot can access, by paginating GET /channels/{channel.id}/messages (up to 100 messages per request, requires permissions like VIEW_CHANNEL and READ_MESSAGE_HISTORY).

Key limitations
	•	Not whole-account: won’t give you your account settings, relationships, etc.
	•	DMs aren’t your DMs: bots can read DMs sent to the bot, but cannot read your private DMs with other users.
	•	Message content access is constrained: without the Message Content privileged intent, many message fields (content, attachments, embeds, etc.) can be empty for non-mention messages.
	•	Rate limits apply; you must paginate and respect Discord rate limiting.

When this is best: exporting one or a few servers you own/admin, where you can add a bot and enable the correct intents.

⸻

2) Third-party exporters (best for “complete chat logs”, still not “whole account”)

The most widely used open-source option is DiscordChatExporter.

What it offers
	•	Exports message history from DMs, group chats, and server channels.
	•	Output formats include HTML, TXT, CSV, JSON and can optionally download referenced media for offline viewing.
	•	Supports authentication via user token or bot token.

Key limitations / risk
	•	To export your DMs, these tools typically rely on user-token automation, which Discord explicitly forbids as “self-bots” and can result in account termination.
	•	Still not a whole-account export (mostly messages + media, not the full account bundle you get from the Data Package).

When this is best: if you prioritise full conversation transcripts over ToS safety and can accept the associated risk; or if you use bot-token mode for servers you control.

⸻

Bottom line recommendation
	•	If you want the closest thing to “export my Discord account in whole”: use the Discord Data Package export (ZIP of JSON).
	•	If you need full conversational context (messages from others too): the Data Package alone won’t do it; you’d need a server-by-server bot export (where feasible) or a third-party chat exporter (higher completeness, higher policy risk).