// US-66: what a recording in a song can be. Score has the same limits.

/** Megabytes, as people count them. */
export const RECORDING_LIMIT = 100;
export const RECORDING_SECONDS = 300;

export const isRecording = (name: string): boolean => /\.wav$/i.test(name);
/** Why a file is too large, or null. */
export const tooLargeRecording = (bytes: number): string | null =>
  bytes <= RECORDING_LIMIT * 1e6
    ? null
    : `A recording can have at most ${RECORDING_LIMIT} MB. This file has ${Math.ceil(bytes / 1e6)} MB.`;
