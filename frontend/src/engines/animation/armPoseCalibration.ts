const TARGET_ARM_DROP_RAD = 1.24; // ~71 deg below horizontal (~19 deg natural gap from torso)

export interface ArmPoseCalibration {
  xzSign: 1 | -1;
  leftArmZ: number;
  rightArmZ: number;
  leftDownSign: 1 | -1;
  rightDownSign: 1 | -1;
}

/**
 * Computes coordinate-safe upper-arm drop angles from normalized humanoid bone vectors.
 * Handles both VRM 1.0 (+Z forward, +X left) and VRM 0.x (-Z forward, -X left in VRMHumanoidRig)
 * as well as T-pose and A-pose rest elevations.
 */
export function computeArmPoseCalibration(
  isVrm0: boolean,
  leftLowerArmPos?: { x: number; y: number } | null,
  rightLowerArmPos?: { x: number; y: number } | null,
): ArmPoseCalibration {
  const xzSign: 1 | -1 = isVrm0 ? -1 : 1;

  const leftDirX =
    leftLowerArmPos && Math.abs(leftLowerArmPos.x) > 1e-4
      ? leftLowerArmPos.x
      : isVrm0
        ? -1
        : 1;
  const rightDirX =
    rightLowerArmPos && Math.abs(rightLowerArmPos.x) > 1e-4
      ? rightLowerArmPos.x
      : isVrm0
        ? 1
        : -1;

  // Rotating +X toward -Y requires negative Z rotation; rotating -X toward -Y requires positive Z rotation
  const leftDownSign: 1 | -1 = leftDirX >= 0 ? -1 : 1;
  const rightDownSign: 1 | -1 = rightDirX >= 0 ? -1 : 1;

  const leftRestElevation = leftLowerArmPos
    ? Math.atan2(leftLowerArmPos.y, Math.abs(leftDirX))
    : 0;
  const rightRestElevation = rightLowerArmPos
    ? Math.atan2(rightLowerArmPos.y, Math.abs(rightDirX))
    : 0;

  const leftArmZ = leftDownSign * Math.max(0.15, TARGET_ARM_DROP_RAD + leftRestElevation);
  const rightArmZ = rightDownSign * Math.max(0.15, TARGET_ARM_DROP_RAD + rightRestElevation);

  return { xzSign, leftArmZ, rightArmZ, leftDownSign, rightDownSign };
}
