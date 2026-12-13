const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How much of a folder's conversation text goes in at each depth, in bytes. Text past a budget falls to the next tier
 * down, and past the last one it is left out and counted.
 */
export const BUDGET = {
  FULL: 400_000,
  SUMMARY: 600_000,
  MESSAGES: 200_000
} as const;

export const RECENT_MS = 30 * DAY_MS;
export const MIDDLE_MS = 180 * DAY_MS;

/**
 * The share of a raw transcript that is conversation text rather than tool output and metadata, measured across 92 of
 * one machine's Claude Code transcripts (405 MB raw, 7.1 MB text). Only the scan's rough estimate uses it.
 */
export const TEXT_SHARE = 0.018;

/**
 * Above this estimate a move is large enough to warn about the usage it will take the first time.
 */
export const LARGE_TOKENS = 500_000;

/**
 * Tokens for the text a move hands the model: about four bytes a token, plus a quarter for what the compile and the
 * summaries write back.
 */
export const estimateTokens = (bytes: number): number => Math.ceil((bytes / 4) * 1.25);

/**
 * At most what the tiers can take from a folder, so a huge folder's estimate is its import's ceiling, not its size.
 */
export const roughTextBytes = (rawBytes: number): number =>
  Math.min(Math.round(rawBytes * TEXT_SHARE), BUDGET.FULL + BUDGET.SUMMARY + BUDGET.MESSAGES);
