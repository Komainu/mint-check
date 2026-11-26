/**
 * 客への返事を送ったあとに続ける仕事（売上記録の書き込みなど）。
 * 置き場所ごとにやり方が違うので差し替えられるようにする:
 *   Vercel（Next.js）: next/server の after
 *   Cloudflare Workers: リクエストごとの ctx.waitUntil
 * 何も設定されていなければ、待たずにその場で始める（テストなど）。
 */
type Task = () => Promise<unknown>;
let runner: (task: Task) => void = task => {
  void task().catch(e => console.error("[background]", String(e)));
};

export function setBackgroundRunner(r: (task: Task) => void) {
  runner = r;
}

export function runInBackground(task: Task) {
  runner(task);
}
