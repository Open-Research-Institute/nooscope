# Embedding-based similarity

Noöscope maps turn each reply into a list of numbers that capture its meaning (using OpenAI's `text-embedding-3-small`, set in [`server/derive/embed.mjs`](../server/derive/embed.mjs)), then flatten those numbers onto a 2D map so similar replies land near each other.

It is a fast way to find your way around a big thread, not a final verdict on what people think.

| What it does well | Where it breaks down |
| --- | --- |
| **Finds the same point in different words.** Two people making the same argument with different phrasing (or on different platforms) usually land together, which keyword search misses. | **Same topic does not mean agreement.** "I love this" and "I hate this" are about the same thing, so they often land right next to each other. |
| **Handles thousands of replies fast.** You see the main groups in minutes instead of scrolling top-to-bottom and mostly noticing loud or early replies. | **Flat maps bend real distance.** Squashing lots of nuance onto a flat 2D page (UMAP or t-SNE) keeps close neighbors together, but the empty space between far-apart groups is not an exact measurement. |
| **Uses one steady ruler.** Every reply in a map is judged by the same model under the same rules, and the model name is saved so someone else can reproduce the same map. | **Model blind spots.** The model reflects what it was trained on. Everyday English groups cleanly; slang, in-jokes, and less common languages often scatter. Switching models changes the map. |
| **Works across platforms.** Replies from HN, Bluesky, YouTube, Substack, and X can all sit on the same map side by side. | **No thread context.** Each reply is read on its own, so short reactions ("this", "lol") and sarcasm lose their meaning without the post they replied to. |
| | **Needs a paid API.** Hosted models cost credits and depend on an outside provider keeping the model around. |

## Good habits when reading a map

- Use groups to decide **where to read**, not as proof on their own.
- Cross-check with the **Words** tab in the web app (or `nooscope derive lexicon` in the CLI), which uses no AI at all and counts exact words and phrases straight from the raw posts.
- If you're building maps with the CLI and a shape looks strange, try another layout (`-m pca` vs `-m umap`) before reading too much into the geometry. (The web viewer displays whichever layout the map was built with.)
