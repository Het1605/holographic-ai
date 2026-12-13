import { create } from 'zustand';
import type { AvatarFsmState, DisplayProfile } from '@/types/events';

interface HoloState {
  backendConnected: boolean;
  aiProvider: string;
  displayProfile: DisplayProfile;
  avatarState: AvatarFsmState;
  lastResponseText: string;
  setBackendStatus: (connected: boolean, aiProvider: string) => void;
  setDisplayProfile: (profile: DisplayProfile) => void;
  setAvatarState: (state: AvatarFsmState) => void;
  setLastResponseText: (text: string) => void;
}

export const useHoloStore = create<HoloState>((set) => ({
  backendConnected: false,
  aiProvider: 'mock',
  displayProfile: 'STANDARD_2D',
  avatarState: 'BOOTING',
  lastResponseText: 'HOLO AI Stage Initialized — Milestone 1 Scaffold Ready.',
  setBackendStatus: (backendConnected, aiProvider) => set({ backendConnected, aiProvider }),
  setDisplayProfile: (displayProfile) => set({ displayProfile }),
  setAvatarState: (avatarState) => set({ avatarState }),
  setLastResponseText: (lastResponseText) => set({ lastResponseText }),
}));
