import { buildSnapshot } from '../../lib/format.mjs';
import { fetchThreadForUrl } from './api.mjs';
import { threadToMessages } from './threadToMessages.mjs';

export async function collect({ url, includeNestedReplies = false, onLog }) {
    const thread = await fetchThreadForUrl(url, onLog);
    const messages = threadToMessages(thread, { includeNestedReplies });
    return buildSnapshot({ collector: 'bluesky', source: url.trim() }, messages);
}
