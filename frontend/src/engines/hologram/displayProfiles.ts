import type { DisplayProfile } from '@/types/events';

export interface DisplayProfileConfig {
  id: DisplayProfile;
  label: string;
  backgroundHex: string;
  bloomIntensity: number;
}

export const DISPLAY_PROFILES: Record<DisplayProfile, DisplayProfileConfig> = {
  STANDARD_2D: {
    id: 'STANDARD_2D',
    label: 'Standard 2D HUD',
    backgroundHex: '#040811',
    bloomIntensity: 0.42,
  },
  PEPPERS_GHOST_QUAD: {
    id: 'PEPPERS_GHOST_QUAD',
    label: "Pepper's Ghost (Future M10)",
    backgroundHex: '#000000',
    bloomIntensity: 0.5,
  },
  TRANSPARENT_OLED: {
    id: 'TRANSPARENT_OLED',
    label: 'Transparent OLED (Future M10)',
    backgroundHex: '#000000',
    bloomIntensity: 0.45,
  },
  HOLO_FAN_POLAR: {
    id: 'HOLO_FAN_POLAR',
    label: 'Holo Fan Polar (Future M10)',
    backgroundHex: '#000000',
    bloomIntensity: 0.55,
  },
};
