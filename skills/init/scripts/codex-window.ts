/** How large a context window a model can have, from the catalog Codex keeps of its models. */
import { readFileSync } from 'node:fs';
import { isRecord, valueAt } from '../../../src/shared/json-block';

interface CatalogModel {
  slug: string;
  visibility?: string;
  priority?: number;
  context_window?: number;
  max_context_window?: number;
}

const asModels = (catalog: unknown): CatalogModel[] =>
  Array.isArray(catalog)
    ? catalog.filter((item): item is CatalogModel => isRecord(item) && typeof item.slug === 'string')
    : [];

/** The models in Codex's own catalog cache; none before Codex first runs, or when the cache doesn't parse. */
export const catalogModels = (path: string): CatalogModel[] => {
  try {
    return asModels(valueAt(JSON.parse(readFileSync(path, 'utf-8')), 'models'));
  } catch {
    return [];
  }
};

interface LargerWindow {
  slug: string;
  base: number;
  max: number;
  /** 90% of the window, the headroom Codex itself leaves before compacting. */
  compactAt: number;
}

/** The window of a model whose catalog entry goes past the default Codex gives it. */
const largerWindowOf = (model: CatalogModel | undefined): LargerWindow | undefined => {
  const max = model?.max_context_window;
  const base = model?.context_window ?? max;
  return model && typeof max === 'number' && typeof base === 'number' && max > base
    ? { slug: model.slug, base, max, compactAt: Math.round(max * 0.9) }
    : undefined;
};

/** The two keys that give a model its whole window; none when its default is already that. */
export const contextWindowKeys = (slug: string, models: CatalogModel[]): Record<string, number> => {
  const larger = largerWindowOf(models.find((item) => item.slug === slug));
  return larger ? { model_context_window: larger.max, model_auto_compact_token_limit: larger.compactAt } : {};
};
