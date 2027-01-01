import fixture from "./fixture.json";
import { historical } from "./product";
import { run } from "./rpc";
import type { Hit } from "./reconcile";

// 本番の接続先で公開見本だけを再照合する。利用者の入力・署名を受け取らず、取引明細も返さない。
export async function verifyReference() {
  const checkedAt = new Date().toISOString();
  const response = await run(fixture.q);
  if (response.status !== 200) {
    const { stage, code, reason } = response.body as { stage?: string; code: string; reason?: string };
    return { ok: false, checkedAt, code: "REFERENCE_UNAVAILABLE", stage: stage ?? code, reason };
  }
  type Candidate = Hit & { time: string; offsetSec: number };
  const { candidates: actual, source } = response.body as { candidates: Candidate[]; source: { method: string } };
  const expected = historical().candidates as Candidate[];
  const ok =
    actual.length === expected.length &&
    actual.every((row, i) => {
      const ref = expected[i];
      return (
        row.txHash === ref.txHash &&
        row.block === ref.block &&
        row.logIndex === ref.logIndex &&
        row.sender === ref.sender &&
        row.time === ref.time &&
        row.offsetSec === ref.offsetSec
      );
    });
  return ok
    ? { ok, checkedAt, matched: actual.length, method: source.method }
    : { ok, checkedAt, code: "REFERENCE_MISMATCH" };
}
