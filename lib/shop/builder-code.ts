/**
 * Base Builder Code（ERC-8021）。base.dev で取得した店のコードを環境変数 BASE_BUILDER_CODE に入れると、
 * 決済のたびにオンチェーンで「この店の売上」として記録される（Base の助成金・ランキングの前提）。
 * 未設定や形式違いのときは何も付けない（店は止めない）。
 */
export function getBuilderCode(env: Record<string, string | undefined> = process.env): string | null {
  const code = env.BASE_BUILDER_CODE?.trim();
  if (!code) return null;
  if (!/^[a-z0-9_]{1,32}$/.test(code)) {
    console.warn("BASE_BUILDER_CODE の形式が不正なので無視します（小文字英数字と_、32文字まで）");
    return null;
  }
  return code;
}
