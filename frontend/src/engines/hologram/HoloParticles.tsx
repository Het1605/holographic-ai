import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

const PARTICLE_COUNT = 320;

const PARTICLE_VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uPixelRatio;

  attribute float aScale;
  attribute float aPhase;
  attribute float aColorMix;

  varying float vAlpha;
  varying float vColorMix;

  void main() {
    vec3 pos = position;

    // Gentle upward helical drift wrapped cleanly inside vertical bounds
    float drift = mod(pos.y + uTime * (0.08 + aScale * 0.04) + 1.4, 3.6) - 1.4;
    pos.y = drift;
    pos.x += sin(uTime * 0.45 + aPhase) * 0.06;
    pos.z += cos(uTime * 0.4 + aPhase * 1.3) * 0.06;

    vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = (20.0 * aScale * uPixelRatio) / max(-mvPosition.z, 1.0);

    // Fade cleanly near bottom and top boundaries + subtle twinkle
    float yFade = smoothstep(-1.4, -0.7, pos.y) * (1.0 - smoothstep(1.3, 2.2, pos.y));
    float twinkle = 0.65 + 0.35 * sin(uTime * 1.6 + aPhase * 4.0);
    vAlpha = yFade * twinkle * 0.78;
    vColorMix = aColorMix;
  }
`;

const PARTICLE_FRAGMENT_SHADER = /* glsl */ `
  varying float vAlpha;
  varying float vColorMix;

  void main() {
    float d = length(gl_PointCoord - vec2(0.5));
    if (d > 0.5) discard;

    // Soft glowing radial falloff
    float glow = pow(1.0 - d * 2.0, 2.2);
    vec3 cyan = vec3(0.0, 0.94, 1.0);
    vec3 electricBlue = vec3(0.05, 0.48, 1.0);
    vec3 color = mix(electricBlue, cyan, vColorMix);

    gl_FragColor = vec4(color * 1.3, glow * vAlpha);
  }
`;

function pseudoRandom(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * GPU-animated dual-tone cyan/electric-blue particle field.
 * Uses declarative R3F bufferGeometry + shaderMaterial for StrictMode-safe GPU disposal
 * and syncs uPixelRatio directly from state.gl inside useFrame without React re-renders.
 */
export function HoloParticles() {
  const pointsRef = useRef<THREE.Points>(null);
  const materialRef = useRef<THREE.ShaderMaterial>(null);

  const { positions, scales, phases, colorMix } = useMemo(() => {
    const posArray = new Float32Array(PARTICLE_COUNT * 3);
    const scaleArray = new Float32Array(PARTICLE_COUNT);
    const phaseArray = new Float32Array(PARTICLE_COUNT);
    const mixArray = new Float32Array(PARTICLE_COUNT);

    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      // Distribute in an outer cylindrical aura leaving central avatar corridor uncluttered
      const r = 1.05 + pseudoRandom(i * 3 + 1) * 2.85;
      const theta = pseudoRandom(i * 3 + 2) * Math.PI * 2;
      const y = -1.4 + pseudoRandom(i * 3 + 3) * 3.6;

      posArray[i * 3] = Math.cos(theta) * r;
      posArray[i * 3 + 1] = y;
      posArray[i * 3 + 2] = Math.sin(theta) * r;

      scaleArray[i] = 0.55 + pseudoRandom(i * 5 + 4) * 1.15;
      phaseArray[i] = pseudoRandom(i * 7 + 5) * Math.PI * 2;
      mixArray[i] = pseudoRandom(i * 11 + 6);
    }

    return {
      positions: posArray,
      scales: scaleArray,
      phases: phaseArray,
      colorMix: mixArray,
    };
  }, []);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
    }),
    [],
  );

  useFrame((state, delta) => {
    if (materialRef.current) {
      materialRef.current.uniforms.uTime.value = state.clock.getElapsedTime();
      const dpr = state.gl.getPixelRatio();
      if (materialRef.current.uniforms.uPixelRatio.value !== dpr) {
        materialRef.current.uniforms.uPixelRatio.value = dpr;
      }
    }
    if (pointsRef.current) {
      pointsRef.current.rotation.y += delta * 0.025;
    }
  });

  return (
    <points ref={pointsRef} frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-aScale" args={[scales, 1]} />
        <bufferAttribute attach="attributes-aPhase" args={[phases, 1]} />
        <bufferAttribute attach="attributes-aColorMix" args={[colorMix, 1]} />
      </bufferGeometry>
      <shaderMaterial
        ref={materialRef}
        vertexShader={PARTICLE_VERTEX_SHADER}
        fragmentShader={PARTICLE_FRAGMENT_SHADER}
        uniforms={uniforms}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  );
}
