/** Output caps for ffmpeg, so a crafted input cannot fill the drive (F15, F16, F19). */
export const MAX_WAV_BYTES = 2_000_000_000 // about 17 hours of 16 kHz mono audio
export const MAX_SRT_BYTES = 50_000_000
