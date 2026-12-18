/**
 * 「店に来たが払わなかった」回数の置き場所（Durable Object、SQLite、2026-12-18 追加、CMD-36）。
 * 店に1つだけ（名前 "shop"）。中身は lib/shop/visit-stats.ts の handleStatsRequest。
 * 数だけを持ち、相手のアドレス・IP・User-Agent は受け取らない。
 * wrangler.toml の [[durable_objects.bindings]]（VISIT_STATS）と [[migrations]]（new_sqlite_classes）で作られる。
 */
import { handleStatsRequest, type KeyValueStorage } from "../lib/shop/visit-stats";

export class VisitStatsDO {
  private readonly storage: KeyValueStorage;
  constructor(state: { storage: KeyValueStorage }, _env?: unknown) {
    this.storage = state.storage;
  }
  fetch(request: Request): Promise<Response> {
    return handleStatsRequest(this.storage, request);
  }
}
