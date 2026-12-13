import { useEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { VRM } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { animationBridge } from '@/engines/animation/animationBridge';
import { AnimationEngine } from '@/engines/animation/AnimationEngine';
import { useHoloStore } from '@/store/holoStore';
import { AVATAR_CATALOG } from './avatarCatalog';
import {
  applyAvatarAppearance,
  enhanceVrmForHologram,
  tickHoloAvatarUniforms,
  type EnhancedAvatarHandles,
} from './holoAvatarMaterial';
import { VrmLoaderService } from './VrmLoaderService';

const TARGET_AVATAR_HEIGHT = 1.56;

/**
 * Normalizes avatar scale, orientation (+Z forward), and standing origin
 * so any VRM 0.x/1.0 character stands centered inside the projection beam.
 */
function normalizeAvatarPlacement(vrm: VRM): void {
  vrm.scene.position.set(0, 0, 0);
  vrm.scene.scale.setScalar(1);
  vrm.scene.updateMatrixWorld(true);

  const rawBox = new THREE.Box3().setFromObject(vrm.scene);
  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);

  const scaleFactor = rawSize.y > 0.01 ? TARGET_AVATAR_HEIGHT / rawSize.y : 1;
  vrm.scene.scale.setScalar(scaleFactor);
  vrm.scene.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(vrm.scene);
  const center = new THREE.Vector3();
  scaledBox.getCenter(center);

  vrm.scene.position.set(-center.x, -scaledBox.min.y, -center.z);
  vrm.scene.updateMatrixWorld(true);
}

/**
 * Milestone 2 + Milestone 3 AvatarEngine.
 * Loads bundled or custom VRM 0.x/1.0 models, applies MToon holographic shaders,
 * and delegates all per-frame motion/blinking/gaze/expressions/lip-sync/springBones
 * to the decoupled AnimationEngine inside useFrame (zero React re-renders).
 */
export function AvatarEngine() {
  const mountGroupRef = useRef<THREE.Group>(null);
  const activeVrmRef = useRef<VRM | null>(null);
  const handlesRef = useRef<EnhancedAvatarHandles | null>(null);
  const loaderRef = useRef<VrmLoaderService | null>(null);
  const animationRef = useRef<AnimationEngine | null>(null);
  const lastValidAvatarIdRef = useRef<string>(AVATAR_CATALOG[0].id);

  const customAvatars = useHoloStore((s) => s.customAvatars);
  const avatarAppearance = useHoloStore((s) => s.avatarAppearance);
  const avatarState = useHoloStore((s) => s.avatarState);
  const avatarExpression = useHoloStore((s) => s.avatarExpression);
  const expressionIntensity = useHoloStore((s) => s.expressionIntensity);
  const springBonesEnabled = useHoloStore((s) => s.springBonesEnabled);

  const setAvatarLoadState = useHoloStore((s) => s.setAvatarLoadState);
  const setAvatarState = useHoloStore((s) => s.setAvatarState);
  const setSampleAudioPlaying = useHoloStore((s) => s.setSampleAudioPlaying);
  const setAnimationCapabilities = useHoloStore((s) => s.setAnimationCapabilities);
  const updateAvatarAppearance = useHoloStore((s) => s.updateAvatarAppearance);
  const removeCustomAvatar = useHoloStore((s) => s.removeCustomAvatar);

  const selectedAvatarId = avatarAppearance.selectedAvatarId;
  const selectedEntry =
    [...AVATAR_CATALOG, ...customAvatars].find((item) => item.id === selectedAvatarId) ??
    AVATAR_CATALOG[0];

  // Create and register decoupled AnimationEngine once per mount
  useEffect(() => {
    const engine = new AnimationEngine({
      onStateChange: (next) => setAvatarState(next),
      onPlaybackStateChange: (playing) => setSampleAudioPlaying(playing),
    });
    animationRef.current = engine;
    animationBridge.register(engine);

    return () => {
      animationBridge.register(null);
      engine.dispose();
      animationRef.current = null;
    };
  }, [setAvatarState, setSampleAudioPlaying]);

  // Load VRM model when selectedAvatarId changes; dispose previous model cleanly
  useEffect(() => {
    if (!loaderRef.current) {
      loaderRef.current = new VrmLoaderService();
    }

    const abortController = new AbortController();
    const mountGroup = mountGroupRef.current;

    const cleanupActive = () => {
      animationRef.current?.attachVrm(null);
      setAnimationCapabilities(null);
      if (activeVrmRef.current) {
        if (mountGroup) {
          mountGroup.remove(activeVrmRef.current.scene);
        }
        VrmLoaderService.dispose(activeVrmRef.current);
        activeVrmRef.current = null;
      }
      handlesRef.current = null;
    };

    cleanupActive();
    setAvatarLoadState({ loading: true, progress: 0 });

    loaderRef.current
      .load(selectedEntry.modelUrl, {
        signal: abortController.signal,
        onProgress: (percent) => {
          setAvatarLoadState({ loading: true, progress: percent });
        },
      })
      .then(({ vrm, specVersion, meshCount, hasHumanoid, expressionCount }) => {
        if (abortController.signal.aborted) {
          VrmLoaderService.dispose(vrm);
          return;
        }

        // Attach VRM to AnimationEngine first so initial standing pose applies before Box3 placement
        const caps = animationRef.current?.attachVrm(vrm) ?? null;
        normalizeAvatarPlacement(vrm);

        const handles = enhanceVrmForHologram(vrm);
        const storeSnapshot = useHoloStore.getState();
        applyAvatarAppearance(handles, storeSnapshot.avatarAppearance);
        animationRef.current?.setState(storeSnapshot.avatarState);
        animationRef.current?.setExpression(
          storeSnapshot.avatarExpression,
          storeSnapshot.expressionIntensity,
        );
        animationRef.current?.setSpringBonesEnabled(storeSnapshot.springBonesEnabled);

        activeVrmRef.current = vrm;
        handlesRef.current = handles;
        lastValidAvatarIdRef.current = selectedEntry.id;

        if (mountGroupRef.current) {
          mountGroupRef.current.add(vrm.scene);
        }

        setAnimationCapabilities(caps);
        setAvatarLoadState({
          loading: false,
          progress: 100,
          error: null,
          loadedInfo: {
            id: selectedEntry.id,
            specVersion,
            meshCount,
            hasHumanoid,
            expressionCount,
          },
        });
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }
        const message =
          error instanceof Error ? error.message : 'Unable to load VRM avatar model.';

        setAvatarLoadState({
          loading: false,
          progress: 0,
          error: message,
        });

        if (selectedEntry.source === 'custom') {
          removeCustomAvatar(selectedEntry.id);
          updateAvatarAppearance({ selectedAvatarId: lastValidAvatarIdRef.current });
        }
      });

    return () => {
      abortController.abort();
      cleanupActive();
    };
  }, [
    selectedEntry.id,
    selectedEntry.modelUrl,
    selectedEntry.source,
    setAvatarLoadState,
    setAnimationCapabilities,
    removeCustomAvatar,
    updateAvatarAppearance,
  ]);

  // Push discrete appearance & animation state updates into imperative engines
  useEffect(() => {
    applyAvatarAppearance(handlesRef.current, avatarAppearance);
  }, [avatarAppearance]);

  useEffect(() => {
    animationRef.current?.setState(avatarState);
  }, [avatarState]);

  useEffect(() => {
    animationRef.current?.setExpression(avatarExpression, expressionIntensity);
  }, [avatarExpression, expressionIntensity]);

  useEffect(() => {
    animationRef.current?.setSpringBonesEnabled(springBonesEnabled);
  }, [springBonesEnabled]);

  // 60 FPS imperative animation & shader tick (zero React state updates)
  useFrame((state, delta) => {
    const elapsed = state.clock.getElapsedTime();
    animationRef.current?.update(delta, elapsed, state.pointer.x, state.pointer.y);
    tickHoloAvatarUniforms(handlesRef.current, elapsed);
  });

  return <group ref={mountGroupRef} name="vrm-avatar-instance" />;
}
