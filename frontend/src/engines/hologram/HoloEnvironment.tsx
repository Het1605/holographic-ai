import { AvatarEngine } from '@/engines/avatar/AvatarEngine';
import { HoloLighting } from './HoloLighting';
import { HoloParticles } from './HoloParticles';
import { HoloPedestal } from './HoloPedestal';
import { HoloRings } from './HoloRings';
import { STAGE_FLOOR_Y } from './stageConfig';

/**
 * Milestone 1.2 + Milestone 2 Holographic 3D Stage Compositor.
 * Combines separated lighting, pedestal emitter, concentric rings, GPU particles,
 * and the Milestone 2 anime VRM AvatarEngine mounted at the stage anchor.
 */
export function HoloEnvironment() {
  return (
    <group name="holo-stage-root">
      <HoloLighting />
      <HoloPedestal />
      <HoloRings />
      <HoloParticles />

      {/* Milestone 2 Anime VRM Avatar mounted on pedestal surface */}
      <group name="avatar-stage-anchor" position={[0, STAGE_FLOOR_Y, 0]}>
        <AvatarEngine />
      </group>
    </group>
  );
}
