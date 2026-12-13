import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import { MToonMaterial } from '@pixiv/three-vrm-materials-mtoon';
import type { AvatarAppearanceSettings } from './avatarCatalog';

type MaterialRole = 'eye_detail' | 'hair' | 'body_outfit';

interface HoloShaderUniforms {
  uHoloTime: THREE.IUniform<number>;
  uHoloTint: THREE.IUniform<THREE.Color>;
  uHoloScanline: THREE.IUniform<number>;
  uHoloRimBoost: THREE.IUniform<number>;
  uPreserveOriginal: THREE.IUniform<number>;
}

interface EnhancedMaterialEntry {
  material: THREE.Material;
  role: MaterialRole;
  isOutline: boolean;
  baseOpacity: number;
  baseTransparent: boolean;
  baseDepthWrite: boolean;
  baseRimColor?: THREE.Color;
  baseRimPower?: number;
  baseRimLift?: number;
  baseRimMix?: number;
  holoUniforms?: HoloShaderUniforms;
}

export interface EnhancedAvatarHandles {
  entries: EnhancedMaterialEntry[];
  hairNodes: THREE.Object3D[];
}

function classifyMaterialRole(materialName: string): MaterialRole {
  const lower = materialName.toLowerCase();
  if (
    lower.includes('eye') ||
    lower.includes('iris') ||
    lower.includes('brow') ||
    lower.includes('lash') ||
    lower.includes('mouth')
  ) {
    return 'eye_detail';
  }
  if (lower.includes('hair')) {
    return 'hair';
  }
  return 'body_outfit';
}

function isMToonOutlineMaterial(material: MToonMaterial): boolean {
  return material.isOutline || material.name.toLowerCase().includes('outline');
}

function injectHoloMToonShader(material: MToonMaterial, uniforms: HoloShaderUniforms): void {
  const baseCacheKey = material.customProgramCacheKey.bind(material);
  const baseOnBeforeCompile = material.onBeforeCompile.bind(material);

  Object.assign(material.uniforms, uniforms);

  material.customProgramCacheKey = () => `${baseCacheKey()}|holo_mtoon_v2`;

  material.onBeforeCompile = (shader, renderer) => {
    baseOnBeforeCompile(shader, renderer);

    shader.uniforms.uHoloTime = uniforms.uHoloTime;
    shader.uniforms.uHoloTint = uniforms.uHoloTint;
    shader.uniforms.uHoloScanline = uniforms.uHoloScanline;
    shader.uniforms.uHoloRimBoost = uniforms.uHoloRimBoost;
    shader.uniforms.uPreserveOriginal = uniforms.uPreserveOriginal;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vHoloWorldY;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
vec4 holoWorldPos = modelMatrix * vec4(transformed, 1.0);
vHoloWorldY = holoWorldPos.y;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uHoloTime;
uniform vec3 uHoloTint;
uniform float uHoloScanline;
uniform float uHoloRimBoost;
uniform float uPreserveOriginal;
varying float vHoloWorldY;`,
      )
      .replace(
        'gl_FragColor = vec4( col, diffuseColor.a );',
        `#if !defined( OUTLINE )
  // Preserve original eye & hair albedo; apply gentle holographic tint to outfit/body only
  float tintWeight = (1.0 - uPreserveOriginal) * 0.14;
  col = mix(col, col * (vec3(0.75) + uHoloTint * 0.45), tintWeight);

  // Subtle upward holographic scanlines weighted toward silhouette edges
  float scanWave = 0.5 + 0.5 * sin(vHoloWorldY * 88.0 - uHoloTime * 2.6);
  float edgeBase = max(1.0 - abs(dot(viewDir, normal)), 1e-4);
  float edgeFresnel = pow(edgeBase, 2.1);
  float scanContribution = scanWave * uHoloScanline * (0.045 + edgeFresnel * 0.14);
  col += uHoloTint * scanContribution * (1.0 - uPreserveOriginal * 0.55);

  // Extra crisp cyan holographic edge highlight on top of MToon parametric rim
  col += uHoloTint * pow(max(edgeFresnel, 1e-4), 1.4) * uHoloRimBoost * 0.22;
#endif
gl_FragColor = vec4( col, diffuseColor.a );`,
      );
  };

  material.needsUpdate = true;
}

/**
 * Enhances a loaded VRM's materials with MToon-preserving holographic rim lighting,
 * scanlines, and adjustable tint/opacity while preserving original eye and hair colors.
 */
export function enhanceVrmForHologram(vrm: VRM): EnhancedAvatarHandles {
  const entries: EnhancedMaterialEntry[] = [];
  const hairNodes: THREE.Object3D[] = [];
  const seenMaterials = new Set<THREE.Material>();

  vrm.scene.traverse((node) => {
    const lowerName = node.name.toLowerCase();
    if (lowerName === 'hair' || lowerName.includes('hair_acc')) {
      hairNodes.push(node);
    }

    if (!(node instanceof THREE.Mesh)) return;
    const meshMaterials = Array.isArray(node.material) ? node.material : [node.material];

    for (const mat of meshMaterials) {
      if (!mat || seenMaterials.has(mat)) continue;
      seenMaterials.add(mat);

      const role = classifyMaterialRole(mat.name || node.name);

      if (mat instanceof MToonMaterial) {
        const outline = isMToonOutlineMaterial(mat);
        const uniforms: HoloShaderUniforms = {
          uHoloTime: { value: 0 },
          uHoloTint: { value: new THREE.Color('#00f0ff') },
          uHoloScanline: { value: 0.35 },
          uHoloRimBoost: { value: 1.0 },
          uPreserveOriginal: { value: role === 'body_outfit' ? 0.0 : 1.0 },
        };

        entries.push({
          material: mat,
          role,
          isOutline: outline,
          baseOpacity: mat.opacity,
          baseTransparent: mat.transparent,
          baseDepthWrite: mat.depthWrite,
          baseRimColor: mat.parametricRimColorFactor.clone(),
          baseRimPower: mat.parametricRimFresnelPowerFactor,
          baseRimLift: mat.parametricRimLiftFactor,
          baseRimMix: mat.rimLightingMixFactor,
          holoUniforms: uniforms,
        });

        injectHoloMToonShader(mat, uniforms);
      } else {
        entries.push({
          material: mat,
          role,
          isOutline: false,
          baseOpacity: mat.opacity,
          baseTransparent: mat.transparent,
          baseDepthWrite: mat.depthWrite,
        });
      }
    }
  });

  return { entries, hairNodes };
}

/**
 * Applies appearance sliders and accessory customization hooks without recompiling shaders.
 */
export function applyAvatarAppearance(
  handles: EnhancedAvatarHandles | null,
  settings: AvatarAppearanceSettings,
): void {
  if (!handles) return;

  const tintColor = new THREE.Color(settings.holoTintHex);
  const isTranslucent = settings.holoOpacity < 0.99;
  const disableBodyDepthWrite = settings.holoOpacity < 0.75;

  for (const node of handles.hairNodes) {
    node.visible = settings.accessories.hairVisible;
  }

  for (const entry of handles.entries) {
    const { material, role, isOutline } = entry;

    if (role === 'hair') {
      material.visible = settings.accessories.hairVisible;
    }

    // Keep eye/iris details crisp and prevent z-fighting when hologram is semi-transparent
    const effectiveOpacity =
      role === 'eye_detail'
        ? Math.max(settings.holoOpacity, 0.88) * entry.baseOpacity
        : settings.holoOpacity * entry.baseOpacity;

    material.opacity = effectiveOpacity;
    material.transparent = entry.baseTransparent || isTranslucent;
    material.depthWrite =
      disableBodyDepthWrite && role === 'body_outfit' ? false : entry.baseDepthWrite;

    if (material instanceof MToonMaterial && entry.holoUniforms) {
      const outfitAccentMult =
        role === 'body_outfit' && !settings.accessories.outfitAccent ? 0.25 : 1.0;

      entry.holoUniforms.uHoloTint.value.copy(tintColor);
      entry.holoUniforms.uHoloScanline.value = settings.scanlineIntensity * outfitAccentMult;
      entry.holoUniforms.uHoloRimBoost.value = settings.rimIntensity * outfitAccentMult;

      if (!isOutline) {
        const rimScale =
          role === 'eye_detail'
            ? settings.rimIntensity * 0.28
            : role === 'hair'
              ? settings.rimIntensity * 0.6
              : settings.rimIntensity * 0.95 * outfitAccentMult;

        material.parametricRimColorFactor.copy(tintColor).multiplyScalar(rimScale);
        material.parametricRimFresnelPowerFactor = 3.2;
        material.parametricRimLiftFactor = 0.08;
        material.rimLightingMixFactor = 0.25;
      } else {
        material.outlineColorFactor.copy(tintColor).multiplyScalar(0.35);
      }
    }
  }
}

/**
 * Lightweight per-frame uniform tick for scanline drift (zero allocations, zero recompiles).
 */
export function tickHoloAvatarUniforms(
  handles: EnhancedAvatarHandles | null,
  elapsedTime: number,
): void {
  if (!handles) return;
  for (const entry of handles.entries) {
    if (entry.holoUniforms) {
      entry.holoUniforms.uHoloTime.value = elapsedTime;
    }
  }
}
