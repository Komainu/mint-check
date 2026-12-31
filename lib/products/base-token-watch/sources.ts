/** 紹介元は集計用の自己申告。自由記入の文字列は保存しない。 */
export const SOURCES = ["check", "github", "x", "farcaster", "guide", "sample", "bazaar"] as const;
export const isSource = (v: unknown): v is (typeof SOURCES)[number] => SOURCES.some((s) => s === v);
