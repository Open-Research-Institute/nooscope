import { buildSnapshot } from '../../lib/format.mjs';
import { parseYoutubeVideoUrl, fetchAllCommentsForVideo } from './api.mjs';
import { commentsToMessages } from './commentsToMessages.mjs';

export async function collect({ url, apiKey = process.env.YOUTUBE_API_KEY, includeReplies = false, onLog }) {
    const videoId = parseYoutubeVideoUrl(url);
    const data = await fetchAllCommentsForVideo(videoId, apiKey, { includeReplies, onLog });
    const messages = commentsToMessages(data);
    return buildSnapshot({ collector: 'youtube', source: url.trim() }, messages);
}
