import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

const GLB_MAGIC = 0x46546c67; // "glTF" little-endian
const GLB_JSON_CHUNK_TYPE = 0x4e4f534a; // "JSON" little-endian
const MAX_CUSTOM_VRM_BYTES = 150 * 1024 * 1024; // 150 MB safety cap

export class VrmLoadError extends Error {
  readonly modelUrl: string;

  constructor(message: string, modelUrl: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'VrmLoadError';
    this.modelUrl = modelUrl;
  }
}

export interface VrmValidationResult {
  specVersion: '0' | '1';
  displayName: string;
  author: string;
}

export interface VrmLoadResult {
  vrm: VRM;
  specVersion: '0' | '1';
  meshCount: number;
  hasHumanoid: boolean;
  expressionCount: number;
}

/**
 * Dedicated loader service wrapping Three.js GLTFLoader + @pixiv/three-vrm VRMLoaderPlugin.
 * Supports both VRM 0.x and VRM 1.0 models, validates custom .vrm headers before loading,
 * normalizes VRM 0.x forward orientation (+Z), disables aggressive skinned frustum culling,
 * and supports cancellation via AbortSignal.
 */
export class VrmLoaderService {
  private readonly loader: GLTFLoader;

  constructor() {
    this.loader = new GLTFLoader();
    this.loader.register((parser) => new VRMLoaderPlugin(parser));
  }

  /**
   * Validates a user-selected local File before allocating GPU resources or switching avatars.
   * Checks file extension, size bounds, GLB v2 binary header, and embedded VRM 0.x / 1.0 metadata.
   */
  static async validateVrmFile(file: File): Promise<VrmValidationResult> {
    if (!file.name.toLowerCase().endsWith('.vrm')) {
      throw new VrmLoadError('Invalid file type. Please select a .vrm character file.', file.name);
    }
    if (file.size < 28) {
      throw new VrmLoadError('File is empty or truncated and cannot be a valid VRM.', file.name);
    }
    if (file.size > MAX_CUSTOM_VRM_BYTES) {
      throw new VrmLoadError('VRM file exceeds the 150 MB browser memory safety limit.', file.name);
    }

    const headerBuffer = await file.slice(0, 20).arrayBuffer();
    const headerView = new DataView(headerBuffer);
    const magic = headerView.getUint32(0, true);
    const version = headerView.getUint32(4, true);
    const jsonChunkLength = headerView.getUint32(12, true);
    const jsonChunkType = headerView.getUint32(16, true);

    if (magic !== GLB_MAGIC || version !== 2 || jsonChunkType !== GLB_JSON_CHUNK_TYPE) {
      throw new VrmLoadError(
        'File is not a valid glTF 2.0 / VRM binary container.',
        file.name,
      );
    }
    if (jsonChunkLength === 0 || 20 + jsonChunkLength > file.size) {
      throw new VrmLoadError('Corrupted VRM header: invalid JSON chunk length.', file.name);
    }

    let gltfJson: Record<string, unknown>;
    try {
      const jsonBuffer = await file.slice(20, 20 + jsonChunkLength).arrayBuffer();
      const decoded = new TextDecoder('utf-8').decode(jsonBuffer);
      gltfJson = JSON.parse(decoded) as Record<string, unknown>;
    } catch (error) {
      throw new VrmLoadError('Corrupted VRM metadata JSON.', file.name, error);
    }

    const extensions = gltfJson.extensions as Record<string, unknown> | undefined;
    const vrm1 = extensions?.VRMC_vrm as
      | { meta?: { name?: string; authors?: string[] }; humanoid?: unknown }
      | undefined;
    const vrm0 = extensions?.VRM as
      | { meta?: { title?: string; author?: string }; humanoid?: unknown }
      | undefined;

    if (!vrm1 && !vrm0) {
      throw new VrmLoadError(
        'This glTF/GLB file is missing VRM 0.x or VRM 1.0 extensions.',
        file.name,
      );
    }

    if (vrm1) {
      if (!vrm1.humanoid) {
        throw new VrmLoadError('Incompatible VRM 1.0 model: missing humanoid rig.', file.name);
      }
      const fallbackName = file.name.replace(/\.vrm$/i, '');
      return {
        specVersion: '1',
        displayName: vrm1.meta?.name?.trim() || fallbackName,
        author: vrm1.meta?.authors?.[0]?.trim() || 'Custom Local VRM',
      };
    }

    if (!vrm0?.humanoid) {
      throw new VrmLoadError('Incompatible VRM 0.x model: missing humanoid rig.', file.name);
    }
    const fallbackName = file.name.replace(/\.vrm$/i, '');
    return {
      specVersion: '0',
      displayName: vrm0.meta?.title?.trim() || fallbackName,
      author: vrm0.meta?.author?.trim() || 'Custom Local VRM',
    };
  }

  async load(
    modelUrl: string,
    options?: { signal?: AbortSignal; onProgress?: (percent: number) => void },
  ): Promise<VrmLoadResult> {
    if (options?.signal?.aborted) {
      throw new DOMException('VRM load aborted', 'AbortError');
    }

    let gltf: Awaited<ReturnType<GLTFLoader['loadAsync']>>;
    try {
      gltf = await this.loader.loadAsync(modelUrl, (progressEvent) => {
        if (options?.onProgress && progressEvent.lengthComputable && progressEvent.total > 0) {
          options.onProgress(Math.round((progressEvent.loaded / progressEvent.total) * 100));
        }
      });
    } catch (error) {
      throw new VrmLoadError(`Failed to fetch or parse VRM asset: ${modelUrl}`, modelUrl, error);
    }

    const vrm = gltf.userData.vrm as VRM | undefined;
    if (!vrm || !vrm.scene) {
      throw new VrmLoadError(`File does not contain valid VRM metadata: ${modelUrl}`, modelUrl);
    }

    // If caller aborted while GLTFLoader was downloading/parsing, release GPU resources immediately
    if (options?.signal?.aborted) {
      VrmLoaderService.dispose(vrm);
      throw new DOMException('VRM load aborted', 'AbortError');
    }

    if (!vrm.humanoid) {
      VrmLoaderService.dispose(vrm);
      throw new VrmLoadError('Incompatible VRM: missing humanoid skeleton.', modelUrl);
    }

    const specVersion: '0' | '1' = vrm.meta?.metaVersion === '0' ? '0' : '1';
    if (specVersion === '0') {
      VRMUtils.rotateVRM0(vrm);
    }

    let meshCount = 0;
    vrm.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        meshCount += 1;
        // Skinned anime VRM bounds can lag behind deformed bone positions; disable culling
        obj.frustumCulled = false;
        obj.castShadow = false;
        obj.receiveShadow = false;
      }
    });

    vrm.scene.updateMatrixWorld(true);

    const expressionCount = vrm.expressionManager
      ? Object.keys(vrm.expressionManager.expressionMap).length
      : 0;

    return {
      vrm,
      specVersion,
      meshCount,
      hasHumanoid: Boolean(vrm.humanoid),
      expressionCount,
    };
  }

  /**
   * Recursively frees all geometries, materials, and textures held by a VRM instance.
   */
  static dispose(vrm: VRM | null | undefined): void {
    if (!vrm?.scene) return;
    VRMUtils.deepDispose(vrm.scene);
  }
}
