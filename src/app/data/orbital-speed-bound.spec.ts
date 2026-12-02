import { OrbitalRelationsCore } from './orbital-relations.core';
import { BODY_TYPE } from './body-types';
import type { CanonnBiostatsBody } from '../home/home.component';
import { swoiwnsCollisionFamily } from './fixtures/swoiwns-collision';

describe('nested collision speed bound', () => {
  const engine = () => new OrbitalRelationsCore();
  const speed = (body: CanonnBiostatsBody) => (engine() as unknown as {
    maximumOrbitalSpeed(body: CanonnBiostatsBody): number;
  }).maximumOrbitalSpeed(body);

  it('uses periapsis speed with AU/day converted to km/ms', () => {
    const circular = { ...swoiwnsCollisionFamily().bodyData, semiMajorAxis: 1, orbitalPeriod: 1, orbitalEccentricity: 0 };
    const circleSpeed = 2 * Math.PI * 149_597_870.7 / 86_400_000;
    expect(speed(circular)).toBeCloseTo(circleSpeed, 12);
    // At e=0.6 the periapsis-speed multiplier is sqrt(1.6/0.4) = 2.
    expect(speed({ ...circular, orbitalEccentricity: 0.6 })).toBeCloseTo(2 * circleSpeed, 12);
  });

  it('disables pruning when a trustworthy speed cannot be derived', () => {
    const body = swoiwnsCollisionFamily().bodyData;
    for (const invalid of [
      { orbitalPeriod: 0 }, { orbitalPeriod: NaN }, { semiMajorAxis: Infinity },
      { semiMajorAxis: -1 }, { orbitalEccentricity: 1 }, { orbitalEccentricity: NaN },
    ]) {
      expect(speed({ ...body, ...invalid })).toBe(Infinity);
    }
  });

  it('preserves Swoiwns moon contacts while rejecting thousands of unreachable minima', () => {
    const core = engine();
    const refinements = vi.spyOn(core as unknown as {
      sampledMinimum(...args: unknown[]): unknown;
    }, 'sampledMinimum');
    const root = swoiwnsCollisionFamily();
    const now = Date.parse('2026-08-17T19:39:35Z');
    // Stand the moons' parents in as binaries, the only carriers a motion is stacked through.
    for (const parent of root.subBodies) { parent.bodyData.type = BODY_TYPE.Barycentre; }
    const moons = [root.subBodies[0].subBodies[0], root.subBodies[1].subBodies[0]];
    moons.forEach((moon, i) => {
      const status = core.detectCollisionStatus(moon, now);
      expect(status.isCandidate).toBe(true);
      const cousinContacts = status.upcomingCollisions.filter(w => w.partnerName === moons[1 - i].bodyData.name);
      expect(cousinContacts).toHaveLength(3);
      expect(Math.abs(cousinContacts[0].start.getTime() - Date.parse('2026-10-31T14:49:45.960Z'))).toBeLessThanOrEqual(1);
    });
    // Speed-bound pruning keeps the refinement count low.
    expect(refinements.mock.calls.length).toBeGreaterThan(0);
    expect(refinements.mock.calls.length).toBeLessThan(100);
    // Fast (~1-2s) in isolation, but the two real Infinity-horizon searches over live Swoiwns
    // data can crowd the default 5s budget under full-suite parallel load.
  }, 20_000);
});
