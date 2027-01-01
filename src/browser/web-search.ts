/**
 * Web search MCP tool (web_search): Perplexity's Search API, or Google through SerpAPI when that is the only key.
 */
import { serpSearch } from '@/seo/serpapi';
import { secret } from '@/shared/env';
import { log } from '@/shared/log';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { untrusted } from '@/shared/untrusted';
import { z } from 'zod';
import { fetchSignal } from '@/shared/call-signal';

const ENDPOINT = 'https://api.perplexity.ai/search';

/** The keys it searches with, the first one set winning. */
export const SEARCH_KEYS = ['PERPLEXITY_API_KEY', 'SERPAPI_KEY'] as const;

/**
 * Passed to the server beside a job that has no search of its own. Elsewhere a SerpAPI key, bought for search results in
 * SEO work, is never spent on a search the host does itself.
 */
export const NO_HOST_SEARCH_FLAG = '--no-host-search';

interface PerplexityRawResponse {
  id?: string;
  server_time?: string | null;
  results?: Array<{
    title?: string;
    url?: string;
    snippet?: string;
    date?: string | null;
    last_updated?: string | null;
  }>;
}

interface PerplexityRequestBody {
  query: string;
  max_results: number;
  max_tokens_per_page: number;
  search_recency_filter?: 'hour' | 'day' | 'week' | 'month' | 'year';
  search_domain_filter?: string[];
  country?: string;
}

interface SearchQuery {
  readonly query: string;
  readonly max_results?: number;
  readonly recency?: 'hour' | 'day' | 'week' | 'month' | 'year';
  readonly domains?: readonly string[];
  readonly country?: string;
}

/** The same question for Google: the window in `tbs`, and the sites in the query, where Google reads them. */
export const googleParams = ({
  query,
  max_results = 10,
  recency,
  domains,
  country
}: SearchQuery): Record<string, string> => ({
  q: domains?.length ? `${query} (${domains.map((domain) => `site:${domain}`).join(' OR ')})` : query,
  num: String(max_results),
  ...(recency ? { tbs: `qdr:${recency[0]}` } : {}),
  ...(country ? { gl: country.toLowerCase() } : {})
});

const searchGoogle = async (key: string, asked: SearchQuery): Promise<string> => {
  const raw = await serpSearch(key, googleParams(asked));
  const results = (raw.organic_results ?? []).slice(0, asked.max_results ?? 10).map((item) => ({
    title: item.title ?? '',
    url: item.link ?? '',
    snippet: item.snippet ?? '',
    date: item.date ?? null
  }));
  log.info(`serpapi "${asked.query}" results=${results.length}${asked.recency ? ` recency=${asked.recency}` : ''}`);
  return untrusted(
    `serpapi:${asked.query}`,
    JSON.stringify({ query: asked.query, result_count: results.length, results }, null, 2)
  );
};

export const tools: ToolDef[] = [
  defineTool({
    name: 'web_search',
    description:
      'Search the web via Perplexity, or, in a run whose host has no search of its own, Google when the home has only a SerpAPI key. Returns a ranked list of {title, url, snippet, date} — no AI synthesis. Best for news, fact-finding, source discovery. Supports recency + domain filters.',
    inputSchema: {
      query: z.string(),
      max_results: z.number().int().min(1).max(20).optional().describe('1–20, default 10'),
      recency: z.enum(['hour', 'day', 'week', 'month', 'year']).optional().describe('Time-window filter'),
      domains: z.array(z.string()).max(20).optional().describe('Restrict to these domains (max 20)'),
      country: z.string().length(2).optional().describe('ISO 3166-1 alpha-2 country code'),
      max_tokens_per_page: z.number().int().min(256).max(4096).optional().describe('Defaults to 1024')
    },
    handler: async ({ query, max_results, recency, domains, country, max_tokens_per_page }) => {
      const key = await secret('PERPLEXITY_API_KEY');
      if (!key) {
        const serpKey = process.argv.includes(NO_HOST_SEARCH_FLAG) ? await secret('SERPAPI_KEY') : undefined;
        if (serpKey) {
          return searchGoogle(serpKey, { query, max_results, recency, domains, country });
        }
        throw new Error(
          "PERPLEXITY_API_KEY env var not set. It is optional: use the host's built-in web search instead, and go without when it has none."
        );
      }

      const body: PerplexityRequestBody = {
        query,
        max_results: max_results ?? 10,
        max_tokens_per_page: max_tokens_per_page ?? 1024
      };
      if (recency) body.search_recency_filter = recency;
      if (domains?.length) body.search_domain_filter = domains;
      if (country) body.country = country;

      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: fetchSignal()
      });
      const text = await res.text();
      if (!res.ok) {
        let detail = text.slice(0, 400);
        try {
          const parsed = JSON.parse(text) as { error?: { message?: string } | string };
          const msg = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message;
          if (msg) detail = msg;
        } catch {
          // keep truncated
        }
        throw new Error(`perplexity search failed (${res.status}): ${detail}`);
      }

      const raw = JSON.parse(text) as PerplexityRawResponse;
      const trimmed = {
        query,
        result_count: raw.results?.length ?? 0,
        results: (raw.results ?? []).map((r) => ({
          title: r.title ?? '',
          url: r.url ?? '',
          snippet: r.snippet ?? '',
          date: r.date ?? r.last_updated ?? null
        }))
      };

      log.info(`perplexity "${query}" results=${trimmed.result_count}${recency ? ` recency=${recency}` : ''}`);
      return untrusted(`perplexity:${query}`, JSON.stringify(trimmed, null, 2));
    }
  })
];
