# Twitter / X

**Capture method:** bookmarklet (`Noöscope`, built from `src/bookmarklet.js` + `scraper.js` via `scripts/build-bookmarklet.mjs`, published from `index.html`).

When clicked on a logged-in X tab, `scraper.js` passively listens to X's GraphQL responses (`api.x.com/graphql/...` and `/i/api/graphql/...`) via `fetch` and `XMLHttpRequest` as it scrolls, and passes them into `graphqlToMessages.js`. Tweets already rendered on screen before the bookmarklet was clicked are picked up via a lightweight DOM fallback (supporting both X's current `div[role="article"]` layout and the older `article[data-testid="tweet"]` layout) and upgraded whenever GraphQL data arrives for the same tweet ID.

**Files:**
- `graphqlToMessages.js` — pure, zero-browser parser from X GraphQL JSON → Contract 1 `{ messages, report }`. Extracts true reply trees (`reply_to_results.rest_id` / `in_reply_to_status_id_str` → `parent`/`children`), untruncated long posts (`note_tweet`), shared URLs (`url_entities` / `entities.urls`), counts, quote-tweet IDs, and `conversationId`, while skipping promoted ads.
- `scraper.js` — browser bookmarklet shell (GraphQL listener, scrolling, overlay, DOM fallback, JSON export).

**Supported pages:** single post, home timeline, profile (tweets/replies/likes), search, bookmarks, lists, communities (including a profile's communities tab).

**Notes:**
- Tweets captured via GraphQL get true nested `parent`/`children` reply threading and full metadata (`urls`, `replyToTweetId`, `conversationId`, `quotedTweetId`).
- Tweets that were already loaded before clicking the bookmarklet (and never re-fetched via GraphQL while scrolling) fall back to DOM capture; `report` records how many came from GraphQL (`fromGraphQL`) vs. DOM fallback (`fromDomFallback`) and how many replies were linked (`threaded`).
