import { JSDOM } from 'jsdom';

interface Diagram {
  label: string;
  source: string;
}

const TEXT_NODE = 3;

/**
 * The Mermaid in a page's `<pre class="diagram">` blocks, as the browser will read them, and an error for each block
 * holding markup instead of escaped text.
 */
export const pageDiagrams = (html: string): { errors: string[]; diagrams: Diagram[] } => {
  const boxes = [...new JSDOM(html).window.document.querySelectorAll('pre.diagram')].map((box, index) => ({
    label: `diagram ${index + 1}`,
    box
  }));
  return {
    errors: boxes.flatMap(({ label, box }) =>
      [...box.childNodes].some((node) => node.nodeType !== TEXT_NODE)
        ? [`${label} holds raw markup; write < as &lt; inside a diagram (e.g. &lt;br/&gt;)`]
        : []
    ),
    diagrams: boxes.map(({ label, box }) => ({ label, source: box.textContent ?? '' }))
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
