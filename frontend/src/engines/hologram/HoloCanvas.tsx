import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import { useHoloStore } from '@/store/holoStore';
import { DISPLAY_PROFILES } from './displayProfiles';
import { HoloEnvironment } from './HoloEnvironment';

export function HoloCanvas() {
  const displayProfile = useHoloStore((state) => state.displayProfile);
  const profile = DISPLAY_PROFILES[displayProfile];

  return (
    <div className="absolute inset-0">
      <Canvas
        dpr={[1, 2]}
        camera={{ position: [0, 0.75, 4.2], fov: 42 }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
      >
        <color attach="background" args={[profile.backgroundHex]} />
        <fog attach="fog" args={[profile.backgroundHex, 5, 14]} />

        <HoloEnvironment />

        <OrbitControls
          enablePan={false}
          minDistance={2.4}
          maxDistance={7.0}
          maxPolarAngle={Math.PI * 0.58}
        />

        <EffectComposer multisampling={0}>
          <Bloom
            intensity={profile.bloomIntensity}
            luminanceThreshold={0.8}
            luminanceSmoothing={0.2}
            mipmapBlur
          />
        </EffectComposer>
      </Canvas>
    </div>
  );
}
