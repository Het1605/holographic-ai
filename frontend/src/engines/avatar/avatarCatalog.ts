export interface AvatarModelEntry {
  id: string;
  name: string;
  vrmVersion: '0.x' | '1.0';
  modelUrl: string;
  author: string;
  licenseLabel: string;
  description: string;
  source?: 'bundled' | 'custom';
  fileSizeLabel?: string;
}

export interface AvatarAccessoriesState {
  hairVisible: boolean;
  outfitAccent: boolean;
}

export interface AvatarAppearanceSettings {
  selectedAvatarId: string;
  holoOpacity: number;
  holoTintHex: string;
  rimIntensity: number;
  scanlineIntensity: number;
  accessories: AvatarAccessoriesState;
}

export const DEFAULT_AVATAR_APPEARANCE: AvatarAppearanceSettings = {
  selectedAvatarId: 'aria-vrm1',
  holoOpacity: 0.92,
  holoTintHex: '#00f0ff',
  rimIntensity: 1.0,
  scanlineIntensity: 0.35,
  accessories: {
    hairVisible: true,
    outfitAccent: true,
  },
};

export const AVATAR_CATALOG: readonly AvatarModelEntry[] = [
  {
    id: 'aria-vrm1',
    name: 'Aria (VRM 1.0)',
    vrmVersion: '1.0',
    modelUrl: '/models/holo_sample_vrm1.vrm',
    author: 'pixiv Inc.',
    licenseLabel: 'VRM 1.0 Public License (Commercial Allowed)',
    description: 'Stylized anime avatar conforming to VRM 1.0 specification.',
  },
  {
    id: 'rei-vrm0',
    name: 'Rei (VRM 0.x)',
    vrmVersion: '0.x',
    modelUrl: '/models/holo_sample_vrm0.vrm',
    author: 'jin (VRoid)',
    licenseLabel: 'VRoid Sample Permissive (Commercial Allowed)',
    description: 'Classic stylized VRoid anime avatar conforming to VRM 0.x specification.',
  },
] as const;

export const HOLO_TINT_PRESETS: readonly { label: string; hex: string }[] = [
  { label: 'Holo Cyan', hex: '#00f0ff' },
  { label: 'Electric Blue', hex: '#0077ff' },
  { label: 'Ice Azure', hex: '#7fe8ff' },
  { label: 'Mint Pulse', hex: '#00ffb3' },
];
