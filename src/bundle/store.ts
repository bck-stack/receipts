import type { EvidenceBundle } from "./canonical.js";

export interface BundleStore {
  get(id: string): Promise<EvidenceBundle | null>;
  put(bundle: EvidenceBundle): Promise<void>;
  listRecent(limit?: number): Promise<EvidenceBundle[]>;
}

export class MemoryBundleStore implements BundleStore {
  private readonly map = new Map<string, string>();
  private readonly order: string[] = [];

  async get(id: string): Promise<EvidenceBundle | null> {
    const raw = this.map.get(id);
    return raw ? (JSON.parse(raw) as EvidenceBundle) : null;
  }

  async put(bundle: EvidenceBundle): Promise<void> {
    this.map.set(bundle.id, JSON.stringify(bundle));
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
}

export class KvBundleStore implements BundleStore {
  constructor(private readonly kv: KVNamespace) {}

  async get(id: string): Promise<EvidenceBundle | null> {
    const raw = await this.kv.get(`bundle:${id}`);
    return raw ? (JSON.parse(raw) as EvidenceBundle) : null;
  }

  async put(bundle: EvidenceBundle): Promise<void> {
    await this.kv.put(`bundle:${bundle.id}`, JSON.stringify(bundle));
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
}
