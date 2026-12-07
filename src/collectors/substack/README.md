# Substack

**Capture method:** command line: `scripts/collect-substack.mjs` (or `npm run collect:substack`). No key needed.
The same code (`collect.js`) runs in a browser page too, through a relay, because Substack's API sends no CORS headers.

**Supported input:** one publication, as its address in any form people paste: `name.substack.com`,
`example.com` (a custom domain), `https://www.example.com`, or a post link on it. A bare custom domain whose
API only answers on `www.` is retried there. `--max <n>` stops after n free essays.

```
npm run collect:substack                                  # shows the help
npm run collect:substack -- name.substack.com             # every free essay, newest first
npm run collect:substack -- example.com --max 20          # the 20 newest free essays
```

**What it calls:** two Substack endpoints that substack.com's own pages use (not a documented API):
- `GET /api/v1/archive?sort=new&limit=25&cursor=…`: the post list, 25 at a time (Substack refuses more), with no text.
- `GET /api/v1/posts/<slug>`: one post, with `body_html`.

So a run makes one request per page of the list, plus one per free essay.

**Output:** a standard collector export (`docs/spec.md`). One message per essay:
- `text`: the title, subtitle and body as plain text (`htmlToText.js`: paragraphs kept, images, embeds and Substack's subscribe/share widgets dropped).
- `author`: the first byline. `timestamp`: the publish date.
- `metadata`: `sourceUrl`, `title`, `subtitle`, `slug`, `type`, `wordcount`, `likes` (reactions), `commentCount`.

The file also has a `report` section: requests made, posts listed and kept, and every skipped post with its reason.
The file is read back after writing to confirm it is a valid export.

**Skipped:** paid posts (`audience` other than `everyone`). The API only returns a preview of them,
which would put a few sentences on the map as if they were the essay. Posts with no text are skipped too.

**Not yet:** comments on posts.

**Embedding:** essays are often longer than the embedding model's input limit (about 8k tokens per text). As agreed on issue #5, Substack output isn't meant for the embedding step for now; word counts (lexicon) are the analysis for it.

**Limits:** Substack rate-limits without publishing the limit (one request every 0.5 s got `429` after about 70 requests). Requests go one at a time, starting 1 s apart; each `429` doubles the gap, up to 8 s. `429`/`503` and dropped connections are retried up to 5 times. A large publication takes a while: one request per free essay.

**Stopping part-way:** the file is saved as the run goes, after every page of the list (25 posts), and marked `"complete": false` until the run ends. Each save goes to a temporary file that is renamed into place, so the file is always a whole export, never half of one.
- The site keeps refusing, or the connection keeps dropping: what was collected is saved, `stoppedEarly` gives the reason, exit code 1.
- Ctrl+C (or `SIGTERM`/`SIGHUP`): what was collected is saved, `stoppedEarly` is `interrupted (SIGINT)`, exit code 130.
- Killed outright or the power goes: the file holds the last checkpoint, so at most one page of essays is lost.
