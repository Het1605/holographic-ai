/**
 * Dedicated three-point holographic stage lighting.
 * Cool cyan key/rim lighting establishes volumetric depth for the pedestal
 * and future M2 anime VRM avatar without harsh specular blowout.
 */
export function HoloLighting() {
  return (
    <>
      <ambientLight intensity={0.2} color="#0c1d36" />
      <hemisphereLight args={['#103a5c', '#02050b', 0.45]} />

      {/* Upward holographic emitter bounce from pedestal core */}
      <pointLight position={[0, -0.55, 0]} intensity={2.2} distance={5.5} decay={2} color="#00f0ff" />

      {/* Subtle cool key light for upper stage definition */}
      <directionalLight position={[2.6, 3.8, 2.8]} intensity={0.75} color="#7fe8ff" />

      {/* Deep electric-blue rear rim light for atmospheric silhouette separation */}
      <pointLight position={[-1.8, 1.8, -2.6]} intensity={1.6} distance={8} decay={2} color="#0077ff" />
    </>
  );
}
