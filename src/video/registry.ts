import { explainroo } from './adapters/explainroo';
import { isReady, type VideoEngine, type VideoKind, type VideoPart } from './contract';
import { film } from './film';

/** The third-party engines, in the order routing prefers them. */
const ADAPTERS: readonly VideoEngine[] = [explainroo];

export const ENGINES: readonly VideoEngine[] = [...ADAPTERS, film];

/** What the Video pack needs: the film's parts, which every video uses, then each adapter's as optional extras. */
export const videoParts = (): VideoPart[] => [
  ...film.parts(),
  ...ADAPTERS.flatMap((adapter) => adapter.parts().map((part) => ({ ...part, label: `${adapter.label}: ${part.label}`, optional: true })))
];

export const engineById = (id: string): VideoEngine => {
  const engine = ENGINES.find((candidate) => candidate.id === id);
  if (!engine) {
    throw new Error(`No video engine "${id}"; there are ${ENGINES.map((candidate) => candidate.id).join(', ')}.`);
  }
  return engine;
};

export const engineOf = (dir: string): VideoEngine => {
  const engine = ENGINES.find((candidate) => candidate.owns(dir));
  if (!engine) {
    throw new Error(`${dir} isn't a video project yet; create it with video_new first.`);
  }
  return engine;
};

export interface Route {
  engine: VideoEngine;
  /** An adapter made for this kind that isn't set up yet, which the wizard offers to set up. */
  waiting?: VideoEngine;
}

/** The first ready adapter that serves `kind`, else the built-in film, naming an adapter that would fit once set up. */
export const route = (kind: VideoKind, adapters: readonly VideoEngine[] = ADAPTERS): Route => {
  const serving = adapters.filter((adapter) => adapter.kinds.includes(kind));
  const ready = serving.find((adapter) => isReady(adapter.parts()));
  if (ready) {
    return { engine: ready };
  }
  const [waiting] = serving;
  return waiting ? { engine: film, waiting } : { engine: film };
};
