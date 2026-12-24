import { buildSnapshot } from '../../lib/format.mjs';
import { fetchThreadForUrl } from './api.mjs';
import { threadToMessages } from './threadToMessages.mjs';

export async function collect({ url, onLog }) {
    const thread = await fetchThreadForUrl(url, onLog);
    const messages = threadToMessages(thread);
    return buildSnapshot({ collector: 'hackernews', source: url.trim() }, messages);
}
