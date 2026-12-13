import { HoloLighting } from './HoloLighting';
import { HoloParticles } from './HoloParticles';
import { HoloPedestal } from './HoloPedestal';
import { HoloRings } from './HoloRings';
import { STAGE_FLOOR_Y } from './stageConfig';

/**
 * Milestone 1.2 Holographic 3D Stage Compositor.
 * Combines separated lighting, pedestal emitter, concentric rings, and GPU particle field.
 * Exposes a clean stage anchor group where the Milestone 2 anime VRM avatar will mount.
 */
export function HoloEnvironment() {
  return (
    <group name="holo-stage-root">
      <HoloLighting />
      <HoloPedestal />
      <HoloRings />
      <HoloParticles />

      {/* Reserved mount point for Milestone 2 Anime VRM Avatar */}
      <group name="avatar-stage-anchor" position={[0, STAGE_FLOOR_Y, 0]} />
    </group>
  );
}
