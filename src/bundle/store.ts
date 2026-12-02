import type { EvidenceBundle } from "./canonical.js";

export interface BundleStore {
  get(id: string): Promise<EvidenceBundle | null>;
  put(bundle: EvidenceBundle): Promise<void>;
}

export class MemoryBundleStore implements BundleStore {
  private readonly map = new Map<string, string>();

  async get(id: string): Promise<EvidenceBundle | null> {
    const raw = this.map.get(id);
    return raw ? (JSON.parse(raw) as EvidenceBundle) : null;
  }

  async put(bundle: EvidenceBundle): Promise<void> {
    this.map.set(bundle.id, JSON.stringify(bundle));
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
  }
}
