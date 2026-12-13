import assert from 'node:assert/strict';
import test from 'node:test';
import { computeArmPoseCalibration } from '../armPoseCalibration.ts';
import { AvatarStateMachine } from '../AvatarStateMachine.ts';
import {
  AVATAR_EXPRESSIONS,
  ExpressionController,
  type AvatarExpressionName,
} from '../ExpressionController.ts';
import {
  LipSyncVisemeDriver,
  VRM_VISEMES,
  normalizeVisemeWeights,
  type VisemeWeights,
} from '../LipSyncVisemeDriver.ts';

function createMockExpressionManager(keys: string[]) {
  const values = new Map<string, number>();
  const expressionMap: Record<string, object> = {};
  for (const key of keys) {
    values.set(key, 0);
    expressionMap[key] = {};
  }

  return {
    expressionMap,
    getExpression(name: string) {
      return Object.prototype.hasOwnProperty.call(expressionMap, name) ? expressionMap[name] : null;
    },
    setValue(name: string, weight: number) {
      if (Object.prototype.hasOwnProperty.call(expressionMap, name)) {
        values.set(name, Math.max(0, Math.min(1, weight)));
      }
    },
    getValue(name: string) {
      return values.get(name) ?? 0;
    },
  };
}

test('AvatarStateMachine transitions deterministically across all 7 states and auto-returns BOOTING/REACTING to IDLE', () => {
  const autoTransitions: string[] = [];
  const fsm = new AvatarStateMachine('BOOTING', (next) => autoTransitions.push(next));

  assert.equal(fsm.currentState, 'BOOTING');
  fsm.update(1.2);
  assert.equal(fsm.currentState, 'IDLE');
  assert.deepEqual(autoTransitions, ['IDLE']);

  for (const state of ['LISTENING', 'THINKING', 'SPEAKING', 'SLEEP'] as const) {
    fsm.transitionTo(state);
    assert.equal(fsm.currentState, state);
  }
  assert.equal(fsm.profile.eyelidsClosed, true);

  fsm.transitionTo('REACTING');
  assert.equal(fsm.currentState, 'REACTING');
  fsm.update(1.3);
  assert.equal(fsm.currentState, 'IDLE');
});

test('ExpressionController blends all 5 expressions smoothly, supports VRM 0.x aliases, and coordinates blink + mouth attenuation', () => {
  const mockMgr = createMockExpressionManager([
    'neutral',
    'happy',
    'sad',
    'angry',
    'relaxed',
    'Surprised',
    'blink',
  ]);
  const controller = new ExpressionController();
  const supported = controller.bind(mockMgr as never);

  for (const expr of AVATAR_EXPRESSIONS) {
    assert.ok(supported.includes(expr), `Expected expression ${expr} to be supported`);
  }

  const fsm = new AvatarStateMachine('IDLE');
  for (const expr of ['happy', 'sad', 'angry', 'relaxed', 'surprised'] as AvatarExpressionName[]) {
    controller.setExpression(expr, 0.9);
    let mouthAttenuation = 1;
    for (let i = 0; i < 20; i += 1) {
      mouthAttenuation = controller.update(0.05, mockMgr as never, fsm.profile, false);
    }
    const resolvedName = expr === 'surprised' ? 'Surprised' : expr;
    assert.ok(mockMgr.getValue(resolvedName) > 0.85, `${expr} should reach target weight`);
    assert.ok(mouthAttenuation >= 0.45 && mouthAttenuation <= 1.0);
  }

  // SLEEP state closes eyelids smoothly
  fsm.transitionTo('SLEEP');
  for (let i = 0; i < 20; i += 1) {
    controller.update(0.05, mockMgr as never, fsm.profile, false);
  }
  assert.ok(mockMgr.getValue('blink') > 0.95);
});

test('LipSyncVisemeDriver clamps combined visemes and drives all 5 VRM viseme pulses cleanly', () => {
  const weights: VisemeWeights = { aa: 0.7, ih: 0.6, ou: 0.5, ee: 0, oh: 0 };
  normalizeVisemeWeights(weights);
  const sum = weights.aa + weights.ih + weights.ou + weights.ee + weights.oh;
  assert.ok(sum <= 0.8501, `Combined viseme sum ${sum} must not exceed 0.85`);

  const mockMgr = createMockExpressionManager([...VRM_VISEMES]);
  const driver = new LipSyncVisemeDriver();

  for (const viseme of VRM_VISEMES) {
    driver.triggerVisemePulse(viseme, 0.5);
    for (let i = 0; i < 8; i += 1) {
      driver.update(0.03, mockMgr as never, 1.0);
    }
    assert.ok(mockMgr.getValue(viseme) > 0.4, `Viseme ${viseme} should activate`);
    // Let pulse decay
    for (let i = 0; i < 30; i += 1) {
      driver.update(0.05, mockMgr as never, 1.0);
    }
    assert.equal(mockMgr.getValue(viseme), 0);
  }

  driver.dispose();
});

test('computeArmPoseCalibration drops both arms downward (-Y) for both VRM 1.0 and VRM 0.x rigs', () => {
  // VRM 1.0 T-pose: left arm extends +X, right arm extends -X
  const vrm1 = computeArmPoseCalibration(false, { x: 0.22, y: 0 }, { x: -0.22, y: 0 });
  assert.equal(vrm1.xzSign, 1);
  assert.ok(vrm1.leftArmZ < -1.0, 'VRM 1.0 leftUpperArm rotates clockwise (-Z) to drop +X down');
  assert.ok(vrm1.rightArmZ > 1.0, 'VRM 1.0 rightUpperArm rotates counter-clockwise (+Z) to drop -X down');

  // VRM 0.x T-pose: left arm extends -X, right arm extends +X in unrotated VRMHumanoidRig
  const vrm0 = computeArmPoseCalibration(true, { x: -0.22, y: 0 }, { x: 0.22, y: 0 });
  assert.equal(vrm0.xzSign, -1);
  assert.ok(vrm0.leftArmZ > 1.0, 'VRM 0.x leftUpperArm rotates counter-clockwise (+Z) to drop -X down');
  assert.ok(vrm0.rightArmZ < -1.0, 'VRM 0.x rightUpperArm rotates clockwise (-Z) to drop +X down');

  // A-pose model (arms already angled ~28 deg down): adds smaller delta so arms stay beside torso
  const aPose = computeArmPoseCalibration(true, { x: -0.2, y: -0.11 }, { x: 0.2, y: -0.11 });
  assert.ok(aPose.leftArmZ > 0.5 && aPose.leftArmZ < vrm0.leftArmZ);
  assert.ok(aPose.rightArmZ < -0.5 && aPose.rightArmZ > vrm0.rightArmZ);
});
