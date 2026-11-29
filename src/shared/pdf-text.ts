const POPPLER =
  'pdftotext was not found. Install poppler (macOS `brew install poppler`, Linux `poppler-utils`, Windows `winget install --id oschwartz10612.Poppler`), then run this again.';

/**
 * A PDF's text laid out as printed, through poppler's `pdftotext -layout`.
 */
export const pdfText = (pdf: string): string => {
  if (Bun.which('pdftotext') === null) {
    throw new Error(POPPLER);
  }
  const run = Bun.spawnSync(['pdftotext', '-layout', pdf, '-']);
  if (!run.success) {
    throw new Error(`pdftotext could not read ${pdf}: ${run.stderr.toString().trim()}`);
  }
  return run.stdout.toString();
};
