import { OrbitControls } from '@react-three/drei';

/**
 * Constrained cinematic camera controller.
 * Keeps the pedestal centered while permitting smooth user orbit/zoom.
 */
export function HoloCameraRig() {
  return (
    <OrbitControls
      makeDefault
      target={[0, 0.25, 0]}
      enablePan={false}
      enableDamping
      dampingFactor={0.055}
      rotateSpeed={0.65}
      zoomSpeed={0.75}
      minDistance={2.5}
      maxDistance={6.6}
      minPolarAngle={Math.PI * 0.22}
      maxPolarAngle={Math.PI * 0.56}
    />
  );
}
