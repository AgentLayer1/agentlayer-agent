const POPPLER =
  'pdftotext was not found. Install poppler (macOS `brew install poppler`, Linux `poppler-utils`, Windows `winget install --id oschwartz10612.Poppler`), then run this again.';

/**
 * A PDF's text laid out as printed, through poppler's `pdftotext -layout`. Run without blocking, since the MCP server
 * answers other calls while a long PDF is read.
 */
export const pdfText = async (pdf: string): Promise<string> => {
  if (Bun.which('pdftotext') === null) {
    throw new Error(POPPLER);
  }
  const run = Bun.spawn(['pdftotext', '-layout', pdf, '-'], { stdout: 'pipe', stderr: 'pipe' });
  const [text, errors, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited
  ]);
  if (code !== 0) {
    throw new Error(`pdftotext could not read ${pdf}: ${errors.trim()}`);
  }
  return text;
};
