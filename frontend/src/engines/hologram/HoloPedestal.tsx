import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { STAGE_FLOOR_Y } from './stageConfig';

const PROJECTION_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalDir;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vNormalDir = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const PROJECTION_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vNormalDir;
  varying vec3 vViewDir;

  void main() {
    // Vertical fade from pedestal emitter upward
    float verticalFade = pow(1.0 - vUv.y, 1.85) * smoothstep(0.0, 0.08, vUv.y);

    // Fresnel edge accent for cylindrical volume
    float fresnel = pow(1.0 - abs(dot(normalize(vNormalDir), normalize(vViewDir))), 2.2);

    // Subtle upward holographic scanlines
    float scanline = 0.5 + 0.5 * sin(vUv.y * 95.0 - uTime * 2.4);
    float fineLines = mix(0.68, 1.0, scanline);

    // Periodic vertical sweep pulse
    float sweepPos = fract(uTime * 0.22);
    float sweepBand = exp(-pow((vUv.y - sweepPos) * 14.0, 2.0)) * 0.75;

    vec3 cyan = vec3(0.0, 0.94, 1.0);
    vec3 blue = vec3(0.0, 0.47, 1.0);
    vec3 color = mix(blue, cyan, fresnel * 0.7 + sweepBand);

    float alpha = (verticalFade * (0.08 + fresnel * 0.22) * fineLines) + (sweepBand * verticalFade * 0.35);
    gl_FragColor = vec4(color * (1.1 + sweepBand), clamp(alpha, 0.0, 0.55));
  }
`;

const BASE_GRID_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BASE_GRID_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;

  void main() {
    vec2 centered = (vUv - 0.5) * 2.0;
    float dist = length(centered);
    if (dist > 1.0) discard;

    // Subtle concentric telemetry ripples on pedestal glass surface
    float wave = sin(dist * 26.0 - uTime * 1.8) * 0.5 + 0.5;
    float radialFade = smoothstep(1.0, 0.15, dist);
    float coreGlow = exp(-dist * 3.8);

    vec3 cyan = vec3(0.0, 0.94, 1.0);
    vec3 blue = vec3(0.0, 0.45, 1.0);
    vec3 color = mix(blue, cyan, coreGlow + wave * 0.25);

    float alpha = (coreGlow * 0.45) + (wave * radialFade * 0.14);
    gl_FragColor = vec4(color * 1.35, clamp(alpha, 0.0, 0.65));
  }
`;

/**
 * Central circular holographic pedestal with stepped metallic-glass base,
 * core emitter surface, upward projection beam, and a traveling vertical scan ring.
 * Uses declarative R3F shaderMaterials so GPU resources are cleanly managed and
 * disposed by R3F's reconciler across React 19 StrictMode and real unmounts.
 */
export function HoloPedestal() {
  const scanRingRef = useRef<THREE.Mesh>(null);
  const scanMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const projectionMatRef = useRef<THREE.ShaderMaterial>(null);
  const surfaceMatRef = useRef<THREE.ShaderMaterial>(null);

  const projectionUniforms = useMemo(() => ({ uTime: { value: 0 } }), []);
  const surfaceUniforms = useMemo(() => ({ uTime: { value: 0 } }), []);

  useFrame((state) => {
    const t = state.clock.getElapsedTime();
    if (projectionMatRef.current) {
      projectionMatRef.current.uniforms.uTime.value = t;
    }
    if (surfaceMatRef.current) {
      surfaceMatRef.current.uniforms.uTime.value = t;
    }

    if (scanRingRef.current && scanMatRef.current) {
      const cycle = (t * 0.22) % 1;
      scanRingRef.current.position.y = 0.03 + cycle * 1.95;
      scanMatRef.current.opacity = Math.sin(cycle * Math.PI) * 0.42;
      const scale = 1.0 - cycle * 0.12;
      scanRingRef.current.scale.set(scale, scale, 1);
    }
  });

  return (
    <group position={[0, STAGE_FLOOR_Y, 0]}>
      {/* Outer dark obsidian stepped plinth */}
      <mesh position={[0, -0.11, 0]}>
        <cylinderGeometry args={[1.28, 1.44, 0.14, 72]} />
        <meshStandardMaterial
          color="#07101f"
          metalness={0.82}
          roughness={0.28}
          envMapIntensity={0.6}
        />
      </mesh>

      {/* Upper precision emitter platform (top surface rests at local y = 0) */}
      <mesh position={[0, -0.03, 0]}>
        <cylinderGeometry args={[0.96, 1.08, 0.06, 72]} />
        <meshStandardMaterial color="#09162b" metalness={0.88} roughness={0.22} />
      </mesh>

      {/* Glowing perimeter rim collar */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.002, 0]}>
        <ringGeometry args={[0.93, 0.96, 96]} />
        <meshBasicMaterial color="#00f0ff" transparent opacity={0.9} toneMapped={false} />
      </mesh>

      {/* Outer plinth subtle blue accent trim */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.038, 0]}>
        <ringGeometry args={[1.24, 1.27, 96]} />
        <meshBasicMaterial color="#0077ff" transparent opacity={0.6} toneMapped={false} />
      </mesh>

      {/* Animated pedestal core energy disc */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.004, 0]}>
        <circleGeometry args={[0.92, 64]} />
        <shaderMaterial
          ref={surfaceMatRef}
          vertexShader={BASE_GRID_VERTEX_SHADER}
          fragmentShader={BASE_GRID_FRAGMENT_SHADER}
          uniforms={surfaceUniforms}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
        />
      </mesh>

      {/* Volumetric upward holographic projection field */}
      <mesh position={[0, 1.04, 0]}>
        <cylinderGeometry args={[0.88, 0.95, 2.1, 64, 1, true]} />
        <shaderMaterial
          ref={projectionMatRef}
          vertexShader={PROJECTION_VERTEX_SHADER}
          fragmentShader={PROJECTION_FRAGMENT_SHADER}
          uniforms={projectionUniforms}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
        />
      </mesh>

      {/* Subtle traveling vertical scan ring */}
      <mesh ref={scanRingRef} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.09, 0]}>
        <ringGeometry args={[0.89, 0.915, 84]} />
        <meshBasicMaterial
          ref={scanMatRef}
          color="#00f0ff"
          transparent
          opacity={0.35}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </mesh>
    </group>
  );
}
