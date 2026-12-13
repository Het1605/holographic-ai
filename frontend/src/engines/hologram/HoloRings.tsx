import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { STAGE_FLOOR_Y } from './stageConfig';

const ARC_RING_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ARC_RING_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uSegments;
  uniform float uDuty;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    vec2 centered = (vUv - 0.5) * 2.0;
    float angle = atan(centered.y, centered.x);
    float normAngle = (angle + 3.14159265) / 6.2831853;
    float seg = fract(normAngle * uSegments);
    float mask = smoothstep(0.0, 0.04, seg) * (1.0 - smoothstep(uDuty - 0.04, uDuty, seg));
    if (mask < 0.02) discard;
    gl_FragColor = vec4(uColor * 1.4, mask * uOpacity);
  }
`;

function createArcUniforms(colorHex: string, segments: number, duty: number, opacity: number) {
  return {
    uColor: { value: new THREE.Color(colorHex) },
    uSegments: { value: segments },
    uDuty: { value: duty },
    uOpacity: { value: opacity },
  };
}

/**
 * Multi-layered concentric rotating holographic rings around the pedestal
 * and subtle suspended orbital telemetry ring for depth hierarchy.
 * All geometries and materials are declarative R3F nodes for StrictMode-safe disposal.
 */
export function HoloRings() {
  const outerTrackRef = useRef<THREE.Mesh>(null);
  const midSegmentsRef = useRef<THREE.Mesh>(null);
  const innerArcsRef = useRef<THREE.Mesh>(null);
  const tickInstancedRef = useRef<THREE.InstancedMesh>(null);
  const elevatedHaloRef = useRef<THREE.Mesh>(null);

  const outerUniforms = useMemo(() => createArcUniforms('#00f0ff', 4.0, 0.72, 0.72), []);
  const midUniforms = useMemo(() => createArcUniforms('#0077ff', 8.0, 0.56, 0.78), []);
  const innerUniforms = useMemo(() => createArcUniforms('#00f0ff', 3.0, 0.62, 0.85), []);
  const haloUniforms = useMemo(() => createArcUniforms('#0077ff', 8.0, 0.56, 0.78), []);

  const tickCount = 36;

  // Populate radial telemetry ticks once (single draw call via InstancedMesh)
  useEffect(() => {
    const mesh = tickInstancedRef.current;
    if (!mesh) return;
    const dummy = new THREE.Object3D();
    const radius = 1.68;
    for (let i = 0; i < tickCount; i += 1) {
      const angle = (i / tickCount) * Math.PI * 2;
      dummy.position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
      dummy.rotation.set(0, -angle + Math.PI / 2, 0);
      const scaleZ = i % 3 === 0 ? 1.5 : 0.85;
      dummy.scale.set(1, 1, scaleZ);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }, []);

  useFrame((state, delta) => {
    const t = state.clock.getElapsedTime();
    if (outerTrackRef.current) {
      outerTrackRef.current.rotation.z += delta * 0.14;
    }
    if (midSegmentsRef.current) {
      midSegmentsRef.current.rotation.z -= delta * 0.24;
    }
    if (innerArcsRef.current) {
      innerArcsRef.current.rotation.z += delta * 0.36;
    }
    if (tickInstancedRef.current) {
      tickInstancedRef.current.rotation.y -= delta * 0.06;
    }
    if (elevatedHaloRef.current) {
      elevatedHaloRef.current.rotation.z += delta * 0.18;
      elevatedHaloRef.current.position.y = 0.72 + Math.sin(t * 0.9) * 0.035;
    }
  });

  return (
    <group position={[0, STAGE_FLOOR_Y, 0]}>
      {/* Outer segmented cyan ring */}
      <mesh ref={outerTrackRef} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.004, 0]}>
        <ringGeometry args={[1.82, 1.86, 128]} />
        <shaderMaterial
          vertexShader={ARC_RING_VERTEX}
          fragmentShader={ARC_RING_FRAGMENT}
          uniforms={outerUniforms}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
        />
      </mesh>

      {/* Instanced radial telemetry ticks */}
      <instancedMesh
        ref={tickInstancedRef}
        args={[undefined, undefined, tickCount]}
        position={[0, 0.008, 0]}
      >
        <boxGeometry args={[0.014, 0.004, 0.075]} />
        <meshBasicMaterial color="#00f0ff" transparent opacity={0.65} toneMapped={false} />
      </instancedMesh>

      {/* Mid counter-rotating electric-blue segmented arc */}
      <mesh ref={midSegmentsRef} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]}>
        <ringGeometry args={[1.46, 1.52, 112]} />
        <shaderMaterial
          vertexShader={ARC_RING_VERTEX}
          fragmentShader={ARC_RING_FRAGMENT}
          uniforms={midUniforms}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
        />
      </mesh>

      {/* Inner fast-rotating cyan precision ring */}
      <mesh ref={innerArcsRef} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.015, 0]}>
        <ringGeometry args={[1.12, 1.155, 96]} />
        <shaderMaterial
          vertexShader={ARC_RING_VERTEX}
          fragmentShader={ARC_RING_FRAGMENT}
          uniforms={innerUniforms}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
        />
      </mesh>

      {/* Subtle fine static horizon line */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.002, 0]}>
        <ringGeometry args={[2.18, 2.192, 128]} />
        <meshBasicMaterial color="#0055aa" transparent opacity={0.35} depthWrite={false} />
      </mesh>

      {/* Subtle elevated orbital ring framing future avatar height */}
      <mesh
        ref={elevatedHaloRef}
        rotation={[-Math.PI / 2 + 0.06, 0, 0]}
        position={[0, 0.72, 0]}
      >
        <ringGeometry args={[1.28, 1.298, 96]} />
        <shaderMaterial
          vertexShader={ARC_RING_VERTEX}
          fragmentShader={ARC_RING_FRAGMENT}
          uniforms={haloUniforms}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
}
