import * as THREE from 'three';
import { Canvas } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import { useHoloStore } from '@/store/holoStore';
import { DISPLAY_PROFILES } from './displayProfiles';
import { HoloCameraRig } from './HoloCameraRig';
import { HoloEnvironment } from './HoloEnvironment';

export function HoloCanvas() {
  const displayProfile = useHoloStore((state) => state.displayProfile);
  const profile = DISPLAY_PROFILES[displayProfile];

  return (
    <div className="absolute inset-0">
      <Canvas
        dpr={[1, 2]}
        camera={{ position: [0, 0.82, 4.15], fov: 40, near: 0.1, far: 30 }}
        gl={{
          antialias: false,
          powerPreference: 'high-performance',
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.05,
        }}
      >
        <color attach="background" args={[profile.backgroundHex]} />
        <fogExp2 attach="fog" args={[profile.backgroundHex, 0.085]} />

        <HoloEnvironment />
        <HoloCameraRig />

        <EffectComposer multisampling={4}>
          <Bloom
            intensity={profile.bloomIntensity}
            luminanceThreshold={0.78}
            luminanceSmoothing={0.22}
            mipmapBlur
          />
        </EffectComposer>
      </Canvas>
    </div>
  );
}
