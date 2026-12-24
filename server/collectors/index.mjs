import { sourceKeyFromUrl } from '../lib/keys.mjs';
import { collect as collectHackerNews } from './hackernews/collect.mjs';
import { collect as collectBluesky } from './bluesky/collect.mjs';
import { collect as collectYoutube } from './youtube/collect.mjs';
import { collect as collectSubstack } from './substack/collect.mjs';
import { collect as collectCommunityArchive } from './communityarchive/collect.mjs';

const COLLECTORS = {
    hackernews: collectHackerNews,
    bluesky: collectBluesky,
    youtube: collectYoutube,
    substack: collectSubstack,
    x: collectCommunityArchive,
    communityarchive: collectCommunityArchive,
};

export async function collectUrl(url, options = {}) {
    const { collector, key } = sourceKeyFromUrl(url, options);
    const fn = COLLECTORS[collector];
    if (!fn) throw new Error(`No server collector registered for "${collector}".`);
    const snapshot = await fn({ url, ...options });
    return { collector, key, snapshot };
}
