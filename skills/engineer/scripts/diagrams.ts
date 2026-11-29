interface Diagram {
  label: string;
  source: string;
}

/** The elements a page's Mermaid sits in; the pages' own scripts draw exactly these. */
export const DIAGRAM_SELECTOR = 'pre.diagram';

/**
 * The Mermaid in a parsed page's diagram blocks, as the browser will read them, and an error for each block holding
 * markup instead of escaped text.
 */
export const pageDiagrams = (root: ParentNode): { errors: string[]; diagrams: Diagram[] } => {
  const boxes = [...root.querySelectorAll(DIAGRAM_SELECTOR)].map((box, index) => ({ label: `diagram ${index + 1}`, box }));
  return {
    errors: boxes.flatMap(({ label, box }) =>
      [...box.childNodes].some((node) => node.nodeType !== node.TEXT_NODE)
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
