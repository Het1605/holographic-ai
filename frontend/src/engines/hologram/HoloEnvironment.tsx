import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Float, Ring } from '@react-three/drei';
import * as THREE from 'three';

const PARTICLE_COUNT = 260;

/**
 * Milestone 1 base holographic projection stage:
 * concentric rotating orbital rings, core beacon placeholder (replaced by VRM in M2),
 * and ambient GPU particle drift inside useFrame without React re-renders.
 */
export function HoloEnvironment() {
  const outerRingRef = useRef<THREE.Mesh>(null);
  const innerRingRef = useRef<THREE.Mesh>(null);
  const particlesRef = useRef<THREE.Points>(null);

  const particlePositions = useMemo(() => {
    const positions = new Float32Array(PARTICLE_COUNT * 3);
    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      const radius = 1.4 + ((i * 37) % 100) * 0.025;
      const angle = i * 2.39996;
      const y = (((i * 53) % 100) / 100 - 0.5) * 3.2;
      positions[i * 3] = Math.cos(angle) * radius;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = Math.sin(angle) * radius;
    }
    return positions;
  }, []);

  useFrame((_, delta) => {
    if (outerRingRef.current) {
      outerRingRef.current.rotation.z += delta * 0.18;
    }
    if (innerRingRef.current) {
      innerRingRef.current.rotation.z -= delta * 0.32;
    }
    if (particlesRef.current) {
      particlesRef.current.rotation.y += delta * 0.06;
    }
  });

  return (
    <group position={[0, -0.4, 0]}>
      <ambientLight intensity={0.35} />
      <pointLight position={[0, 2.5, 2]} intensity={1.8} color="#00f0ff" />
      <pointLight position={[0, -1.5, -2]} intensity={1.0} color="#0077ff" />

      {/* Holographic Pedestal Rings */}
      <Ring
        ref={outerRingRef}
        args={[1.45, 1.52, 96]}
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, -0.75, 0]}
      >
        <meshBasicMaterial color="#00f0ff" transparent opacity={0.75} side={THREE.DoubleSide} />
      </Ring>

      <Ring
        ref={innerRingRef}
        args={[1.05, 1.09, 72]}
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, -0.74, 0]}
      >
        <meshBasicMaterial color="#0077ff" transparent opacity={0.65} side={THREE.DoubleSide} />
      </Ring>

      {/* Milestone 1 Holographic Core Placeholder (VRM Avatar integrates here in M2) */}
      <Float speed={1.6} rotationIntensity={0.25} floatIntensity={0.35}>
        <mesh position={[0, 0.45, 0]}>
          <icosahedronGeometry args={[0.38, 1]} />
          <meshStandardMaterial
            color="#00f0ff"
            emissive="#00f0ff"
            emissiveIntensity={1.25}
            wireframe
            transparent
            opacity={0.7}
          />
        </mesh>
      </Float>

      {/* Ambient Holographic Particles */}
      <points ref={particlesRef}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[particlePositions, 3]} />
        </bufferGeometry>
        <pointsMaterial
          color="#00f0ff"
          size={0.032}
          transparent
          opacity={0.72}
          sizeAttenuation
          depthWrite={false}
        />
      </points>
    </group>
  );
}
