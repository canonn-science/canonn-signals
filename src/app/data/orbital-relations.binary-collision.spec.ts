import { OrbitalRelationsCore } from './orbital-relations.core';
import { BODY_TYPE } from './body-types';
import type { SystemBody } from '../home/home.component';

/**
 * Issue #156: a binary's members swinging into a body that orbits the same point as their
 * barycentre. Orbital elements are the Spansh values for Rothie AA-A h389: gas giant `2 g` and
 * the barycentre of `2 h`/`2 i` both orbit `2`, their paths about 168,000 km apart — further
 * than any of the radii, but within the binary's own swing.
 */
describe('OrbitalRelationsCore binary collisions', () => {
  const core = new OrbitalRelationsCore();
  const now = Date.parse('2026-11-29T00:00:00Z');
  const DAY = 86_400_000;

  function node(
    name: string, parent: SystemBody | null, type: string, radius: number | undefined,
    orbit?: [sma: number, e: number, inc: number, argp: number, nodeAngle: number, anomaly: number, period: number, time: string],
  ): SystemBody {
    const [semiMajorAxis, orbitalEccentricity, orbitalInclination, argOfPeriapsis, ascendingNode, meanAnomaly, orbitalPeriod, time] = orbit ?? [];
    const body: SystemBody = {
      bodyData: {
        bodyId: 0, id64: 0n, subType: '', name, type, radius,
        semiMajorAxis, orbitalEccentricity, orbitalInclination, argOfPeriapsis, ascendingNode, meanAnomaly, orbitalPeriod,
        timestamps: time ? { distanceToArrival: time, meanAnomaly: time } : undefined,
      },
      parent, subBodies: [],
    };
    parent?.subBodies.push(body);
    return body;
  }

  function rothie() {
    const star = node('2', null, BODY_TYPE.Star, 289_000);
    const g = node('2 g', star, BODY_TYPE.Planet, 31964.242,
      [0.059289003129353, 0.003824, 0.067035, 43.994017, -53.901319, 36.791143, 9.8364224174537, '2026-09-30T06:35:09Z']);
    const bary = node('Barycentre', star, BODY_TYPE.Barycentre, undefined,
      [0.0604115845394067, 0.009723, 0.006454, 68.916312, -73.321459, 52.157048, 10.1171054497917, '2026-09-30T06:35:13Z']);
    const h = node('2 h', bary, BODY_TYPE.Planet, 30865.96,
      [0.000667164101633948, 0.144444, -7.299509, 355.94144, -133.263363, 201.157849, 2.17992660623843, '2026-09-30T06:35:15Z']);
    const i = node('2 i', bary, BODY_TYPE.Planet, 27893.85,
      [0.000792876373836362, 0.144444, -7.299509, 175.941445, -133.263363, 201.154307, 2.17992660623843, '2026-09-30T06:35:13Z']);
    return { g, bary, h, i };
  }

  // Cross-checked against a separate brute-force scan of the same elements at 2-minute steps.
  const expectedStart = Date.parse('2027-09-29T23:22:00Z');

  it('flags the binary member and the other body against each other', () => {
    const { g, i } = rothie();
    for (const [self, partner] of [[g, '2 i'], [i, '2 g']] as const) {
      const status = core.detectCollisionStatus(self, now);
      expect(status.isCandidate).toBe(true);
      expect(status.partnerName).toBe(partner);
      expect(Math.abs(status.nextCollision!.start.getTime() - expectedStart)).toBeLessThan(5 * 60_000);
      expect(status.combinedRadiiKm).toBeCloseTo(31964.242 + 27893.85, 3);
    }
  });

  it('reports the synodic period of the two carrying orbits, not the binary period', () => {
    const { i } = rothie();
    expect(core.detectCollisionStatus(i, now).synodicPeriodDays).toBeCloseTo(1 / (1 / 9.8364224174537 - 1 / 10.1171054497917), 6);
  });

  it('never treats the barycentre itself as a colliding body', () => {
    const { g, bary } = rothie();
    expect(core.detectCollisionStatus(bary, now).isCandidate).toBe(false);
    // Put the barycentre's path right on 2 g's: still no "collision with Barycentre".
    Object.assign(bary.bodyData, { semiMajorAxis: g.bodyData.semiMajorAxis, orbitalInclination: g.bodyData.orbitalInclination });
    expect(core.upcomingContactsWithin(g, 400, now).map(w => w.partnerName)).not.toContain('Barycentre');
    expect(core.detectCollisionStatus(g, now).simultaneousPartners).not.toContain('Barycentre');
  });

  it('ignores a binary whose swing cannot reach the other orbit', () => {
    const { g, bary } = rothie();
    bary.bodyData.semiMajorAxis = 0.07;
    expect(core.detectCollisionStatus(g, now).isCandidate).toBe(false);
  });

  it('reports how far ahead the binary pair was searched', () => {
    const { g } = rothie();
    // 300 of the slowest period (the binary's own orbit): reached before the sample cap.
    expect(core.detectCollisionStatus(g, now).searchedDays).toBeCloseTo(300 * 10.1171054497917, 3);
  });

  it('does not match a moon of an ordinary planet against anything outside that planet', () => {
    const { g, bary, i } = rothie();
    bary.bodyData.type = BODY_TYPE.Planet;
    expect(core.upcomingContactsWithin(g, 400, now).map(w => w.partnerName)).not.toContain('2 i');
    expect(core.upcomingContactsWithin(i, 400, now).map(w => w.partnerName)).not.toContain('2 g');
  });

  it('plots a nested partner in a shared frame, dipping inside contact distance at the collision', () => {
    const { g } = rothie();
    const contact = core.detectCollisionStatus(g, now).nextCollision!;
    const at = contact.minSeparationAt!.getTime();
    const series = core.partnerSeparationSeries(g, '2 i', at - DAY, at + DAY, 3);
    expect(series[1].sepKm).toBeCloseTo(contact.minSeparationKm, 0);
    expect(series[1].sepKm).toBeLessThan(contact.combinedRadiiKm!);
    expect(core.partnerSeparationSeries(g, 'Nobody', at - DAY, at + DAY, 3)).toEqual([]);
  });
});
