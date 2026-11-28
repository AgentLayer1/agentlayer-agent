import { unescapeHtml } from '../../../src/status/html-primitives';

interface Diagram {
  label: string;
  source: string;
}

const DIAGRAM_BLOCK = /<pre\b[^>]*class=(["'])[^"']*\bdiagram\b[^"']*\1[^>]*>([\s\S]*?)<\/pre>/gi;

/**
 * The Mermaid in a page's `<pre class="diagram">` blocks, decoded, and an error for each block holding raw markup.
 */
export const pageDiagrams = (html: string): { errors: string[]; diagrams: Diagram[] } => {
  const blocks = [...html.matchAll(DIAGRAM_BLOCK)].map((match, index) => ({ label: `diagram ${index + 1}`, raw: match[2] ?? '' }));
  return {
    errors: blocks.flatMap(({ label, raw }) =>
      /<[a-z/!]/i.test(raw) ? [`${label} holds raw markup; write < as &lt; inside a diagram (e.g. &lt;br/&gt;)`] : []
    ),
    diagrams: blocks.map(({ label, raw }) => ({ label, source: unescapeHtml(raw) }))
  };
};

/** One error line per diagram that Mermaid can't parse, prefixed with its label. */
export const diagramErrors = async (diagrams: Diagram[]): Promise<string[]> => {
  if (!diagrams.length) {
    return [];
  }
  const { parseMermaid } = await import('../../mermaid/scripts/validate');
  const results = await Promise.all(
    diagrams.map(async ({ label, source }) => {
      const result = await parseMermaid(source);
      return result.ok ? null : `${label}: diagram doesn't parse: ${result.error}`;
    })
  );
  return results.filter((result): result is string => result !== null);
};
