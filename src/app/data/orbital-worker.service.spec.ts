import { OrbitalWorkerService } from './orbital-worker.service';
import { OrbitalRelationsCore } from './orbital-relations.core';
import { SystemBody, CanonnBiostatsBody } from '../home/home.component';
import * as Comlink from 'comlink';

/**
 * The main-thread facade. Its `createProxy()` seam is stubbed per test so these cases never touch
 * the global `Worker` or the real `comlink` module — both of which are shared, and so leak, across
 * files under the Angular builder's non-isolated Vitest default (that shared state made this spec
 * flaky against collision-worker-api.spec.ts, which drives the real Comlink wire).
 *
 * The inline-fallback cases stub the seam to null and assert the async API returns exactly what the
 * core would; the worker-path cases stub it with a fake proxy and assert every method is routed
 * through that single proxy instead of the inline core.
 */
describe('OrbitalWorkerService', () => {
  const now = Date.parse('2026-06-27T00:00:00Z');
  let core: OrbitalRelationsCore;

  beforeEach(() => {
    core = new OrbitalRelationsCore();
  });

  afterEach(() => {
    vi.restoreAllMocks(); // drop the per-instance createProxy spies (belt-and-braces under isolate:false)
  });

  function makeFamily(children: Partial<CanonnBiostatsBody>[]): SystemBody[] {
    const parent: SystemBody = {
      bodyData: { bodyId: 0, name: 'Parent', id64: 0n, subType: '', type: 'Star' } as CanonnBiostatsBody,
      subBodies: [],
      parent: null,
    };
    parent.subBodies = children.map((c, i) => ({
      bodyData: { bodyId: i + 1, name: `Child ${i + 1}`, id64: 0n, subType: '', type: 'Planet', ...c } as CanonnBiostatsBody,
      subBodies: [],
      parent,
    }));
    return parent.subBodies;
  }

  function collidingPair(): SystemBody[] {
    return makeFamily([
      {
        orbitalPeriod: 10, semiMajorAxis: 1, orbitalEccentricity: 0.1, orbitalInclination: 0,
        radius: 60000, meanAnomaly: 0, argOfPeriapsis: 0, ascendingNode: 0,
        timestamps: { meanAnomaly: '2026-06-27T00:00:00Z' } as CanonnBiostatsBody['timestamps'],
      },
      {
        orbitalPeriod: 11, semiMajorAxis: 1, orbitalEccentricity: 0.1, orbitalInclination: 0,
        radius: 60000, meanAnomaly: 0, argOfPeriapsis: 0, ascendingNode: 0,
        timestamps: { meanAnomaly: '2026-06-27T00:00:00Z' } as CanonnBiostatsBody['timestamps'],
      },
    ]);
  }

  /** A ring-bearing binary pair orbiting a shared barycentre (Musca Dark Region SO-Q b5-5 1 & 2). */
  function ringCollidingPair(): { ring1: SystemBody; ring2: SystemBody } {
    const barycentre: SystemBody = { bodyData: { bodyId: 0, name: 'Barycentre', id64: 0n, subType: '', type: 'Barycentre' } as CanonnBiostatsBody, subBodies: [], parent: null };
    const ts = { meanAnomaly: '2026-08-17T19:39:35Z' } as CanonnBiostatsBody['timestamps'];
    const body1: SystemBody = {
      bodyData: {
        bodyId: 1, name: '1', id64: 0n, subType: '', type: 'Planet',
        semiMajorAxis: 0.0000468578213261962, orbitalEccentricity: 0.198392, orbitalInclination: -4.164512,
        argOfPeriapsis: 173.768076, ascendingNode: -100.3383, meanAnomaly: 233.703906,
        orbitalPeriod: 0.283064148217593, timestamps: ts,
      } as CanonnBiostatsBody,
      subBodies: [], parent: barycentre,
    };
    const body2: SystemBody = {
      bodyData: {
        bodyId: 2, name: '2', id64: 0n, subType: '', type: 'Planet',
        semiMajorAxis: 0.0000823957132312579, orbitalEccentricity: 0.198392, orbitalInclination: -4.164512,
        argOfPeriapsis: 353.76807, ascendingNode: -100.3383, meanAnomaly: 233.703906,
        orbitalPeriod: 0.283064148217593, timestamps: ts,
      } as CanonnBiostatsBody,
      subBodies: [], parent: barycentre,
    };
    const ring1: SystemBody = { bodyData: { bodyId: -1, name: '1 Ring', id64: 0n, subType: '', type: 'Ring', innerRadius: 8452, outerRadius: 8454.4 } as CanonnBiostatsBody, subBodies: [], parent: body1 };
    const ring2: SystemBody = { bodyData: { bodyId: -1, name: '2 Ring', id64: 0n, subType: '', type: 'Ring', innerRadius: 7104, outerRadius: 7123.8 } as CanonnBiostatsBody, subBodies: [], parent: body2 };
    barycentre.subBodies = [body1, body2];
    body1.subBodies = [ring1];
    body2.subBodies = [ring2];
    return { ring1, ring2 };
  }

  /** A service whose worker seam is forced off, so every method runs the engine inline. */
  function inlineService(): OrbitalWorkerService {
    const svc = new OrbitalWorkerService();
    vi.spyOn(svc as unknown as { createProxy(): unknown }, 'createProxy').mockReturnValue(null);
    return svc;
  }

  describe('inline fallback (no worker)', () => {
    let service: OrbitalWorkerService;

    beforeEach(() => {
      service = inlineService();
    });

    it('resolves detectCollisionStatus with the same result as the core', async () => {
      const [a] = collidingPair();
      const result = await service.detectCollisionStatus(a, now);
      expect(result.isCandidate).toBe(true);
      expect(result).toEqual(core.detectCollisionStatus(a, now));
    });

    it('resolves upcomingContactsWithin identically to the core', async () => {
      const [a] = collidingPair();
      const result = await service.upcomingContactsWithin(a, 365, now);
      expect(result.length).toBeGreaterThan(0);
      expect(result).toEqual(core.upcomingContactsWithin(a, 365, now));
    });

    it('resolves partnerSeparationSeries identically to the core', async () => {
      const [a, b] = collidingPair();
      const endMs = now + 200 * 24 * 60 * 60 * 1000;
      const result = await service.partnerSeparationSeries(a, b.bodyData.name, now, endMs, 50);
      expect(result.length).toBe(50);
      expect(result).toEqual(core.separationSeries(a.bodyData, b.bodyData, now, endMs, 50));
    });

    it('resolves simultaneousCollisionsWithin identically to the core', async () => {
      const [a] = collidingPair();
      const result = await service.simultaneousCollisionsWithin(a, 180, now);
      expect(result).toEqual(core.simultaneousCollisionsWithin(a, 180, now));
    });

    it('falls back cleanly for a parentless body (nothing to serialize → not a candidate)', async () => {
      const orphan: SystemBody = {
        bodyData: { bodyId: 1, name: 'Lonely', id64: 0n, subType: '', type: 'Planet' } as CanonnBiostatsBody,
        subBodies: [],
        parent: null,
      };
      const result = await service.detectCollisionStatus(orphan, now);
      expect(result.isCandidate).toBe(false);
    });

    it('resolves detectRingCollisionStatus with the same result as the core', async () => {
      const { ring1 } = ringCollidingPair();
      const result = await service.detectRingCollisionStatus(ring1, now);
      expect(result.isCandidate).toBe(true);
      expect(result).toEqual(core.detectRingCollisionStatus(ring1, now));
    });

    it('resolves ringContactsWithin identically to the core', async () => {
      const { ring1, ring2 } = ringCollidingPair();
      const result = await service.ringContactsWithin(ring1, ring2, 5, now);
      expect(result.length).toBeGreaterThan(0);
      expect(result).toEqual(core.ringContactsWithin(ring1, ring2, 5, now));
    });

    it('resolves ringSeparationSeries identically to the core', async () => {
      const { ring1, ring2 } = ringCollidingPair();
      const endMs = now + 5 * 24 * 60 * 60 * 1000;
      const result = await service.ringSeparationSeries(ring1, ring2, now, endMs, 20);
      expect(result.length).toBe(20);
      expect(result).toEqual(core.ringSeparationSeries(ring1, ring2, now, endMs, 20));
    });
  });

  describe('worker path (proxy available)', () => {
    /** A fake Comlink proxy; each method resolves the value the shared worker would post back. */
    function fakeProxy() {
      return {
        detectCollisionStatus: vi.fn().mockResolvedValue({
          isCandidate: true, partnerName: 'From Worker', synodicPeriodDays: 1,
          nextCollision: null, upcomingCollisions: [], combinedRadiiKm: 1, simultaneousPartners: [],
        }),
        // Aligned to flattenSystem's depth-first order for collidingPair()'s tree: [Parent, Child 1, Child 2].
        detectCollisionStatuses: vi.fn().mockResolvedValue([
          { isCandidate: false, partnerName: null, synodicPeriodDays: null, nextCollision: null, upcomingCollisions: [], combinedRadiiKm: null, simultaneousPartners: [] },
          {
            isCandidate: true, partnerName: 'From Worker', synodicPeriodDays: 1,
            nextCollision: null, upcomingCollisions: [], combinedRadiiKm: 1, simultaneousPartners: [],
          },
          {
            isCandidate: true, partnerName: 'Self', synodicPeriodDays: 1,
            nextCollision: null, upcomingCollisions: [], combinedRadiiKm: 1, simultaneousPartners: [],
          },
        ]),
        simultaneousCollisionsWithin: vi.fn().mockResolvedValue([]),
        upcomingContactsWithin: vi.fn().mockResolvedValue([]),
        partnerSeparationSeries: vi.fn().mockResolvedValue([]),
        detectRingCollisionStatus: vi.fn().mockResolvedValue({
          isCandidate: true, self: { name: 'Self', kind: 'ring', path: [0] }, partner: { name: 'From Worker', kind: 'ring', path: [1] },
          combinedRadiiKm: 1, combinedRadiiMinKm: 0, synodicPeriodDays: 1, nextCollision: null, upcomingCollisions: [],
        }),
        detectRingCollisionStatuses: vi.fn().mockResolvedValue([
          { isCandidate: false, self: null, partner: null, combinedRadiiKm: null, combinedRadiiMinKm: null, synodicPeriodDays: null, nextCollision: null, upcomingCollisions: [] },
          { isCandidate: false, self: null, partner: null, combinedRadiiKm: null, combinedRadiiMinKm: null, synodicPeriodDays: null, nextCollision: null, upcomingCollisions: [] },
          {
            isCandidate: true,
            self: { name: 'Self', kind: 'ring', path: [0, 0] },
            partner: { name: 'From Worker', kind: 'ring', path: [1, 0] },
            combinedRadiiKm: 1,
            combinedRadiiMinKm: 0,
            synodicPeriodDays: 1,
            nextCollision: null,
            upcomingCollisions: [],
          },
          { isCandidate: false, self: null, partner: null, combinedRadiiKm: null, combinedRadiiMinKm: null, synodicPeriodDays: null, nextCollision: null, upcomingCollisions: [] },
          {
            isCandidate: true,
            self: { name: 'From Worker', kind: 'ring', path: [1, 0] },
            partner: { name: 'Self', kind: 'ring', path: [0, 0] },
            combinedRadiiKm: 1,
            combinedRadiiMinKm: 0,
            synodicPeriodDays: 1,
            nextCollision: null,
            upcomingCollisions: [],
          },
        ]),
        ringContactsWithin: vi.fn().mockResolvedValue([]),
        ringSeparationSeries: vi.fn().mockResolvedValue([]),
      };
    }

    /** Builds a service whose seam yields `proxy`, and returns both plus the spy on the seam. */
    function serviceWith(proxy: unknown) {
      const svc = new OrbitalWorkerService();
      const createSpy = vi.spyOn(svc as unknown as { createProxy(): unknown }, 'createProxy').mockReturnValue(proxy);
      return { svc, createSpy };
    }

    function fakeWorker() {
      const listeners = new Map<string, (event: Event) => void>();
      return {
        addEventListener: vi.fn((type: string, listener: (event: Event) => void) => listeners.set(type, listener)),
        terminate: vi.fn(),
        fail(type: 'error' | 'messageerror' = 'error') {
          const event = type === 'error'
            ? Object.assign(new Event(type), { error: new Error('worker crashed') })
            : new Event(type);
          listeners.get(type)?.(event);
        },
      };
    }

    it('routes every method through a single shared proxy instead of the inline core', async () => {
      const proxy = fakeProxy();
      const { svc, createSpy } = serviceWith(proxy);
      const [a, b] = collidingPair();

      const status = await svc.detectCollisionStatus(a, now);
      expect(status.partnerName).toBe('From Worker'); // came from the proxy, not the local core
      expect(proxy.detectCollisionStatuses).toHaveBeenCalledOnce();

      await svc.simultaneousCollisionsWithin(a, 180, now);
      await svc.upcomingContactsWithin(a, 180, now);
      await svc.partnerSeparationSeries(a, b.bodyData.name, now, now + 1000, 10);
      expect(proxy.simultaneousCollisionsWithin).toHaveBeenCalledOnce();
      expect(proxy.upcomingContactsWithin).toHaveBeenCalledOnce();
      expect(proxy.partnerSeparationSeries).toHaveBeenCalledOnce();

      const { ring1, ring2 } = ringCollidingPair();
      const ringStatus = await svc.detectRingCollisionStatus(ring1, now);
      expect(ringStatus.partner?.name).toBe('From Worker'); // came from the proxy, not the local core
      await svc.ringContactsWithin(ring1, ring2, 5, now);
      await svc.ringSeparationSeries(ring1, ring2, now, now + 1000, 10);
      expect(proxy.detectRingCollisionStatuses).toHaveBeenCalledOnce();
      expect(proxy.detectRingCollisionStatus).not.toHaveBeenCalled();
      expect(proxy.ringContactsWithin).toHaveBeenCalledWith(expect.anything(), [1, 0], 5, now);
      expect(proxy.ringSeparationSeries).toHaveBeenCalledWith(expect.anything(), [1, 0], now, now + 1000, 10);

      // The worker + its proxy are created once and reused across every call.
      expect(createSpy).toHaveBeenCalledOnce();
    });

    it('reuses one cached whole-system ring analysis for multiple bodies in the same system', async () => {
      const proxy = fakeProxy();
      const { svc } = serviceWith(proxy);
      const { ring1, ring2 } = ringCollidingPair();

      const first = await svc.detectRingCollisionStatus(ring1, now);
      const second = await svc.detectRingCollisionStatus(ring2, now);

      expect(first.partner?.name).toBe('From Worker');
      expect(second.partner?.name).toBe('Self');
      expect(proxy.detectRingCollisionStatuses).toHaveBeenCalledOnce();
      expect(proxy.detectRingCollisionStatus).not.toHaveBeenCalled();
    });

    it('reuses one cached whole-system collision analysis for multiple bodies in the same system', async () => {
      const proxy = fakeProxy();
      const { svc } = serviceWith(proxy);
      const [a, b] = collidingPair();

      const first = await svc.detectCollisionStatus(a, now);
      const second = await svc.detectCollisionStatus(b, now);

      expect(first.partnerName).toBe('From Worker');
      expect(second.partnerName).toBe('Self');
      expect(proxy.detectCollisionStatuses).toHaveBeenCalledOnce();
      expect(proxy.detectCollisionStatus).not.toHaveBeenCalled();
    });

    it('still falls back to the inline core when a body has no parent (nothing to serialize)', async () => {
      const proxy = fakeProxy();
      const { svc } = serviceWith(proxy);
      const orphan: SystemBody = {
        bodyData: { bodyId: 1, name: 'Lonely', id64: 0n, subType: '', type: 'Planet' } as CanonnBiostatsBody,
        subBodies: [],
        parent: null,
      };

      const result = await svc.detectCollisionStatus(orphan, now);
      expect(result.isCandidate).toBe(false);
      expect(proxy.detectCollisionStatuses).not.toHaveBeenCalled(); // never crossed the wire
    });

    it('falls back to the inline core when the proxy cannot be created, and latches (no retry)', async () => {
      const { svc, createSpy } = serviceWith(null); // createProxy yields null → worker unavailable
      const [a] = collidingPair();

      const result = await svc.detectCollisionStatus(a, now);
      expect(result.isCandidate).toBe(true);
      expect(result.partnerName).toBe('Child 2');
      expect(result).toEqual(core.detectCollisionStatus(a, now));

      // A second call does not retry construction — the unavailable state is latched.
      await svc.upcomingContactsWithin(a, 365, now);
      expect(createSpy).toHaveBeenCalledOnce();
    });

    it('terminates the worker and retries inline when a Comlink RPC rejects', async () => {
      const proxy = fakeProxy();
      proxy.detectCollisionStatuses.mockRejectedValueOnce(new Error('RPC rejected'));
      const { svc, createSpy } = serviceWith(proxy);
      const worker = fakeWorker();
      (svc as unknown as { registerWorker(worker: Worker): void }).registerWorker(worker as unknown as Worker);
      const [a] = collidingPair();

      await expect(svc.detectCollisionStatus(a, now)).resolves.toEqual(core.detectCollisionStatus(a, now));
      expect(worker.terminate).toHaveBeenCalledOnce();

      await svc.upcomingContactsWithin(a, 365, now);
      expect(createSpy).toHaveBeenCalledOnce();
      expect(proxy.upcomingContactsWithin).not.toHaveBeenCalled();
    });

    it('wakes other pending RPCs immediately when one call rejects', async () => {
      let rejectFirst!: (reason: unknown) => void;
      const firstRpc = new Promise<never>((_, reject) => { rejectFirst = reject; });
      const proxy = fakeProxy();
      proxy.detectCollisionStatuses
        .mockReturnValueOnce(firstRpc)
        .mockReturnValueOnce(new Promise(() => undefined));
      const { svc } = serviceWith(proxy);
      const worker = fakeWorker();
      (svc as unknown as { registerWorker(worker: Worker): void }).registerWorker(worker as unknown as Worker);
      // Two *separate* systems (not two bodies from the same collidingPair() tree) — same-system
      // bodies now share one cached whole-system request, so this needs genuinely independent RPCs.
      const [a] = collidingPair();
      const [b] = collidingPair();

      const first = svc.detectCollisionStatus(a, now);
      const second = svc.detectCollisionStatus(b, now);
      rejectFirst(new Error('first RPC rejected'));

      await expect(first).resolves.toEqual(core.detectCollisionStatus(a, now));
      await expect(second).resolves.toEqual(core.detectCollisionStatus(b, now));
      expect(worker.terminate).toHaveBeenCalledOnce();
    });

    it('uses the captured failure signal when the worker is disabled as an RPC starts', async () => {
      const proxy = fakeProxy();
      const { svc } = serviceWith(proxy);
      const worker = fakeWorker();
      (svc as unknown as { registerWorker(worker: Worker): void }).registerWorker(worker as unknown as Worker);
      proxy.detectCollisionStatuses.mockImplementationOnce(() => {
        (svc as unknown as { disableWorker(reason: unknown): void }).disableWorker(new Error('disabled during call'));
        return new Promise(() => undefined);
      });
      const [a] = collidingPair();

      await expect(svc.detectCollisionStatus(a, now)).resolves.toEqual(core.detectCollisionStatus(a, now));
      expect(worker.terminate).toHaveBeenCalledOnce();
    });

    it('handles an asynchronous Comlink proxy-release rejection', async () => {
      const proxy = fakeProxy() as ReturnType<typeof fakeProxy> & { [Comlink.releaseProxy]: ReturnType<typeof vi.fn> };
      proxy[Comlink.releaseProxy] = vi.fn().mockRejectedValue(new Error('release failed'));
      proxy.detectCollisionStatuses.mockRejectedValueOnce(new Error('RPC rejected'));
      const { svc } = serviceWith(proxy);
      const worker = fakeWorker();
      (svc as unknown as { registerWorker(worker: Worker): void }).registerWorker(worker as unknown as Worker);
      const [a] = collidingPair();

      await expect(svc.detectCollisionStatus(a, now)).resolves.toEqual(core.detectCollisionStatus(a, now));
      await Promise.resolve();
      expect(proxy[Comlink.releaseProxy]).toHaveBeenCalledOnce();
      expect(worker.terminate).toHaveBeenCalledOnce();
    });

    it('retries a pending Comlink RPC inline when the worker emits an error', async () => {
      const proxy = fakeProxy();
      proxy.detectCollisionStatuses.mockReturnValueOnce(new Promise(() => undefined));
      const { svc } = serviceWith(proxy);
      const worker = fakeWorker();
      (svc as unknown as { registerWorker(worker: Worker): void }).registerWorker(worker as unknown as Worker);
      const [a] = collidingPair();

      const result = svc.detectCollisionStatus(a, now);
      worker.fail();

      await expect(result).resolves.toEqual(core.detectCollisionStatus(a, now));
      expect(worker.terminate).toHaveBeenCalledOnce();
    });

    it('times out a silently pending RPC and retries inline', async () => {
      vi.useFakeTimers();
      try {
        const proxy = fakeProxy();
        proxy.detectCollisionStatuses.mockReturnValueOnce(new Promise(() => undefined));
        const { svc } = serviceWith(proxy);
        const [a] = collidingPair();

        const result = svc.detectCollisionStatus(a, now);
        await vi.advanceTimersByTimeAsync(30_000);

        await expect(result).resolves.toEqual(core.detectCollisionStatus(a, now));
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not permanently disable the worker after one timed-out RPC', async () => {
      vi.useFakeTimers();
      try {
        const proxy = fakeProxy();
        proxy.detectCollisionStatuses
          .mockReturnValueOnce(new Promise(() => undefined))
          .mockResolvedValueOnce([
            { isCandidate: false, partnerName: null, synodicPeriodDays: null, nextCollision: null, upcomingCollisions: [], combinedRadiiKm: null, simultaneousPartners: [] },
            {
              isCandidate: true, partnerName: 'Recovered Worker', synodicPeriodDays: 1,
              nextCollision: null, upcomingCollisions: [], combinedRadiiKm: 1, simultaneousPartners: [],
            },
            { isCandidate: false, partnerName: null, synodicPeriodDays: null, nextCollision: null, upcomingCollisions: [], combinedRadiiKm: null, simultaneousPartners: [] },
          ]);
        const { svc, createSpy } = serviceWith(proxy);
        const [a] = collidingPair();

        const first = svc.detectCollisionStatus(a, now);
        await vi.advanceTimersByTimeAsync(30_000);
        await expect(first).resolves.toEqual(core.detectCollisionStatus(a, now));

        await expect(svc.detectCollisionStatus(a, now)).resolves.toMatchObject({ partnerName: 'Recovered Worker' });
        expect(proxy.detectCollisionStatuses).toHaveBeenCalledTimes(2);
        expect(createSpy).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('runs inline in a real jsdom environment, where no Worker global exists', async () => {
    // Exercises the un-stubbed createProxy() seam: jsdom has no `Worker`, so it returns null and the
    // facade resolves via the inline engine. Guards the production no-worker branch.
    const svc = new OrbitalWorkerService();
    const [a] = collidingPair();
    const result = await svc.detectCollisionStatus(a, now);
    expect(result).toEqual(core.detectCollisionStatus(a, now));
  });
});
