#!/usr/bin/env python3
"""
مدرّب النموذج اللغوي المحلي الخفيف للنوايا والأدوات (Real Local Arabic/Yemeni Softmax NLU Trainer)
يعمل محليًا على المعالج (CPU فقط، Python 3 + NumPy، بدون GPU أو API خارجي).

يقرأ بيانات التدريب الاصطناعية المعزولة:
  - ml/local-llm/data/train.jsonl
  - ml/local-llm/data/val.jsonl
  - ml/local-llm/data/test_independent.jsonl

ويدرّب مصنّف Multinomial Logistic Regression (Linear Neural Softmax) بـ:
  - ميزات كلمات + ثنائيات كلمات + ثلاثيات أحرف بعد التطبيع الإملائي واليمني/التعزي
  - ترجيح TF-IDF وتطبيع L2
  - تحسين Adam + تنظيم L2 + إيقاف مبكر (Early Stopping) على مجموعة التحقق val.jsonl
  - تكميم الأوزان (Quantization) وتصديرها إلى lib/local-llm/trained-nlu-weights.json
"""

from __future__ import annotations

import json
import math
import os
import re
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "ml" / "local-llm" / "data"
OUT_WEIGHTS = ROOT / "lib" / "local-llm" / "trained-nlu-weights.json"
OUT_REPORT = ROOT / "ml" / "local-llm" / "local_nlu_training_report.json"

ARABIC_INDIC = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
DIACRITICS_RE = re.compile(r"[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED\u0640]")
TOKEN_SPLIT_RE = re.compile(r"[^a-z0-9\u0621-\u064a]+")

AR_PRE = r"(?<![\u0621-\u064a])"
AR_POST = r"(?![\u0621-\u064a])"


def ar_word(pattern: str) -> re.Pattern[str]:
    return re.compile(f"{AR_PRE}(?:{pattern}){AR_POST}")


YEMENI_PATTERNS = [
    (ar_word(r"اشتي|شتي|نشتي|ابغي|ابي|ودي"), "اريد"),
    (ar_word(r"ايش|وش|اش|شوه"), "ما"),
    (ar_word(r"معنا|معانا|عندنا"), "لدينا"),
    (ar_word(r"شوف لي|شوفلي|وريني|طلع لي|طلعلي|هات لي|هاتلي"), "اعرض"),
    (ar_word(r"دور لي|دورلي|تدور لي|تدورلي|فتش لي|ابحث لي|جد لي"), "ابحث عن"),
    (ar_word(r"بعد بكره"), "بعد غد"),
    (ar_word(r"بكره"), "غدا"),
    (ar_word(r"الشدات|شده تقويم|شده التقويم"), "جلسات متابعه التقويم"),
    (ar_word(r"خليه|خليها|اجله|اجلها|حوله|حولها"), "غيره الي"),
    (ar_word(r"كم عليه|كم باقي عليه|كم متبقي عليه|كم له|كم عليها|كم باقي عليها"), "رصيد المريض المتبقي"),
    (ar_word(r"بيزه|فلوس|قروش|زلط"), "مبلغ"),
    (ar_word(r"فاضي|فاضيه|شاغر|شاغره"), "متاح"),
    (ar_word(r"اشغال|شغل|اعمال"), "حالات"),
    (ar_word(r"الاسبوع الجاي|الاسبوع القادم|اسبوع جاي"), "الاسبوع القادم"),
    (ar_word(r"الشهر الجاي|الشهر القادم"), "الشهر القادم"),
    (ar_word(r"الشهر اللي فات|الشهر الي فات|الشهر الفائت"), "الشهر الماضي"),
    (ar_word(r"حق التقويم|حقه التقويم"), "التقويم"),
    (ar_word(r"عبي"), "تعبئه"),
    (ar_word(r"ادخل المريض|دخل المريض"), "استدعاء المريض"),
    (ar_word(r"ناد|نادي"), "استدعاء"),
    (ar_word(r"رجعني|ارجع"), "العوده الي الشاشه السابقه"),
    (re.compile(f"{AR_PRE}(?:براكت|براكيت|حاصرات){AR_POST}(?!\\s+تقويم)"), "براكت تقويم"),
    (ar_word(r"سيفالوا|سيفالو|سيفالومتري|سيفالوميتري"), "سيفالو"),
]


def normalize_arabic(text: str) -> str:
    s = text.translate(ARABIC_INDIC)
    s = DIACRITICS_RE.sub("", s)
    s = re.sub(r"[أإآٱ]", "ا", s)
    s = s.replace("ة", "ه").replace("ى", "ي").replace("ؤ", "و").replace("ئ", "ي")
    s = re.sub(r"[؟،؛]", " ", s)
    s = re.sub(r"\s+", " ", s.lower()).strip()
    for pat, rep in YEMENI_PATTERNS:
        s = pat.sub(rep, s)
    return re.sub(r"\s+", " ", s).strip()


def extract_features(text: str) -> Counter[str]:
    norm = normalize_arabic(text)
    counts: Counter[str] = Counter()
    words = [w for w in TOKEN_SPLIT_RE.split(norm) if len(w) >= 2]
    for w in words:
        counts[f"w:{w}"] += 1
    for i in range(len(words) - 1):
        counts[f"b:{words[i]}_{words[i + 1]}"] += 1
    padded = f" {norm} "
    for i in range(len(padded) - 2):
        tri = padded[i : i + 3]
        if len(tri.strip()) >= 2:
            counts[f"c:{tri}"] += 1
    # ميزات بنيوية للكيانات تساعد التعميم على الصياغات غير المرئية (متطابقة 100% مع TypeScript)
    if re.search(r"(?<![a-z0-9_])(?:[pa]-\d{3,7}|\d{4})(?![a-z0-9_])", norm):
        counts["s:HAS_PAT_NUM"] += 2
    if re.search(r"(?<![a-z0-9_])7\d{8}(?![a-z0-9_])", norm):
        counts["s:HAS_PHONE"] += 2
    if re.search(r"(?:الساعه|\d{1,2}:\d{2}|عصرا|مساء|صباحا)", norm):
        counts["s:HAS_TIME"] += 2
    if re.search(r"(?:السبت|الاحد|الاثنين|الثلاثاء|الاربعاء|الخميس|الجمعه|غدا|الاسبوع القادم)", norm):
        counts["s:HAS_DATE"] += 2
    if re.search(r"(?:steiner|tweed|bolton|ashley|howe|pont|nance|شتاينر|تويد|بولتون|سيفالو)", norm):
        counts["s:HAS_ORTHO_ANALYSIS"] += 3
    if len(words) <= 3:
        counts["s:VERY_SHORT"] += 2
    if norm.count(" و") >= 2:
        counts["s:MULTI_CONJ"] += 2
    return counts


def load_jsonl(path: Path) -> list[dict]:
    with path.open("r", encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def vectorize(rows: list[dict], vocab: dict[str, int], idf: np.ndarray) -> np.ndarray:
    X = np.zeros((len(rows), len(vocab)), dtype=np.float32)
    for row_idx, r in enumerate(rows):
        feats = extract_features(r["utterance"])
        for tok, cnt in feats.items():
            col = vocab.get(tok)
            if col is not None:
                X[row_idx, col] = (1.0 + math.log(cnt)) * idf[col]
        norm = float(np.linalg.norm(X[row_idx]))
        if norm > 0:
            X[row_idx] /= norm
    return X


def softmax(logits: np.ndarray) -> np.ndarray:
    shifted = logits - np.max(logits, axis=1, keepdims=True)
    exps = np.exp(shifted)
    return exps / np.sum(exps, axis=1, keepdims=True)


def evaluate(W: np.ndarray, b: np.ndarray, X: np.ndarray, y: np.ndarray) -> tuple[float, float]:
    logits = X @ W.T + b
    probs = softmax(logits)
    preds = np.argmax(probs, axis=1)
    acc = float(np.mean(preds == y))
    loss = float(-np.mean(np.log(np.clip(probs[np.arange(len(y)), y], 1e-9, 1.0))))
    return acc, loss


def main() -> None:
    t0 = time.perf_counter()
    train_rows = load_jsonl(DATA_DIR / "train.jsonl")
    val_rows = load_jsonl(DATA_DIR / "val.jsonl")
    test_rows = load_jsonl(DATA_DIR / "test_independent.jsonl")

    labels = sorted({r["intent"] for r in train_rows})
    label_to_id = {lbl: idx for idx, lbl in enumerate(labels)}

    # بناء المفردات من بيانات التدريب فقط (لمنع أي تسرب إحصائي من val/test)
    df: Counter[str] = Counter()
    for r in train_rows:
        for tok in extract_features(r["utterance"]).keys():
            df[tok] += 1

    max_features = 2800
    kept = [tok for tok, cnt in df.most_common(max_features) if cnt >= 2]
    vocab = {tok: idx for idx, tok in enumerate(kept)}
    n_train = len(train_rows)
    idf = np.array([math.log((1.0 + n_train) / (1.0 + df[tok])) + 1.0 for tok in kept], dtype=np.float32)

    X_train = vectorize(train_rows, vocab, idf)
    y_train = np.array([label_to_id[r["intent"]] for r in train_rows], dtype=np.int64)
    X_val = vectorize(val_rows, vocab, idf)
    y_val = np.array([label_to_id[r["intent"]] for r in val_rows], dtype=np.int64)
    X_test = vectorize(test_rows, vocab, idf)
    y_test = np.array([label_to_id[r["intent"]] for r in test_rows], dtype=np.int64)

    num_classes = len(labels)
    num_feats = len(vocab)
    rng = np.random.default_rng(20261218)

    W = np.zeros((num_classes, num_feats), dtype=np.float32)
    b = np.zeros((num_classes,), dtype=np.float32)

    # محسن Adam مع تنظيم L2 وإيقاف مبكر
    mW = np.zeros_like(W)
    vW = np.zeros_like(W)
    mb = np.zeros_like(b)
    vb = np.zeros_like(b)

    lr = 0.08
    l2 = 1.5e-4
    batch_size = 128
    epochs = 28
    beta1, beta2, eps = 0.9, 0.999, 1e-8
    step = 0

    best_val_acc = -1.0
    best_W = W.copy()
    best_b = b.copy()
    history = []

    for epoch in range(1, epochs + 1):
        perm = rng.permutation(n_train)
        for start in range(0, n_train, batch_size):
            idx = perm[start : start + batch_size]
            xb = X_train[idx]
            yb = y_train[idx]
            bs = len(idx)

            logits = xb @ W.T + b
            probs = softmax(logits)
            probs[np.arange(bs), yb] -= 1.0
            probs /= bs

            gW = probs.T @ xb + l2 * W
            gb = np.sum(probs, axis=0)

            step += 1
            mW = beta1 * mW + (1 - beta1) * gW
            vW = beta2 * vW + (1 - beta2) * (gW * gW)
            mb = beta1 * mb + (1 - beta1) * gb
            vb = beta2 * vb + (1 - beta2) * (gb * gb)

            mW_hat = mW / (1 - beta1**step)
            vW_hat = vW / (1 - beta2**step)
            mb_hat = mb / (1 - beta1**step)
            vb_hat = vb / (1 - beta2**step)

            W -= lr * mW_hat / (np.sqrt(vW_hat) + eps)
            b -= lr * mb_hat / (np.sqrt(vb_hat) + eps)

        train_acc, train_loss = evaluate(W, b, X_train, y_train)
        val_acc, val_loss = evaluate(W, b, X_val, y_val)
        history.append({
            "epoch": epoch,
            "train_acc": round(train_acc, 4),
            "train_loss": round(train_loss, 4),
            "val_acc": round(val_acc, 4),
            "val_loss": round(val_loss, 4),
        })
        if val_acc >= best_val_acc:
            best_val_acc = val_acc
            best_W = W.copy()
            best_b = b.copy()

    test_acc, test_loss = evaluate(best_W, best_b, X_test, y_test)

    # تكميم الأوزان بـ scale=1000 لحجم مضغوط وسرعة تحميل فورية
    scale = 1000
    weights_q = np.rint(best_W * scale).astype(int).tolist()
    payload = {
        "version": "1.0.0",
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "modelName": "aqlan-local-nlu-softmax-v1",
        "trainSamples": n_train,
        "valAccuracy": round(best_val_acc, 4),
        "testAccuracy": round(test_acc, 4),
        "labels": labels,
        "vocab": vocab,
        "idf": [round(float(x), 4) for x in idf],
        "scale": scale,
        "weightsQ": weights_q,
        "bias": [round(float(x), 5) for x in best_b],
    }

    OUT_WEIGHTS.parent.mkdir(parents=True, exist_ok=True)
    OUT_WEIGHTS.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    elapsed = round(time.perf_counter() - t0, 2)
    size_kb = round(os.path.getsize(OUT_WEIGHTS) / 1024.0, 1)

    report = {
        "modelName": payload["modelName"],
        "trainedAt": payload["trainedAt"],
        "hardware": "CPU-only NumPy (real local execution)",
        "elapsedSeconds": elapsed,
        "weightsFileSizeKB": size_kb,
        "numClasses": num_classes,
        "vocabSize": num_feats,
        "splits": {
            "train": len(train_rows),
            "val": len(val_rows),
            "test_independent": len(test_rows),
        },
        "metrics": {
            "finalTrainAcc": history[-1]["train_acc"],
            "bestValAcc": round(best_val_acc, 4),
            "independentTestAcc": round(test_acc, 4),
            "independentTestLoss": round(test_loss, 4),
        },
        "epochHistory": history[-5:],
    }
    OUT_REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("LOCAL_NLU_TRAINED_OK:", json.dumps(report["metrics"]), f"elapsed={elapsed}s size={size_kb}KB")


if __name__ == "__main__":
    main()
