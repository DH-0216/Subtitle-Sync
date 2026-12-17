export interface TrackLanguageOption {
  value: string
  label: string
}

const CORE_TRACK_LANGUAGES: readonly TrackLanguageOption[] = [
  { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
  { value: 'ja', label: 'Japanese' }
]

const EXTRA_EXTRACT_TRACK_LANGUAGES: readonly TrackLanguageOption[] = [
  { value: 'si', label: 'Sinhala' },
  { value: 'ta', label: 'Tamil' },
  { value: 'hi', label: 'Hindi' }
]

export const EXTRACT_TRACK_OPTIONS: readonly TrackLanguageOption[] = [
  { value: 'en', label: 'English (Primary / Fallback to Default)' },
  { value: 'auto', label: 'Default / Primary Track' },
  { value: 'all', label: 'All Text Tracks (Extract All)' },
  ...CORE_TRACK_LANGUAGES,
  ...EXTRA_EXTRACT_TRACK_LANGUAGES
]

export const EMBEDDED_TRACK_OPTIONS: readonly TrackLanguageOption[] = [
  { value: 'en', label: 'English (Primary)' },
  { value: 'auto', label: 'Auto / Default Track' },
  ...CORE_TRACK_LANGUAGES
]
