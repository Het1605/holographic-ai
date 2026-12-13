import { useEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { VRM } from '@pixiv/three-vrm';
import * as THREE from 'three';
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
 * Applies a clean static neutral standing arm pose (M3 will add animations/expressions).
 */
function applyStaticStandingPose(vrm: VRM): void {
  const leftArm = vrm.humanoid?.getNormalizedBoneNode('leftUpperArm');
  const rightArm = vrm.humanoid?.getNormalizedBoneNode('rightUpperArm');
  if (leftArm) {
    leftArm.rotation.z = -1.12;
  }
  if (rightArm) {
    rightArm.rotation.z = 1.12;
  }
  vrm.humanoid?.update();
}

/**
 * Milestone 2 AvatarEngine.
 * Completely independent of AI providers. Loads bundled or custom VRM 0.x/1.0 models,
 * applies MToon holographic rim/scanline shaders, preserves M3 expression/humanoid hooks,
 * and disposes previous VRM GPU resources cleanly on avatar switch or unmount.
 */
export function AvatarEngine() {
  const mountGroupRef = useRef<THREE.Group>(null);
  const activeVrmRef = useRef<VRM | null>(null);
  const handlesRef = useRef<EnhancedAvatarHandles | null>(null);
  const loaderRef = useRef<VrmLoaderService | null>(null);
  const lastValidAvatarIdRef = useRef<string>(AVATAR_CATALOG[0].id);

  const customAvatars = useHoloStore((s) => s.customAvatars);
  const avatarAppearance = useHoloStore((s) => s.avatarAppearance);
  const setAvatarLoadState = useHoloStore((s) => s.setAvatarLoadState);
  const updateAvatarAppearance = useHoloStore((s) => s.updateAvatarAppearance);
  const removeCustomAvatar = useHoloStore((s) => s.removeCustomAvatar);

  const selectedAvatarId = avatarAppearance.selectedAvatarId;
  const selectedEntry =
    [...AVATAR_CATALOG, ...customAvatars].find((item) => item.id === selectedAvatarId) ??
    AVATAR_CATALOG[0];

  // Load VRM model when selectedAvatarId changes; dispose previous model cleanly
  useEffect(() => {
    if (!loaderRef.current) {
      loaderRef.current = new VrmLoaderService();
    }

    const abortController = new AbortController();
    const mountGroup = mountGroupRef.current;

    const cleanupActive = () => {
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

        applyStaticStandingPose(vrm);
        normalizeAvatarPlacement(vrm);

        const handles = enhanceVrmForHologram(vrm);
        const latestAppearance = useHoloStore.getState().avatarAppearance;
        applyAvatarAppearance(handles, latestAppearance);

        activeVrmRef.current = vrm;
        handlesRef.current = handles;
        lastValidAvatarIdRef.current = selectedEntry.id;

        if (mountGroupRef.current) {
          mountGroupRef.current.add(vrm.scene);
        }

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

        // If a custom upload failed mid-parse, drop the broken blob entry and restore fallback avatar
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
    removeCustomAvatar,
    updateAvatarAppearance,
  ]);

  // Apply appearance slider / accessory updates live without reloading VRM
  useEffect(() => {
    applyAvatarAppearance(handlesRef.current, avatarAppearance);
  }, [avatarAppearance]);

  // Tick only holographic scanline shader uniform (no M3 idle/expression/lip-sync logic)
  useFrame((state) => {
    tickHoloAvatarUniforms(handlesRef.current, state.clock.getElapsedTime());
  });

  return <group ref={mountGroupRef} name="vrm-avatar-instance" />;
}
