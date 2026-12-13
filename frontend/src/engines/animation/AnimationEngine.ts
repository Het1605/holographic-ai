import type { VRM } from '@pixiv/three-vrm';
import * as THREE from 'three';
import type { AvatarFsmState } from '@/types/events';
import { AvatarStateMachine, type StateMotionProfile } from './AvatarStateMachine';
import {
  computeArmPoseCalibration,
  type ArmPoseCalibration,
} from './armPoseCalibration';
import {
  AVATAR_EXPRESSIONS,
  ExpressionController,
  type AvatarExpressionName,
} from './ExpressionController';
import {
  LipSyncVisemeDriver,
  VRM_VISEMES,
  type VrmVisemeName,
} from './LipSyncVisemeDriver';

export interface AvatarAnimationCapabilities {
  availableExpressions: AvatarExpressionName[];
  availableVisemes: VrmVisemeName[];
  hasLookAt: boolean;
  springBoneCount: number;
}

/**
 * Decoupled Milestone 3 Avatar Animation Engine.
 * Drives procedural idle breathing, weight sway, randomized blinking, natural gaze/head motion,
 * smooth VRM facial expressions, Web Audio lip-sync visemes, and VRM spring-bone physics.
 *
 * Designed to run inside Three.js useFrame with zero React state updates and zero per-frame allocations.
 */
export class AnimationEngine {
  readonly stateMachine: AvatarStateMachine;
  readonly expressions: ExpressionController;
  readonly lipSync: LipSyncVisemeDriver;

  private vrm: VRM | null = null;
  private readonly lookAtTarget = new THREE.Object3D();
  private readonly scratchHeadWorldPos = new THREE.Vector3();

  private armCalibration: ArmPoseCalibration = computeArmPoseCalibration(false);

  // Smoothed procedural pose/gaze accumulators
  private currentGazeX = 0;
  private currentGazeY = 0;
  private saccadeX = 0;
  private saccadeY = 0;
  private saccadeTimer = 1.8;

  private currentHeadPitch = 0;
  private currentHeadYaw = 0;
  private currentHeadRoll = 0;
  private springBonesEnabled = true;

  private stateBeforeSpeech: AvatarFsmState = 'IDLE';

  constructor(options?: {
    onStateChange?: (state: AvatarFsmState) => void;
    onPlaybackStateChange?: (playing: boolean) => void;
  }) {
    this.stateMachine = new AvatarStateMachine('BOOTING', (autoNext) => {
      options?.onStateChange?.(autoNext);
    });
    this.expressions = new ExpressionController();
    this.lipSync = new LipSyncVisemeDriver();

    this.lipSync.setOnPlaybackStateChange((playing) => {
      options?.onPlaybackStateChange?.(playing);
      if (playing) {
        if (this.stateMachine.currentState !== 'SPEAKING') {
          this.stateBeforeSpeech = this.stateMachine.currentState;
          this.stateMachine.transitionTo('SPEAKING');
          options?.onStateChange?.('SPEAKING');
        }
      } else if (this.stateMachine.currentState === 'SPEAKING') {
        const restore = this.stateBeforeSpeech === 'BOOTING' ? 'IDLE' : this.stateBeforeSpeech;
        this.stateMachine.transitionTo(restore);
        options?.onStateChange?.(restore);
      }
    });
  }

  attachVrm(vrm: VRM | null): AvatarAnimationCapabilities {
    this.vrm = vrm;

    if (!vrm) {
      return {
        availableExpressions: [],
        availableVisemes: [],
        hasLookAt: false,
        springBoneCount: 0,
      };
    }

    const isVrm0 = vrm.meta?.metaVersion === '0';
    const leftLower = vrm.humanoid?.getNormalizedBoneNode('leftLowerArm');
    const rightLower = vrm.humanoid?.getNormalizedBoneNode('rightLowerArm');
    this.armCalibration = computeArmPoseCalibration(
      isVrm0,
      leftLower?.position ?? null,
      rightLower?.position ?? null,
    );

    if (vrm.lookAt) {
      vrm.lookAt.autoUpdate = true;
      vrm.lookAt.target = this.lookAtTarget;
    }

    const availableExpressions = this.expressions.bind(vrm.expressionManager);
    const availableVisemes: VrmVisemeName[] = [];
    if (vrm.expressionManager) {
      for (const viseme of VRM_VISEMES) {
        if (vrm.expressionManager.getExpression(viseme)) {
          availableVisemes.push(viseme);
        }
      }
    }

    // Apply initial relaxed standing arm pose immediately before first rendered frame
    this.applyUpperBodyPose(0, 0, this.stateMachine.profile);
    vrm.humanoid?.update();

    const springBoneCount = vrm.springBoneManager ? vrm.springBoneManager.joints.size : 0;

    return {
      availableExpressions,
      availableVisemes,
      hasLookAt: Boolean(vrm.lookAt),
      springBoneCount,
    };
  }

  setState(nextState: AvatarFsmState): void {
    this.stateMachine.transitionTo(nextState);
  }

  setExpression(expression: AvatarExpressionName, intensity = 0.85): void {
    this.expressions.setExpression(expression, intensity);
  }

  setSpringBonesEnabled(enabled: boolean): void {
    this.springBonesEnabled = enabled;
  }

  dispose(): void {
    this.lipSync.dispose();
    this.vrm = null;
  }

  private applyUpperBodyPose(
    elapsedTime: number,
    delta: number,
    profile: StateMotionProfile,
  ): void {
    const humanoid = this.vrm?.humanoid;
    if (!humanoid) return;

    const { xzSign, leftArmZ, rightArmZ, leftDownSign, rightDownSign } = this.armCalibration;

    const breathPhase = elapsedTime * profile.breathingSpeed;
    const breathSine = Math.sin(breathPhase);
    const swayPrimary = Math.sin(elapsedTime * 0.42) * profile.swayAmplitude;
    const swaySecondary = Math.cos(elapsedTime * 0.27) * (profile.swayAmplitude * 0.55);

    const spine = humanoid.getNormalizedBoneNode('spine');
    if (spine) {
      spine.rotation.x = breathSine * (profile.breathingAmplitude * 0.65) * xzSign;
      spine.rotation.z = swayPrimary * xzSign;
      spine.rotation.y = swaySecondary * 0.8;
    }

    const chest = humanoid.getNormalizedBoneNode('chest');
    if (chest) {
      chest.rotation.x = Math.sin(breathPhase - 0.35) * profile.breathingAmplitude * xzSign;
      chest.rotation.z = -swayPrimary * 0.45 * xzSign;
    }

    const upperChest = humanoid.getNormalizedBoneNode('upperChest');
    if (upperChest) {
      upperChest.rotation.x =
        Math.sin(breathPhase - 0.6) * (profile.breathingAmplitude * 0.5) * xzSign;
    }

    // Relaxed shoulders with subtle breathing lift
    const shoulderLift = breathSine * (profile.breathingAmplitude * 0.4);
    const leftShoulder = humanoid.getNormalizedBoneNode('leftShoulder');
    const rightShoulder = humanoid.getNormalizedBoneNode('rightShoulder');
    if (leftShoulder) leftShoulder.rotation.z = leftDownSign * (0.04 - shoulderLift);
    if (rightShoulder) rightShoulder.rotation.z = rightDownSign * (0.04 - shoulderLift);

    // Arms hang naturally beside the body with slight forward hang & breathing counter-sway
    const armCounterSway = Math.sin(elapsedTime * 0.42 - 0.5) * (profile.swayAmplitude * 0.55);
    const leftUpperArm = humanoid.getNormalizedBoneNode('leftUpperArm');
    const rightUpperArm = humanoid.getNormalizedBoneNode('rightUpperArm');
    if (leftUpperArm) {
      leftUpperArm.rotation.z = leftArmZ - leftDownSign * (breathSine * 0.015);
      leftUpperArm.rotation.x = (-0.05 + armCounterSway) * xzSign;
    }
    if (rightUpperArm) {
      rightUpperArm.rotation.z = rightArmZ - rightDownSign * (breathSine * 0.015);
      rightUpperArm.rotation.x = (-0.05 - armCounterSway) * xzSign;
    }

    // Slight natural forward elbow bend (around Y axis, invariant between VRM 0.x and 1.0)
    const leftLowerArm = humanoid.getNormalizedBoneNode('leftLowerArm');
    const rightLowerArm = humanoid.getNormalizedBoneNode('rightLowerArm');
    if (leftLowerArm) leftLowerArm.rotation.y = -0.22;
    if (rightLowerArm) rightLowerArm.rotation.y = 0.22;

    // Keep hands/wrists neutral and relaxed
    const leftHand = humanoid.getNormalizedBoneNode('leftHand');
    const rightHand = humanoid.getNormalizedBoneNode('rightHand');
    if (leftHand) leftHand.rotation.set(0, 0, 0);
    if (rightHand) rightHand.rotation.set(0, 0, 0);

    // Head & neck subtle organic motion (delta == 0 on initial attach snap)
    const neck = humanoid.getNormalizedBoneNode('neck');
    const head = humanoid.getNormalizedBoneNode('head');
    const nod =
      profile.headNodAmplitude > 0
        ? Math.sin(elapsedTime * 4.2) * profile.headNodAmplitude +
          Math.sin(elapsedTime * 2.5) * (profile.headNodAmplitude * 0.45)
        : 0;

    const targetPitch =
      (profile.headPitchOffset + nod + Math.sin(elapsedTime * 0.55) * 0.015) * xzSign;
    const targetYaw = Math.sin(elapsedTime * 0.34) * profile.headYawAmp + this.saccadeX * 0.12;
    const targetRoll =
      (profile.headRollOffset + Math.cos(elapsedTime * 0.41) * (profile.swayAmplitude * 0.9)) *
      xzSign;

    const headAlpha = delta > 0 ? 1 - Math.exp(-5.0 * delta) : 1;
    this.currentHeadPitch += (targetPitch - this.currentHeadPitch) * headAlpha;
    this.currentHeadYaw += (targetYaw - this.currentHeadYaw) * headAlpha;
    this.currentHeadRoll += (targetRoll - this.currentHeadRoll) * headAlpha;

    if (neck) {
      neck.rotation.x = this.currentHeadPitch * 0.38;
      neck.rotation.y = this.currentHeadYaw * 0.35;
      neck.rotation.z = this.currentHeadRoll * 0.35;
    }
    if (head) {
      head.rotation.x = this.currentHeadPitch * 0.62;
      head.rotation.y = this.currentHeadYaw * 0.65;
      head.rotation.z = this.currentHeadRoll * 0.65;
    }
  }

  private updateGaze(
    delta: number,
    pointerX: number,
    pointerY: number,
    profile: StateMotionProfile,
  ): void {
    const vrm = this.vrm;
    if (!vrm?.lookAt) return;

    this.saccadeTimer -= delta;
    if (this.saccadeTimer <= 0) {
      this.saccadeTimer = 1.6 + Math.random() * 2.6;
      if (profile.gazeMode === 'wander') {
        this.saccadeX = (Math.random() - 0.5) * 0.32;
        this.saccadeY = (Math.random() - 0.5) * 0.16;
      } else {
        this.saccadeX = (Math.random() - 0.5) * 0.08;
        this.saccadeY = (Math.random() - 0.5) * 0.05;
      }
    }

    let targetX = 0;
    let targetY = 0;
    if (profile.gazeMode === 'wander') {
      targetX = pointerX * 0.55 + this.saccadeX;
      targetY = pointerY * 0.32 + this.saccadeY;
    } else if (profile.gazeMode === 'user') {
      targetX = pointerX * 0.35 + this.saccadeX;
      targetY = pointerY * 0.22 + this.saccadeY;
    } else if (profile.gazeMode === 'thinking_up') {
      targetX = 0.42 + this.saccadeX * 0.5;
      targetY = 0.34;
    } else {
      targetX = 0;
      targetY = -0.35;
    }

    const gazeAlpha = 1 - Math.exp(-6.5 * delta);
    this.currentGazeX += (targetX - this.currentGazeX) * gazeAlpha;
    this.currentGazeY += (targetY - this.currentGazeY) * gazeAlpha;

    const headNode = vrm.humanoid?.getNormalizedBoneNode('head');
    if (headNode) {
      headNode.getWorldPosition(this.scratchHeadWorldPos);
    } else {
      this.scratchHeadWorldPos.set(0, 0.72, 0);
    }

    this.lookAtTarget.position.set(
      this.scratchHeadWorldPos.x + this.currentGazeX,
      this.scratchHeadWorldPos.y + this.currentGazeY,
      this.scratchHeadWorldPos.z + 2.4,
    );
    this.lookAtTarget.updateMatrixWorld();
  }

  /**
   * Per-frame animation tick called from R3F useFrame.
   * Zero allocations, zero React setState calls.
   */
  update(rawDelta: number, elapsedTime: number, pointerX = 0, pointerY = 0): void {
    const delta = Math.min(Math.max(rawDelta, 0), 0.05);
    const vrm = this.vrm;
    if (!vrm) return;

    this.stateMachine.update(delta);
    const profile = this.stateMachine.profile;

    this.updateGaze(delta, pointerX, pointerY, profile);
    this.applyUpperBodyPose(elapsedTime, delta, profile);

    const isSpeaking = this.stateMachine.currentState === 'SPEAKING' || this.lipSync.playing;
    const mouthAttenuation = this.expressions.update(
      delta,
      vrm.expressionManager,
      profile,
      isSpeaking,
    );
    this.lipSync.update(delta, vrm.expressionManager, mouthAttenuation);

    if (this.springBonesEnabled) {
      vrm.update(delta);
    } else {
      vrm.humanoid?.update();
      vrm.lookAt?.update(delta);
      vrm.expressionManager?.update();
      vrm.nodeConstraintManager?.update();
    }
  }
}

export { AVATAR_EXPRESSIONS, type AvatarExpressionName };
