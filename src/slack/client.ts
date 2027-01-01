/**
 * Slack Web API client — read-only, minimal surface, one workspace per call.
 *
 * Only the methods we need (`conversations.list`, `conversations.info`, `conversations.history`,
 * `conversations.replies`, `users.info`, `search.messages`, `auth.test`). No write methods exposed. Every call names
 * the workspace (`team`) whose sign-in it reads with. Cursor-paginates collection endpoints.
 */
import { request, type ApiResponse, type AuthTestResponse } from './api';
import { accessToken } from './oauth';
import type { SlackChannel, SlackMessage, SlackUser } from './types';

const call = async <T extends ApiResponse>(
  team: string,
  method: string,
  params: Record<string, string | number> = {}
): Promise<T> => request<T>(await accessToken(team), method, params);

export const authTest = (team: string): Promise<AuthTestResponse> => call<AuthTestResponse>(team, 'auth.test');

interface ConversationsListResponse extends ApiResponse {
  channels: SlackChannel[];
}

export const listChannels = async (team: string): Promise<SlackChannel[]> => {
  const page = async (cursor: string): Promise<SlackChannel[]> => {
    const data = await call<ConversationsListResponse>(team, 'conversations.list', {
      types: 'public_channel,private_channel',
      exclude_archived: 'true',
      limit: 1000,
      ...(cursor ? { cursor } : {})
    });
    const next = data.response_metadata?.next_cursor ?? '';
    const members = data.channels.filter((channel) => channel.is_member);
    return next ? [...members, ...(await page(next))] : members;
  };
  return page('');
};

interface ConversationsInfoResponse extends ApiResponse {
  channel: SlackChannel;
}

export const conversationsInfo = async (team: string, channelId: string): Promise<SlackChannel> =>
  (await call<ConversationsInfoResponse>(team, 'conversations.info', { channel: channelId })).channel;

interface HistoryResponse extends ApiResponse {
  messages: SlackMessage[];
  has_more: boolean;
}

export const history = async (
  team: string,
  channelId: string,
  options: { oldest?: number; limit?: number } = {}
): Promise<SlackMessage[]> =>
  (
    await call<HistoryResponse>(team, 'conversations.history', {
      channel: channelId,
      limit: options.limit ?? 100,
      ...(options.oldest ? { oldest: options.oldest } : {})
    })
  ).messages;

interface RepliesResponse extends ApiResponse {
  messages: SlackMessage[];
}

/** The whole thread, oldest first: Slack pages from the start, so its newest replies are on the last page. */
export const thread = async (team: string, channelId: string, threadTs: string): Promise<SlackMessage[]> => {
  const page = async (cursor: string): Promise<SlackMessage[]> => {
    const data = await call<RepliesResponse>(team, 'conversations.replies', {
      channel: channelId,
      ts: threadTs,
      limit: 200,
      ...(cursor ? { cursor } : {})
    });
    const next = data.response_metadata?.next_cursor ?? '';
    return next ? [...data.messages, ...(await page(next))] : data.messages;
  };
  return page('');
};

interface UsersInfoResponse extends ApiResponse {
  user: SlackUser;
}

export const userInfo = async (team: string, userId: string): Promise<SlackUser> =>
  (await call<UsersInfoResponse>(team, 'users.info', { user: userId })).user;

export interface SearchMatch extends SlackMessage {
  channel?: { id: string; name: string; is_im?: boolean; is_mpim?: boolean };
  permalink?: string;
}

interface SearchMessagesResponse extends ApiResponse {
  messages: { matches: SearchMatch[]; total: number };
}

/**
 * The newest matches in channels, and whether Slack holds more than it sent. Its search also returns direct messages,
 * which the pack never reads, so they're left out.
 */
export const searchMessages = async (
  team: string,
  query: string,
  count = 50
): Promise<SearchMessagesResponse['messages'] & { more: boolean }> => {
  const { messages } = await call<SearchMessagesResponse>(team, 'search.messages', {
    query,
    count,
    sort: 'timestamp',
    sort_dir: 'desc'
  });
  return {
    total: messages.total,
    matches: messages.matches.filter(({ channel }) => !channel?.is_im && !channel?.is_mpim),
    more: messages.total > messages.matches.length
  };
};
