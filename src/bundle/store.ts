import type { EvidenceBundle } from "./canonical.js";

export interface BundleStore {
  get(id: string): Promise<EvidenceBundle | null>;
  /** `listed: false` keeps a receipt out of the recent list (the history walk of call audits). */
  put(bundle: EvidenceBundle, opts?: { listed?: boolean }): Promise<void>;
  listRecent(limit?: number): Promise<EvidenceBundle[]>;
  hasSettledPayment?(paymentId: string): Promise<boolean>;
  markSettledPayment?(paymentId: string, ttlSeconds?: number): Promise<void>;
}

const DEFAULT_REPLAY_TTL_SECONDS = 86_400;

export class MemoryBundleStore implements BundleStore {
  private readonly map = new Map<string, string>();
  private readonly order: string[] = [];
  private readonly settledPayments = new Map<string, number>();

  async get(id: string): Promise<EvidenceBundle | null> {
    const raw = this.map.get(id);
    return raw ? (JSON.parse(raw) as EvidenceBundle) : null;
  }

  async put(bundle: EvidenceBundle, opts: { listed?: boolean } = {}): Promise<void> {
    this.map.set(bundle.id, JSON.stringify(bundle));
    if (opts.listed === false) return;
    const idx = this.order.indexOf(bundle.id);
    if (idx >= 0) this.order.splice(idx, 1);
    this.order.unshift(bundle.id);
    if (this.order.length > 100) this.order.length = 100;
  }

  async listRecent(limit = 20): Promise<EvidenceBundle[]> {
    const out: EvidenceBundle[] = [];
    for (const id of this.order.slice(0, limit)) {
      const b = await this.get(id);
      if (b) out.push(b);
    }
    return out;
  }

  async hasSettledPayment(paymentId: string): Promise<boolean> {
    const expiresAt = this.settledPayments.get(paymentId);
    if (expiresAt === undefined) return false;
    if (expiresAt <= Date.now()) {
      this.settledPayments.delete(paymentId);
      return false;
    }
    return true;
  }

  async markSettledPayment(paymentId: string, ttlSeconds = DEFAULT_REPLAY_TTL_SECONDS): Promise<void> {
    this.settledPayments.set(paymentId, Date.now() + ttlSeconds * 1000);
  }
}

export class KvBundleStore implements BundleStore {
  constructor(private readonly kv: KVNamespace) {}

  async get(id: string): Promise<EvidenceBundle | null> {
    const raw = await this.kv.get(`bundle:${id}`);
    return raw ? (JSON.parse(raw) as EvidenceBundle) : null;
  }

  async put(bundle: EvidenceBundle, opts: { listed?: boolean } = {}): Promise<void> {
    await this.kv.put(`bundle:${bundle.id}`, JSON.stringify(bundle));
    if (opts.listed === false) return;
    const rawIdx = await this.kv.get("recent:index");
    const ids: string[] = rawIdx ? (JSON.parse(rawIdx) as string[]) : [];
    const next = [bundle.id, ...ids.filter((x) => x !== bundle.id)].slice(0, 50);
    await this.kv.put("recent:index", JSON.stringify(next));
  }

  async listRecent(limit = 20): Promise<EvidenceBundle[]> {
    const rawIdx = await this.kv.get("recent:index");
    const ids: string[] = rawIdx ? (JSON.parse(rawIdx) as string[]) : [];
    const out: EvidenceBundle[] = [];
    for (const id of ids.slice(0, limit)) {
      const b = await this.get(id);
      if (b) out.push(b);
    }
    return out;
  }

  async hasSettledPayment(paymentId: string): Promise<boolean> {
    const raw = await this.kv.get(`x402-settled:${paymentId}`);
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw) as { expiresAt?: number };
      return typeof parsed.expiresAt === "number" ? parsed.expiresAt > Date.now() : true;
    } catch {
      return true;
    }
  }

  async markSettledPayment(paymentId: string, ttlSeconds = DEFAULT_REPLAY_TTL_SECONDS): Promise<void> {
    const expiresAt = Date.now() + ttlSeconds * 1000;
    await this.kv.put(`x402-settled:${paymentId}`, JSON.stringify({ expiresAt }), {
      expirationTtl: ttlSeconds,
    });
  }
}
