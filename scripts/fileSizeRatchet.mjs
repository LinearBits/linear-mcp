export const MAX_PRODUCTION_FILE_LINES = 600;

/**
 * Shrink-only baseline of production files that exceed MAX_PRODUCTION_FILE_LINES.
 * Entries may only decrease or be removed; new files must stay within the cap.
 */
export const FILE_SIZE_RATCHET = {};
