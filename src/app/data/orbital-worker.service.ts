import { Injectable } from '@angular/core';
import * as Comlink from 'comlink';
import type { SystemBody } from '../home/home.component';
import { OrbitalRelationsCore } from './orbital-relations.core';
import type { CollisionStatus, SimultaneousCollision, CollisionWindow, SeparationSample, RingCollisionStatus } from './orbital-relations.core';
import { bodyPathFromRoot, serializeSystemTree } from './collision-request';
import type { CollisionWorkerApi } from './collision-worker-api';

const WORKER_CALL_TIMEOUT_MS = 30_000;
/** Shared freshness window for {@link ringCollisionStatusCache} and {@link collisionStatusCache}. */
const ANALYSIS_CACHE_WINDOW_MS = 3000;

/**
 * Main-thread facade for the heavy collision engine, run off the UI thread in a single shared
 * {@link https://github.com/GoogleChromeLabs/comlink Comlink} worker so the 3D orbit search never
 * janks rendering. The worker is created lazily on first use and reused for the app's lifetime.
 *
 * When no `Worker` is available (jsdom unit tests, SSR), a worker fails/rejects, a call times out,
 * or a body has no parent and there is nothing to serialize, each method falls back to running the
 * framework-free
 * {@link OrbitalRelationsCore} inline against the live tree and resolving a Promise, so callers get
 * one uniform async API regardless of environment.
 *
 * ## Adding another off-thread calculation
 * 1. add the method to a framework-free core (this one or a sibling under `data/`);
 * 2. add a wrapper to {@link CollisionWorkerApi} + `createCollisionApi` (rehydrate a DTO if it
 *    needs tree context, else pass flat args);
 * 3. add an `async` passthrough here mirroring the pattern below.
 * The single shared worker and Comlink wiring are reused — no new plumbing.
 */
@Injectable({ providedIn: 'root' })
export class OrbitalWorkerService {
  /** Comlink proxy to the shared worker; created on first heavy call, null until then. */
  private proxy: Comlink.Remote<CollisionWorkerApi> | null = null;
  /** Worker backing {@link proxy}, retained so a failed runtime can be terminated. */
  private worker: Worker | null = null;
  /** Rejects active RPC races when the worker reports a module/runtime or message error. */
  private workerFailure: Promise<never> | null = null;
  /** Rejector paired with {@link workerFailure}, retained so any disable path wakes all RPCs. */
  private rejectWorkerFailure: ((reason: unknown) => void) | null = null;
  /** Latched once the worker can't be constructed, so we stop retrying and stay on the inline path. */
  private workerUnavailable = false;
  /** Engine instance for the inline (no-worker) fallback and for bodies with no parent. */
  private readonly inline = new OrbitalRelationsCore();
  /**
   * Shared per-system ring-analysis cache so one worker job feeds every recursively rendered row.
   * Freshness is judged by real wall-clock time elapsed since the entry was created (`createdAt`),
   * not by how close the caller's `now` argument is to the cached one — `now` can be a simulated
   * time (see `AppService.nowOverride`), and even when it's real, comparing two caller-supplied
   * timestamps meant a large system whose rows took longer than the window to mount would have
   * later rows miss the cache and each kick off their own redundant whole-tree scan. Using actual
   * elapsed time means every row asking "now" (in whatever clock) while a scan is in flight, or
   * shortly after one lands, shares that one result regardless of how long mounting takes.
   */
  private readonly ringCollisionStatusCache = new WeakMap<SystemBody, {
    createdAt: number;
    promise: Promise<RingCollisionStatus[]>;
  }>();
  /**
   * The planetary-collision analogue of {@link ringCollisionStatusCache}: without it, each row's
   * own {@link detectCollisionStatus} call independently rediscovers and re-searches every pair it's
   * part of, even when another row already paid for that exact same pair (a moon's "aunt/uncle"
   * contact and its aunt/uncle's own "niece/nephew" view of it, say) — see
   * {@link OrbitalRelationsCore.detectCollisionStatuses}, which shares each pair's search once
   * across every body in the batch.
   */
  private readonly collisionStatusCache = new WeakMap<SystemBody, {
    createdAt: number;
    promise: Promise<CollisionStatus[]>;
  }>();
  /**
   * Per-root cache of each body's index within its system's fixed flattened order, so recursively
   * rendered rows share one tree flatten instead of each re-walking the whole tree (and doing a
   * linear `indexOf`) just to find their own index — turning what was O(bodies²) main-thread work
   * per system into O(bodies). Safe to keep for the root's lifetime: the flattened order only
   * depends on tree shape, which doesn't change while a loaded system's `SystemBody` nodes are
   * being rendered.
   */
  private readonly systemIndexCache = new WeakMap<SystemBody, Map<SystemBody, number>>();

  /** Lazily spins up the shared worker and its Comlink proxy; null when a worker can't be used. */
  private getProxy(): Comlink.Remote<CollisionWorkerApi> | null {
    if (this.workerUnavailable) { return null; }
    if (!this.proxy) {
      this.proxy = this.createProxy();
      if (!this.proxy) {
        // No worker available (SSR/jsdom) or its construction failed: latch off so we stop retrying
        // and run the engine inline on the main thread rather than leaving collision status blank.
        this.workerUnavailable = true;
        return null;
      }
    }
    return this.proxy;
  }

  /**
   * Constructs the shared worker and wraps it in a Comlink proxy, or returns null when workers are
   * unavailable (SSR/jsdom) or blocked (CSP / unresolvable worker URL). Isolated as a `protected`
   * seam so unit tests can substitute a fake proxy on the instance — the alternative, mocking the
   * global `Worker` and the `comlink` module, leaks across files under the Angular builder's
   * non-isolated Vitest default and made these tests flaky. The real Comlink wire is covered by
   * collision-worker-api.spec.ts.
   */
  protected createProxy(): Comlink.Remote<CollisionWorkerApi> | null {
    if (typeof Worker === 'undefined') { return null; }
    try {
      const worker = new Worker(new URL('./collision.worker', import.meta.url), { type: 'module' });
      this.registerWorker(worker);
      return Comlink.wrap<CollisionWorkerApi>(worker);
    } catch (error) {
      this.disableWorker(error);
      return null;
    }
  }

  /** Registers runtime failure listeners before the first Comlink request can be made. */
  private registerWorker(worker: Worker): void {
    this.worker = worker;
    let rejectFailure!: (reason: unknown) => void;
    const failure = new Promise<never>((_, reject) => { rejectFailure = reject; });
    // A failure can happen between calls. Mark the shared promise handled while retaining its
    // rejected state so the next/current Promise.race still takes the inline fallback path.
    void failure.catch(() => undefined);
    this.workerFailure = failure;
    this.rejectWorkerFailure = rejectFailure;

    const fail = (event: Event): void => {
      const reason = 'error' in event && event.error
        ? event.error
        : new Error(event.type === 'messageerror' ? 'Collision worker message error' : 'Collision worker runtime error');
      this.disableWorker(reason);
    };
    worker.addEventListener('error', fail);
    worker.addEventListener('messageerror', fail);
  }

  /** Permanently switches this service instance to inline execution after a worker failure. */
  private disableWorker(reason: unknown = new Error('Collision worker disabled')): void {
    const proxy = this.proxy;
    const worker = this.worker;
    const rejectFailure = this.rejectWorkerFailure;
    this.proxy = null;
    this.worker = null;
    this.workerFailure = null;
    this.rejectWorkerFailure = null;
    this.workerUnavailable = true;
    // Wake every RPC racing this shared signal before terminating the transport. Without this,
    // calls other than the one that observed a rejection/timeout wait for their own watchdogs.
    rejectFailure?.(reason);

    try {
      const release = proxy?.[Comlink.releaseProxy]();
      void Promise.resolve(release).catch(() => undefined);
    } catch {
      // A broken transport may also reject release; worker termination below is authoritative.
    }
    worker?.terminate();
  }

  /** Runs one worker RPC, retrying inline after rejection, worker failure, or a silent hang. */
  private async runWithFallback<T>(
    workerCall: () => Promise<T>,
    inlineCall: () => T,
    workerFailure: Promise<never> | null,
  ): Promise<T> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timeoutError = new Error('Collision worker call timed out');
    const timedOut = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(timeoutError), WORKER_CALL_TIMEOUT_MS);
    });

    try {
      const call = workerCall();
      const races: Promise<T>[] = [call, timedOut];
      if (workerFailure) { races.push(workerFailure); }
      return await Promise.race(races);
    } catch (error) {
      // A timeout is scoped to this request: the worker may still answer later or serve subsequent
      // calls, so do not permanently move CPU-heavy work onto the main thread. Transport/runtime
      // errors still disable the broken worker and wake every RPC sharing its failure signal.
      if (error !== timeoutError) { this.disableWorker(error); }
      return inlineCall();
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Off-thread {@link OrbitalRelationsCore.detectCollisionStatus}. Cache one whole-system analysis
   * per root/time (mirroring {@link detectRingCollisionStatus} exactly) so the recursive body rows
   * share a single worker job, and — more importantly here — so each unique colliding *pair* is
   * searched once instead of once per row that discovers it (see
   * {@link OrbitalRelationsCore.detectCollisionStatuses}).
   */
  async detectCollisionStatus(body: SystemBody, now: number): Promise<CollisionStatus> {
    // A parentless body has nothing to compare against (the core bails out immediately on
    // `!body.parent`) — skip the whole batch/cache path for a result that's always "not a candidate".
    if (!body.parent) { return this.inline.detectCollisionStatus(body, now); }

    const root = this.systemRoot(body);
    const focusIndex = this.indexInSystem(root, body);
    if (focusIndex < 0) { return this.inline.detectCollisionStatus(body, now); }

    const cached = this.collisionStatusCache.get(root);
    let promise = cached && (Date.now() - cached.createdAt) < ANALYSIS_CACHE_WINDOW_MS ? cached.promise : null;
    if (!promise) {
      promise = this.detectCollisionStatuses(root, now);
      this.collisionStatusCache.set(root, { createdAt: Date.now(), promise });
    }
    return promise.then(statuses => statuses[focusIndex] ?? this.inline.detectCollisionStatus(body, now));
  }

  private async detectCollisionStatuses(body: SystemBody, now: number): Promise<CollisionStatus[]> {
    const proxy = this.getProxy();
    const workerFailure = this.workerFailure;
    const dto = proxy ? serializeSystemTree(body) : null;
    if (!proxy || this.workerUnavailable || !dto) { return this.inline.detectCollisionStatuses(body, now); }
    return this.runWithFallback(
      () => proxy.detectCollisionStatuses(dto, now),
      () => this.inline.detectCollisionStatuses(body, now),
      workerFailure,
    );
  }

  /** Off-thread {@link OrbitalRelationsCore.simultaneousCollisionsWithin}. */
  async simultaneousCollisionsWithin(body: SystemBody, horizonDays: number, now: number): Promise<SimultaneousCollision[]> {
    const proxy = this.getProxy();
    const workerFailure = this.workerFailure;
    const dto = proxy && body.parent ? serializeSystemTree(body) : null;
    if (!proxy || this.workerUnavailable || !dto) { return this.inline.simultaneousCollisionsWithin(body, horizonDays, now); }
    return this.runWithFallback(
      () => proxy.simultaneousCollisionsWithin(dto, horizonDays, now),
      () => this.inline.simultaneousCollisionsWithin(body, horizonDays, now),
      workerFailure,
    );
  }

  /** Off-thread {@link OrbitalRelationsCore.upcomingContactsWithin}. */
  async upcomingContactsWithin(body: SystemBody, horizonDays: number, now: number): Promise<CollisionWindow[]> {
    const proxy = this.getProxy();
    const workerFailure = this.workerFailure;
    const dto = proxy && body.parent ? serializeSystemTree(body) : null;
    if (!proxy || this.workerUnavailable || !dto) { return this.inline.upcomingContactsWithin(body, horizonDays, now); }
    return this.runWithFallback(
      () => proxy.upcomingContactsWithin(dto, horizonDays, now),
      () => this.inline.upcomingContactsWithin(body, horizonDays, now),
      workerFailure,
    );
  }

  /** Off-thread {@link OrbitalRelationsCore.partnerSeparationSeries}. */
  async partnerSeparationSeries(body: SystemBody, partnerName: string, startMs: number, endMs: number, samples: number): Promise<SeparationSample[]> {
    const proxy = this.getProxy();
    const workerFailure = this.workerFailure;
    const dto = proxy && body.parent ? serializeSystemTree(body) : null;
    const inline = () => this.inline.partnerSeparationSeries(body, partnerName, startMs, endMs, samples);
    if (!proxy || this.workerUnavailable || !dto) { return inline(); }
    return this.runWithFallback(
      () => proxy.partnerSeparationSeries(dto, partnerName, startMs, endMs, samples),
      inline,
      workerFailure,
    );
  }

  /**
   * Off-thread {@link OrbitalRelationsCore.detectRingCollisionStatus}. Ring collisions scan the
   * whole system tree, same as the planetary methods above (both now serialize via
   * {@link serializeSystemTree} — the planetary engine needs full ancestry too, to reach a moon's
   * "aunt/uncle" and "cousin" nested collision partners). Cache one whole-system analysis per
   * root/time so the recursive body rows share a single worker job instead of each queueing its
   * own full-tree scan.
   */
  async detectRingCollisionStatus(body: SystemBody, now: number): Promise<RingCollisionStatus> {
    const root = this.systemRoot(body);
    const focusIndex = this.indexInSystem(root, body);
    if (focusIndex < 0) { return this.inline.detectRingCollisionStatus(body, now); }

    const cached = this.ringCollisionStatusCache.get(root);
    let promise = cached && (Date.now() - cached.createdAt) < ANALYSIS_CACHE_WINDOW_MS ? cached.promise : null;
    if (!promise) {
      promise = this.detectRingCollisionStatuses(root, now);
      this.ringCollisionStatusCache.set(root, { createdAt: Date.now(), promise });
    }
    return promise.then(statuses => statuses[focusIndex] ?? this.inline.detectRingCollisionStatus(body, now));
  }

  /** Off-thread {@link OrbitalRelationsCore.ringContactsWithin}. */
  async ringContactsWithin(self: SystemBody, partner: SystemBody, horizonDays: number, now: number): Promise<CollisionWindow[]> {
    const proxy = this.getProxy();
    const workerFailure = this.workerFailure;
    const dto = proxy ? serializeSystemTree(self) : null;
    if (!proxy || this.workerUnavailable || !dto) { return this.inline.ringContactsWithin(self, partner, horizonDays, now); }
    return this.runWithFallback(
      () => proxy.ringContactsWithin(dto, bodyPathFromRoot(partner), horizonDays, now),
      () => this.inline.ringContactsWithin(self, partner, horizonDays, now),
      workerFailure,
    );
  }

  /** Off-thread {@link OrbitalRelationsCore.ringSeparationSeries}. */
  async ringSeparationSeries(self: SystemBody, partner: SystemBody, startMs: number, endMs: number, samples: number): Promise<SeparationSample[]> {
    const proxy = this.getProxy();
    const workerFailure = this.workerFailure;
    const dto = proxy ? serializeSystemTree(self) : null;
    if (!proxy || this.workerUnavailable || !dto) { return this.inline.ringSeparationSeries(self, partner, startMs, endMs, samples); }
    return this.runWithFallback(
      () => proxy.ringSeparationSeries(dto, bodyPathFromRoot(partner), startMs, endMs, samples),
      () => this.inline.ringSeparationSeries(self, partner, startMs, endMs, samples),
      workerFailure,
    );
  }

  /**
   * Off-thread {@link OrbitalRelationsCore.ringCollisionDiagram}. Combines what used to be a
   * `Promise.all` of {@link ringSeparationSeries} and {@link ringContactsWithin} into a single
   * worker call sharing one serialized/rehydrated copy of the system tree, instead of each of the
   * two independently paying the full tree serialize + structured-clone + rehydrate cost for the
   * same dialog-open request.
   */
  async ringCollisionDiagram(
    self: SystemBody,
    partner: SystemBody,
    startMs: number,
    endMs: number,
    samples: number,
    horizonDays: number,
    now: number,
  ): Promise<{ series: SeparationSample[]; contacts: CollisionWindow[] }> {
    const proxy = this.getProxy();
    const workerFailure = this.workerFailure;
    const dto = proxy ? serializeSystemTree(self) : null;
    const inlineCall = (): { series: SeparationSample[]; contacts: CollisionWindow[] } =>
      this.inline.ringCollisionDiagram(self, partner, startMs, endMs, samples, horizonDays, now);
    if (!proxy || this.workerUnavailable || !dto) { return inlineCall(); }
    return this.runWithFallback(
      () => proxy.ringCollisionDiagram(dto, bodyPathFromRoot(partner), startMs, endMs, samples, horizonDays, now),
      inlineCall,
      workerFailure,
    );
  }

  private async detectRingCollisionStatuses(body: SystemBody, now: number): Promise<RingCollisionStatus[]> {
    const proxy = this.getProxy();
    const workerFailure = this.workerFailure;
    const dto = proxy ? serializeSystemTree(body) : null;
    if (!proxy || this.workerUnavailable || !dto) { return this.inline.detectRingCollisionStatuses(body, now); }
    return this.runWithFallback(
      () => proxy.detectRingCollisionStatuses(dto, now),
      () => this.inline.detectRingCollisionStatuses(body, now),
      workerFailure,
    );
  }

  private systemRoot(body: SystemBody): SystemBody {
    let root = body;
    while (root.parent) { root = root.parent; }
    return root;
  }

  private flattenSystem(root: SystemBody): SystemBody[] {
    const out: SystemBody[] = [root];
    for (const child of root.subBodies) { out.push(...this.flattenSystem(child)); }
    return out;
  }

  /** `body`'s index in `root`'s flattened system order, computed once per root and reused. */
  private indexInSystem(root: SystemBody, body: SystemBody): number {
    let index = this.systemIndexCache.get(root);
    if (!index) {
      index = new Map(this.flattenSystem(root).map((node, i) => [node, i]));
      this.systemIndexCache.set(root, index);
    }
    return index.get(body) ?? -1;
  }
}
