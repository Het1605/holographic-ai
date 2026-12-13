import type { AvatarFsmState } from '@/types/events';

export type GazeMode = 'user' | 'wander' | 'thinking_up' | 'sleep_down';

export interface StateMotionProfile {
  breathingSpeed: number;
  breathingAmplitude: number;
  swayAmplitude: number;
  headPitchOffset: number;
  headRollOffset: number;
  headYawAmp: number;
  headNodAmplitude: number;
  gazeMode: GazeMode;
  eyelidsClosed: boolean;
  blinkIntervalMin: number;
  blinkIntervalMax: number;
}

const STATE_PROFILES: Record<AvatarFsmState, StateMotionProfile> = {
  BOOTING: {
    breathingSpeed: 1.5,
    breathingAmplitude: 0.018,
    swayAmplitude: 0.008,
    headPitchOffset: -0.04,
    headRollOffset: 0.0,
    headYawAmp: 0.02,
    headNodAmplitude: 0.0,
    gazeMode: 'user',
    eyelidsClosed: false,
    blinkIntervalMin: 2.2,
    blinkIntervalMax: 4.0,
  },
  IDLE: {
    breathingSpeed: 1.35,
    breathingAmplitude: 0.022,
    swayAmplitude: 0.018,
    headPitchOffset: 0.0,
    headRollOffset: 0.015,
    headYawAmp: 0.045,
    headNodAmplitude: 0.0,
    gazeMode: 'wander',
    eyelidsClosed: false,
    blinkIntervalMin: 2.4,
    blinkIntervalMax: 5.6,
  },
  LISTENING: {
    breathingSpeed: 1.45,
    breathingAmplitude: 0.02,
    swayAmplitude: 0.01,
    headPitchOffset: -0.045,
    headRollOffset: 0.055,
    headYawAmp: 0.02,
    headNodAmplitude: 0.012,
    gazeMode: 'user',
    eyelidsClosed: false,
    blinkIntervalMin: 2.8,
    blinkIntervalMax: 5.8,
  },
  THINKING: {
    breathingSpeed: 1.15,
    breathingAmplitude: 0.018,
    swayAmplitude: 0.012,
    headPitchOffset: -0.06,
    headRollOffset: -0.07,
    headYawAmp: 0.03,
    headNodAmplitude: 0.0,
    gazeMode: 'thinking_up',
    eyelidsClosed: false,
    blinkIntervalMin: 3.2,
    blinkIntervalMax: 6.2,
  },
  SPEAKING: {
    breathingSpeed: 1.75,
    breathingAmplitude: 0.026,
    swayAmplitude: 0.022,
    headPitchOffset: -0.015,
    headRollOffset: 0.025,
    headYawAmp: 0.055,
    headNodAmplitude: 0.038,
    gazeMode: 'user',
    eyelidsClosed: false,
    blinkIntervalMin: 2.2,
    blinkIntervalMax: 4.8,
  },
  REACTING: {
    breathingSpeed: 1.85,
    breathingAmplitude: 0.025,
    swayAmplitude: 0.02,
    headPitchOffset: 0.06,
    headRollOffset: 0.04,
    headYawAmp: 0.04,
    headNodAmplitude: 0.08,
    gazeMode: 'user',
    eyelidsClosed: false,
    blinkIntervalMin: 2.0,
    blinkIntervalMax: 4.2,
  },
  SLEEP: {
    breathingSpeed: 0.85,
    breathingAmplitude: 0.03,
    swayAmplitude: 0.005,
    headPitchOffset: 0.14,
    headRollOffset: 0.03,
    headYawAmp: 0.008,
    headNodAmplitude: 0.0,
    gazeMode: 'sleep_down',
    eyelidsClosed: true,
    blinkIntervalMin: 5.0,
    blinkIntervalMax: 8.0,
  },
};

export interface StateTransitionOptions {
  /** Optional automatic transition back to IDLE after duration (used by BOOTING/REACTING). */
  autoReturnAfterSec?: number;
}

/**
 * Deterministic Animation State Machine for HOLO AI.
 * Decoupled from React and Three.js so future voice (M4) and AI (M5)
 * layers can drive state transitions directly.
 */
export class AvatarStateMachine {
  private _currentState: AvatarFsmState = 'BOOTING';
  private _stateElapsed = 0;
  private _autoReturnTimer: number | null = 1.1;
  private _onAutoTransition?: (nextState: AvatarFsmState) => void;

  constructor(
    initialState: AvatarFsmState = 'BOOTING',
    onAutoTransition?: (nextState: AvatarFsmState) => void,
  ) {
    this._currentState = initialState;
    this._onAutoTransition = onAutoTransition;
    this._autoReturnTimer = initialState === 'BOOTING' ? 1.1 : null;
  }

  get currentState(): AvatarFsmState {
    return this._currentState;
  }

  get stateElapsed(): number {
    return this._stateElapsed;
  }

  get profile(): StateMotionProfile {
    return STATE_PROFILES[this._currentState];
  }

  setOnAutoTransition(cb?: (nextState: AvatarFsmState) => void): void {
    this._onAutoTransition = cb;
  }

  transitionTo(nextState: AvatarFsmState, options?: StateTransitionOptions): boolean {
    if (this._currentState === nextState && options?.autoReturnAfterSec === undefined) {
      return false;
    }

    this._currentState = nextState;
    this._stateElapsed = 0;

    if (options?.autoReturnAfterSec !== undefined) {
      this._autoReturnTimer = options.autoReturnAfterSec;
    } else if (nextState === 'BOOTING') {
      this._autoReturnTimer = 1.1;
    } else if (nextState === 'REACTING') {
      this._autoReturnTimer = 1.25;
    } else {
      this._autoReturnTimer = null;
    }

    return true;
  }

  /**
   * Advances state timer and triggers deterministic auto-return (BOOTING/REACTING -> IDLE).
   */
  update(delta: number): AvatarFsmState {
    this._stateElapsed += delta;

    if (this._autoReturnTimer !== null && this._stateElapsed >= this._autoReturnTimer) {
      this._autoReturnTimer = null;
      this._currentState = 'IDLE';
      this._stateElapsed = 0;
      this._onAutoTransition?.('IDLE');
    }

    return this._currentState;
  }
}
