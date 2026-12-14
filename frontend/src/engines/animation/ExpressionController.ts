import type { VRMExpressionManager } from '@pixiv/three-vrm';
import type { StateMotionProfile } from './AvatarStateMachine';

export type AvatarExpressionName =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'relaxed'
  | 'surprised';

export const AVATAR_EXPRESSIONS: readonly AvatarExpressionName[] = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'relaxed',
  'surprised',
] as const;

const EXPRESSION_ALIASES: Record<AvatarExpressionName, readonly string[]> = {
  neutral: ['neutral', 'Neutral'],
  happy: ['happy', 'Happy', 'joy', 'Joy'],
  sad: ['sad', 'Sad', 'sorrow', 'Sorrow'],
  angry: ['angry', 'Angry'],
  relaxed: ['relaxed', 'Relaxed', 'fun', 'Fun'],
  surprised: ['surprised', 'Surprised', 'surprise', 'Surprise'],
};

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * Manages smooth VRM facial expression blending and randomized natural blinking.
 * Coordinates blink intensity with active emotional expressions (e.g. happy/relaxed)
 * and attenuates lip-sync openness when an expression already opens/shapes the mouth.
 */
export class ExpressionController {
  private targetExpression: AvatarExpressionName = 'neutral';
  private targetIntensity = 0.85;

  private readonly weights: Record<AvatarExpressionName, number> = {
    neutral: 0,
    happy: 0,
    sad: 0,
    angry: 0,
    relaxed: 0,
    surprised: 0,
  };

  private readonly resolvedKeys: Partial<Record<AvatarExpressionName, string>> = {};
  private blinkKey: string | null = null;

  // Blink state machine
  private blinkPhase: 'open' | 'closing' | 'opening' = 'open';
  private blinkTimer = 2.4;
  private blinkWeight = 0;
  private doubleBlinkPending = false;

  /**
   * Inspects the VRM expression map once on load so both VRM 0.x and VRM 1.0 presets
   * (including custom VRoid expression casing) resolve cleanly.
   */
  bind(expressionManager: VRMExpressionManager | null | undefined): AvatarExpressionName[] {
    for (const name of AVATAR_EXPRESSIONS) {
      delete this.resolvedKeys[name];
      this.weights[name] = 0;
    }
    this.blinkKey = null;

    if (!expressionManager) {
      return [];
    }

    const availableKeys = Object.keys(expressionManager.expressionMap);
    const availableLookup = new Map<string, string>();
    for (const key of availableKeys) {
      availableLookup.set(key.toLowerCase(), key);
    }

    const supported: AvatarExpressionName[] = [];
    for (const expr of AVATAR_EXPRESSIONS) {
      for (const alias of EXPRESSION_ALIASES[expr]) {
        const direct = expressionManager.getExpression(alias) ? alias : undefined;
        const matched = direct ?? availableLookup.get(alias.toLowerCase());
        if (matched) {
          this.resolvedKeys[expr] = matched;
          supported.push(expr);
          const exprObj = expressionManager.getExpression(matched);
          // Prevent VRM overrideMouth='block' on emotion presets from muting visemes during speech
          if (exprObj && exprObj.overrideMouth === 'block') {
            exprObj.overrideMouth = 'none';
          }
          break;
        }
      }
    }

    this.blinkKey =
      (expressionManager.getExpression('blink') ? 'blink' : undefined) ??
      availableLookup.get('blink') ??
      null;

    return supported;
  }

  setExpression(expression: AvatarExpressionName, intensity = 0.85): void {
    this.targetExpression = expression;
    this.targetIntensity = clamp01(intensity);
  }

  get expression(): AvatarExpressionName {
    return this.targetExpression;
  }

  private scheduleNextBlink(profile: StateMotionProfile): void {
    if (this.doubleBlinkPending) {
      this.doubleBlinkPending = false;
      this.blinkTimer = 0.12;
      return;
    }

    const span = Math.max(0.2, profile.blinkIntervalMax - profile.blinkIntervalMin);
    this.blinkTimer = profile.blinkIntervalMin + Math.random() * span;
    // 16% chance of natural double-blink
    this.doubleBlinkPending = Math.random() < 0.16;
  }

  private updateBlink(delta: number, profile: StateMotionProfile): number {
    if (profile.eyelidsClosed) {
      this.blinkPhase = 'open';
      this.doubleBlinkPending = false;
      const alpha = 1 - Math.exp(-8 * delta);
      this.blinkWeight = this.blinkWeight + (1.0 - this.blinkWeight) * alpha;
      return this.blinkWeight;
    }

    if (this.blinkPhase === 'open') {
      this.blinkTimer -= delta;
      if (this.blinkTimer <= 0) {
        this.blinkPhase = 'closing';
      }
      // Smoothly settle any leftover sleep closure
      if (this.blinkWeight > 0.001) {
        this.blinkWeight = Math.max(0, this.blinkWeight - delta * 8);
      }
    } else if (this.blinkPhase === 'closing') {
      this.blinkWeight = Math.min(1, this.blinkWeight + delta / 0.065);
      if (this.blinkWeight >= 1) {
        this.blinkPhase = 'opening';
      }
    } else {
      this.blinkWeight = Math.max(0, this.blinkWeight - delta / 0.115);
      if (this.blinkWeight <= 0) {
        this.blinkPhase = 'open';
        this.scheduleNextBlink(profile);
      }
    }

    return this.blinkWeight;
  }

  /**
   * Advances expression interpolation + coordinated blinking, writes to VRMExpressionManager,
   * and returns a mouth attenuation factor [0.45..1.0] to prevent viseme clipping.
   */
  update(
    delta: number,
    expressionManager: VRMExpressionManager | null | undefined,
    profile: StateMotionProfile,
    isSpeaking: boolean,
  ): number {
    const blendAlpha = 1 - Math.exp(-7.5 * delta);

    for (const expr of AVATAR_EXPRESSIONS) {
      let target = 0;
      if (expr === this.targetExpression && expr !== 'neutral') {
        // Keep mouth-shaping emotions subtle during speech so visemes drive lip sync cleanly
        let speakingCap = 0.92;
        if (isSpeaking) {
          if (expr === 'surprised') {
            speakingCap = 0.18;
          } else if (expr === 'sad' || expr === 'angry') {
            speakingCap = 0.35;
          } else {
            speakingCap = 0.48;
          }
        }
        target = Math.min(this.targetIntensity, speakingCap);
      }

      const next = this.weights[expr] + (target - this.weights[expr]) * blendAlpha;
      this.weights[expr] = next < 0.001 ? 0 : next;

      const resolvedKey = this.resolvedKeys[expr];
      if (resolvedKey && expressionManager) {
        expressionManager.setValue(resolvedKey, this.weights[expr]);
      }
    }

    const rawBlink = this.updateBlink(delta, profile);
    // Scale blink down when smiling/relaxed already closes eyelids to avoid mesh clipping
    const eyelidOccupancy = this.weights.happy * 0.85 + this.weights.relaxed * 0.55;
    const maxAllowedBlink = profile.eyelidsClosed ? 1.0 : Math.max(0.12, 1.0 - eyelidOccupancy);
    const coordinatedBlink = Math.min(rawBlink, maxAllowedBlink);

    if (this.blinkKey && expressionManager) {
      expressionManager.setValue(this.blinkKey, coordinatedBlink);
    }

    // Attenuate mouth viseme amplitude when expressions already stretch/open the mouth
    const mouthLoad =
      this.weights.surprised * 0.42 +
      this.weights.happy * 0.25 +
      this.weights.sad * 0.18 +
      this.weights.angry * 0.15;
    return Math.max(0.45, 1.0 - mouthLoad);
  }
}
