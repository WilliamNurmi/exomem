# Export options for Twitter/X account data

## Recommended approach

Use the **official X account archive as the canonical raw export**, then **supplement it with the official X API v2 for bookmarks and optional incremental refreshes**.

Why this is the best fit for Exomem:

- The account archive is the broadest first-party custody export and is the best baseline for **own posts/replies, likes, DMs, media, followers/following, lists, and account metadata**.
- The official archive is a **ZIP containing HTML and machine-readable data**.
- The official API is still useful, but not as the only source:
  - **Bookmarks** are available via the official API and should be treated as **API-first**.
  - API-based export is better for **incremental sync** later.
  - Pure API export is weaker for a first backfill because the standard **user posts timeline is capped at the 3,200 most recent posts**, and the DM lookup endpoints are documented as returning **recent** DM events only.

## Coverage summary

| Data | Official account archive | Official API | Recommended source |
| --- | --- | --- | --- |
| Own tweets / replies | Yes | Yes | Archive baseline; API for deltas / optional backfill |
| Likes | Yes | Yes | Archive baseline; API optional delta |
| Bookmarks | Not documented in archive output; assume no until validated on a real sample | Yes (`GET /2/users/{id}/bookmarks`) | API |
| DMs | Yes | Partial (`GET /2/dm_events` and conversation endpoints; recent lookup) | Archive baseline |

## Export steps

### 1) Official account archive (baseline export)

1. On X.com: **More → Settings and privacy → Your account → Download an archive of your data**.
2. Confirm the password and request the archive.
3. When the email / in-app notification arrives, download the ZIP.
4. Keep the ZIP unchanged as the **raw custody artifact**.
5. Extract the ZIP for ingestion and schema inspection.

### 2) Official API v2 supplement (bookmarks + optional deltas)

1. Create an X developer app.
2. Enable **OAuth 2.0 Authorization Code with PKCE**.
3. Request at minimum these scopes:
   - `tweet.read`
   - `users.read`
   - `like.read`
   - `bookmark.read`
   - `dm.read`
   - `offline.access`
4. Resolve the authenticated user ID.
5. Export these collections as paginated raw JSON:
   - **Own posts / replies:** `GET /2/users/{id}/tweets`
     - replies are included unless `exclude=replies` is used
   - **Likes:** `GET /2/users/{id}/liked_tweets`
   - **Bookmarks:** `GET /2/users/{id}/bookmarks`
   - **DMs (optional supplement only):** `GET /2/dm_events` and/or conversation-scoped DM endpoints
6. Persist each raw JSON response page as-is for reprocessing.

### 3) Optional public post backfill beyond the 3,200 timeline cap

If the user has more than 3,200 authored posts and you need older **public** posts, use **Full-Archive Search** as a supplement, for example:

- `GET /2/tweets/search/all?query=from:<username>`
- add operators as needed, e.g. `is:reply`, date bounds, language filters

This is a supplement for public posts only. It is **not** a replacement for the account archive.

## Export format

### Account archive

Expect a **ZIP** containing:

- a browser-viewable archive UI
- machine-readable account data files (HTML + data bundle)
- media folders for posts / DMs where applicable

Common archive layouts seen in real exports include files/folders such as:

- `tweets.js`
- `tweet-headers.js`
- `like.js`
- `direct-messages.js`
- `direct-messages-group.js`
- `direct-message-headers.js`
- `tweets_media/`
- `direct_messages_media/`
- `direct_messages_group_media/`
- `manifest.js`

Practical ingestion note: treat the archive schema as **versioned and drift-prone**. Do not hardcode only one filename set without a fallback; use the manifest / first sample export to lock down the parser.

### API export

Expect standard paginated **JSON** responses with shapes like:

- `data`
- `includes`
- `meta.next_token` / `meta.previous_token`

Useful current page sizes / limits:

- posts timeline: up to **100** posts per page
- liked posts: up to **100** per page
- bookmarks: up to **100** per page
- DM events: up to **100** per page
- full-archive search: up to **500** posts per request

## Limitations / gotchas

1. **Bookmarks are the main gap in the archive-first path.**
   The current Help Center article describing the archive contents does not document bookmarks, so plan on capturing them through the API.

2. **Pure API export is not sufficient as the only backfill path.**
   The standard user posts timeline only returns the **3,200 most recent** authored posts.

3. **DM API coverage is weaker than archive coverage.**
   The DM lookup endpoint is documented as returning **recent** DM events, so DMs should be treated as **archive-first**.

4. **API access is billable and rate-limited.**
   X API access is currently **pay-per-usage**, with endpoint-level rate limits.

5. **Full-Archive Search is only for public posts.**
   Use it only as a supplement to recover older authored posts beyond the timeline cap.

6. **Archive schema can change over time.**
   Plan to validate the parser against the first real sample export before locking in filenames and record mapping.

## Preliminary ingestion recommendation

For the first Twitter/X ingestion milestone:

- **Raw artifact of record:** official account archive ZIP
- **Normalised baseline:** parse archive posts, likes, DMs, participants, and media
- **API supplement:** bookmarks + optional delta sync for posts/likes/bookmarks
- **Future automation:** consider Account Activity / webhooks later for near-real-time incremental capture

## Sources consulted

Official:

- X Help: *How to access and download your X data*
- X API docs: *OAuth 2.0 Authorization Code Flow with PKCE*
- X API docs: *Get Posts*
- X API docs: *Get liked Posts*
- X API docs: *Get Bookmarks*
- X API docs: *Get DM events*
- X API docs: *Timelines integration guide*
- X API docs: *Search Posts / Full-Archive Search*
- X API docs: *Pricing*
- X API docs: *Rate Limits*
- X API docs: *V2 Account Activity API*

Archive format references used only to infer likely file/folder names from real exports:

- `seramo/twitter-archive-docs`
- `andlabs` gist: *a twitter archive file listing*
