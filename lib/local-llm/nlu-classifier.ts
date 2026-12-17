/**
 * مصنّف النوايا المحلي المُدرَّب (Trained Local Arabic/Yemeni Softmax NLU Classifier)
 *
 * يُدرَّب فعليًا عبر `ml/local-llm/train_local_nlu.py` على مجموعة البيانات الاصطناعية
 * (12,000+ مثالاً بالعربية الفصحى واليمنية والتعزية والأخطاء الإملائية والمصطلحات الطبية)،
 * ويحمّل أوزانه المضغوطة محليًا (زمن استدلال < 3 مللي ثانية، ذاكرة < 8 MB، بدون GPU).
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalizeYemeniDialect } from "../agent/arabic-normalizer";

export interface TrainedNluWeights {
  version: string;
  trainedAt: string;
  modelName: string;
  trainSamples: number;
  valAccuracy: number;
  testAccuracy: number;
  labels: string[];
  vocab: Record<string, number>;
  idf: number[];
  /** صفوف الأوزان [numLabels][vocabSize] مضغوطة بدقة 4 أرقام عشرية أو int16 */
  scale: number;
  weightsQ: number[][];
  bias: number[];
}

export interface NluPrediction {
  intent: string;
  confidence: number;
  topK: Array<{ intent: string; confidence: number }>;
  modelName: string;
  latencyMs: number;
}

let cachedWeights: TrainedNluWeights | null | undefined;

export function resetLocalNluCacheForTesting(): void {
  cachedWeights = undefined;
}

export function loadLocalNluWeights(): TrainedNluWeights | null {
  if (cachedWeights !== undefined) return cachedWeights;
  try {
    const filePath = join(process.cwd(), "lib", "local-llm", "trained-nlu-weights.json");
    if (!existsSync(filePath)) {
      cachedWeights = null;
      return null;
    }
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as TrainedNluWeights;
    if (!Array.isArray(parsed.labels) || !parsed.vocab || !Array.isArray(parsed.weightsQ)) {
      cachedWeights = null;
      return null;
    }
    cachedWeights = parsed;
    return parsed;
  } catch {
    cachedWeights = null;
    return null;
  }
}

/** استخراج ميزات الكلمات + ثنائيات الكلمات + ثلاثيات الأحرف (مطابق حرفيًا للسكربت التدريبي). */
export function extractNluFeatures(
  text: string,
  userAliases?: ReadonlyArray<{ phrase: string; meaning: string }>,
): Map<string, number> {
  const norm = canonicalizeYemeniDialect(text, userAliases);
  const counts = new Map<string, number>();
  const words = norm.split(/[^a-z0-9\u0621-\u064a]+/).filter((w) => w.length >= 2);

  for (const w of words) {
    const k = `w:${w}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  for (let i = 0; i < words.length - 1; i++) {
    const k = `b:${words[i]}_${words[i + 1]}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const padded = ` ${norm} `;
  for (let i = 0; i <= padded.length - 3; i++) {
    const tri = padded.slice(i, i + 3);
    if (tri.trim().length >= 2) {
      const k = `c:${tri}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  if (/(?<![a-z0-9_])(?:[pa]-\d{3,7}|\d{4})(?![a-z0-9_])/.test(norm)) counts.set("s:HAS_PAT_NUM", (counts.get("s:HAS_PAT_NUM") ?? 0) + 2);
  if (/(?<![a-z0-9_])7\d{8}(?![a-z0-9_])/.test(norm)) counts.set("s:HAS_PHONE", (counts.get("s:HAS_PHONE") ?? 0) + 2);
  if (/(?:الساعه|\d{1,2}:\d{2}|عصرا|مساء|صباحا)/.test(norm)) counts.set("s:HAS_TIME", (counts.get("s:HAS_TIME") ?? 0) + 2);
  if (/(?:السبت|الاحد|الاثنين|الثلاثاء|الاربعاء|الخميس|الجمعه|غدا|الاسبوع القادم)/.test(norm)) counts.set("s:HAS_DATE", (counts.get("s:HAS_DATE") ?? 0) + 2);
  if (/(?:steiner|tweed|bolton|ashley|howe|pont|nance|شتاينر|تويد|بولتون|سيفالو)/.test(norm)) counts.set("s:HAS_ORTHO_ANALYSIS", (counts.get("s:HAS_ORTHO_ANALYSIS") ?? 0) + 3);
  if (words.length <= 3) counts.set("s:VERY_SHORT", (counts.get("s:VERY_SHORT") ?? 0) + 2);
  if ((norm.match(/ و/g) || []).length >= 2) counts.set("s:MULTI_CONJ", (counts.get("s:MULTI_CONJ") ?? 0) + 2);
  return counts;
}

/**
 * التنبؤ بالنية والأداة المناسبة محليًا باستخدام النموذج المُدرَّب.
 */
export function predictLocalIntent(
  text: string,
  userAliases?: ReadonlyArray<{ phrase: string; meaning: string }>,
  topK = 3,
): NluPrediction | null {
  const started = Date.now();
  const model = loadLocalNluWeights();
  if (!model) return null;

  const feats = extractNluFeatures(text, userAliases);
  const indices: number[] = [];
  const values: number[] = [];
  let normSq = 0;

  for (const [token, count] of feats) {
    const idx = model.vocab[token];
    if (idx === undefined) continue;
    const tfidf = (1 + Math.log(count)) * (model.idf[idx] ?? 1);
    indices.push(idx);
    values.push(tfidf);
    normSq += tfidf * tfidf;
  }

  const l2 = Math.sqrt(normSq) || 1;
  const numLabels = model.labels.length;
  const logits = new Float64Array(numLabels);
  const invScale = 1 / (model.scale || 1000);

  let maxLogit = -Infinity;
  for (let c = 0; c < numLabels; c++) {
    let sum = model.bias[c] ?? 0;
    const row = model.weightsQ[c];
    for (let i = 0; i < indices.length; i++) {
      const q = row[indices[i]] ?? 0;
      if (q !== 0) {
        sum += q * invScale * (values[i] / l2);
      }
    }
    logits[c] = sum;
    if (sum > maxLogit) maxLogit = sum;
  }

  let expSum = 0;
  const probs = new Float64Array(numLabels);
  for (let c = 0; c < numLabels; c++) {
    const e = Math.exp(logits[c] - maxLogit);
    probs[c] = e;
    expSum += e;
  }

  const ranked = model.labels
    .map((intent, idx) => ({
      intent,
      rawProb: probs[idx] / (expSum || 1),
    }))
    .sort((a, b) => b.rawProb - a.rawProb)
    .map(({ intent, rawProb }) => ({
      intent,
      confidence: Number(rawProb.toFixed(4)),
    }));

  return {
    intent: ranked[0]?.intent ?? "general_help",
    confidence: ranked[0]?.confidence ?? 0,
    topK: ranked.slice(0, topK),
    modelName: model.modelName,
    latencyMs: Date.now() - started,
  };
}
