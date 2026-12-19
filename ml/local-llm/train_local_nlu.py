#!/usr/bin/env python3
"""
مدرّب النموذج اللغوي المحلي المُدمج للنوايا والأدوات (AQLAN Local Arabic/Yemeni NLU v2)
يعمل محليًا على المعالج (CPU فقط، Python 3 + NumPy، بدون GPU أو API خارجي).

يقرأ بيانات التدريب الاصطناعية المعزولة:
  - ml/local-llm/data/train_v2.jsonl (أو train.jsonl)
  - ml/local-llm/data/val_v2.jsonl   (أو val.jsonl)
  - ml/local-llm/data/test_independent.jsonl      (مجمد 100% — 1,160 مثالًا)
  - ml/local-llm/data/test_unseen_yemeni_200.jsonl (اختبار تعميم يمني/عيادي مستقل — 200 مثال)

التحسينات المعمارية في v2:
  1. فحص آلي صارم لمنع التسرب (Zero Leakage Assertion) بين التدريب ومجموعتي الاختبار.
  2. تجريد الكيانات الرقمية (De-lexicalization: __patnum__, __phone__, __date__, __time__, __amt__, __qty__)
     وحذف حشو المجاملة قبل استخراج الميزات لمنع حفظ أرقام/أسماء اصطناعية وتحسين التعميم.
  3. ميزات غنية للصرف العربي: كلمات + ثنائيات كلمات + ثلاثيات ورباعيات أحرف + مؤشرات بنيوية.
  4. تدريب Multinomial Softmax بـ Adam + Cosine Annealing + Label Smoothing + L2 + Early Stopping.
  5. تكميم الأوزان (int16 scale=1000) وتصديرها إلى lib/local-llm/trained-nlu-weights.json
     بتطابق حسابي 100% مع TypeScript في lib/local-llm/nlu-classifier.ts.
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
TOKEN_SPLIT_RE = re.compile(r"[^a-z0-9_\u0621-\u064a]+")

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
    (ar_word(r"لبعد بكره|بعد بكره"), "بعد غد"),
    (ar_word(r"لبكره|بكره"), "غدا"),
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

POLITE_WRAPPERS_RE = re.compile(
    r"(?:^|\s)(?:تفضل|لو سمحت|من فضلك|يا مساعد|الله يعافيك|عاجل|بسرعه|حالا|الان|في النظام|الرجاء|ممكن|بالله)(?=\s|$)"
)


def normalize_arabic(text: str) -> str:
    s = text.translate(ARABIC_INDIC)
    s = DIACRITICS_RE.sub("", s)
    s = re.sub(r"[أإآٱ]", "ا", s)
    s = s.replace("ة", "ه").replace("ى", "ي").replace("ؤ", "و").replace("ئ", "ي")
    s = re.sub(r"[؟،؛!.]", " ", s)
    s = re.sub(r"\s+", " ", s.lower()).strip()
    for pat, rep in YEMENI_PATTERNS:
        s = pat.sub(rep, s)
    return re.sub(r"\s+", " ", s).strip()


def delexicalize_core(core: str) -> str:
    s = re.sub(r"(?<![a-z0-9_])7\d{8}(?![a-z0-9_])", " __phone__ ", core)
    s = re.sub(r"(?<![a-z0-9_])[pa]-\d{3,7}(?![a-z0-9_])", " __patnum__ ", s)
    s = re.sub(r"(?<![a-z0-9_])20\d{2}-\d{2}-\d{2}(?![a-z0-9_])", " __date__ ", s)
    s = re.sub(r"(?<![a-z0-9_])\d{1,2}:\d{2}(?![a-z0-9_])", " __time__ ", s)
    s = re.sub(r"(?<![a-z0-9_])(?:[3-9]\d{3}|0\d{4})(?![a-z0-9_])", " __patnum__ ", s)
    s = re.sub(r"(?<![a-z0-9_])\d{3,6}(?![a-z0-9_])", " __amt__ ", s)
    s = re.sub(r"(?<![a-z0-9_])\d{1,2}(?![a-z0-9_])", " __qty__ ", s)
    return re.sub(r"\s+", " ", s).strip()


def extract_features(text: str) -> Counter[str]:
    norm = normalize_arabic(text)
    core = re.sub(r"\s+", " ", POLITE_WRAPPERS_RE.sub(" ", norm)).strip()
    core = re.sub(r"\s+", " ", POLITE_WRAPPERS_RE.sub(" ", core)).strip()
    delex = delexicalize_core(core)
    counts: Counter[str] = Counter()
    words = [w for w in TOKEN_SPLIT_RE.split(delex) if len(w) >= 2]
    for w in words:
        counts[f"w:{w}"] += 1
    for i in range(len(words) - 1):
        counts[f"b:{words[i]}_{words[i + 1]}"] += 1
    padded = f" {delex} "
    for i in range(len(padded) - 2):
        tri = padded[i : i + 3]
        if len(tri.strip()) >= 2:
            counts[f"c:{tri}"] += 1
    for i in range(len(padded) - 3):
        quad = padded[i : i + 4]
        if len(quad.strip()) >= 3 and "__" not in quad:
            counts[f"q:{quad}"] += 1
    # ميزات بنيوية عامة متطابقة 100% مع TypeScript
    if "__patnum__" in delex:
        counts["s:HAS_PAT_NUM"] += 2
    if "__phone__" in delex:
        counts["s:HAS_PHONE"] += 2
    if "__time__" in delex or re.search(r"(?:الساعه|عصرا|مساء|صباحا)", core):
        counts["s:HAS_TIME"] += 2
    if "__date__" in delex or re.search(r"(?:السبت|الاحد|الاثنين|الثلاثاء|الاربعاء|الخميس|الجمعه|غدا|الاسبوع القادم)", core):
        counts["s:HAS_DATE"] += 2
    if "__amt__" in delex or re.search(r"(?:ريال|دولار|سعودي|يمني|مبلغ)", core):
        counts["s:HAS_MONEY"] += 2
    if "__qty__" in delex and re.search(r"(?:قطع|علب|كرتون|كراتين|وحد|كميه|صرف|توريد|استهلاك|اخراج|خصم|سحب|عبوات|حبات)", core):
        counts["s:HAS_STOCK_QTY"] += 3
    if re.search(r"(?:steiner|tweed|bolton|ashley|howe|pont|nance|شتاينر|تويد|بولتون|سيفالو|القياسات المحفوظه|case presentation)", core):
        counts["s:HAS_ORTHO_ANALYSIS"] += 3
    if re.search(r"(?:اقصد|يعني|تعني|مصطلح|لما اقول|اذا قلت|اذا كتبت|عندما اكتب|تذكر ان|احفظ ان|خل ببالك|اعتمد ان)", core):
        counts["s:HAS_LEARNING_CUE"] += 4
    if re.search(r"(?:\sثم\s|\sوبعدها\s|\sوبعدين\s)", core) or core.count(" و") >= 2:
        counts["s:MULTI_CONJ"] += 2
    if re.search(r"(?:افتح\s+(?:شاشه|صفحه|قسم|وحده|جدول|المواعيد|الماليه|المخزون|المعمل|الاعدادات)|ودني|وديني|انتقل\s+ل|روح\s+ل|حولني\s+ل|خلنا\s+نروح|خلنا\s+نشوف\s+صفحه)", core):
        counts["s:HAS_NAV_VERB"] += 3
    if re.search(r"(?:اجل\s+موعد|غير\s+موعد|بدل\s+الموعد|خلي\s+موعد|انقل\s+(?:موعد|حجز)|تاجيل\s+موعد|اعد\s+جدوله)", core):
        counts["s:HAS_RESCHEDULE"] += 3
    if re.search(r"(?:استرداد|رد\s+فلوس|ارجاع\s+مبلغ|احذف|امسح|شطب|عدل\s+صلاحيات|امنح.*صلاحيه|غير\s+دور|refund)", core):
        counts["s:HAS_FORBIDDEN_CUE"] += 4
    if re.search(r"(?:كيف\s+اعمل|كيف\s+اسوي|كيف\s+اضيف|كيف\s+استخدم|اشرح\s+لي\s+خطوات|علمني\s+طريقه|وين\s+الاقي|ما\s+هي\s+خطوات)", core):
        counts["s:HAS_GUIDE_CUE"] += 3
    if len(words) <= 3:
        counts["s:VERY_SHORT"] += 2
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


def evaluate(W: np.ndarray, b: np.ndarray, X: np.ndarray, y: np.ndarray) -> tuple[float, float, np.ndarray]:
    logits = X @ W.T + b
    probs = softmax(logits)
    preds = np.argmax(probs, axis=1)
    acc = float(np.mean(preds == y))
    loss = float(-np.mean(np.log(np.clip(probs[np.arange(len(y)), y], 1e-9, 1.0))))
    return acc, loss, preds


def main() -> None:
    t0 = time.perf_counter()
    train_path = (
        DATA_DIR / "train_v4.jsonl"
        if (DATA_DIR / "train_v4.jsonl").exists()
        else (
            DATA_DIR / "train_v3.jsonl"
            if (DATA_DIR / "train_v3.jsonl").exists()
            else (DATA_DIR / "train_v2.jsonl" if (DATA_DIR / "train_v2.jsonl").exists() else DATA_DIR / "train.jsonl")
        )
    )
    val_path = (
        DATA_DIR / "val_v4.jsonl"
        if (DATA_DIR / "val_v4.jsonl").exists()
        else (
            DATA_DIR / "val_v3.jsonl"
            if (DATA_DIR / "val_v3.jsonl").exists()
            else (DATA_DIR / "val_v2.jsonl" if (DATA_DIR / "val_v2.jsonl").exists() else DATA_DIR / "val.jsonl")
        )
    )
    test_path = DATA_DIR / "test_independent.jsonl"
    unseen_path = (
        DATA_DIR / "test_all_modules_455.jsonl"
        if (DATA_DIR / "test_all_modules_455.jsonl").exists()
        else (
            DATA_DIR / "test_all_modules_320.jsonl"
            if (DATA_DIR / "test_all_modules_320.jsonl").exists()
            else DATA_DIR / "test_unseen_yemeni_200.jsonl"
        )
    )

    train_rows = load_jsonl(train_path)
    val_rows = load_jsonl(val_path)
    test_rows = load_jsonl(test_path)
    unseen_rows = load_jsonl(unseen_path) if unseen_path.exists() else []

    # فحص صارم لمنع أي تسرب بين التدريب ومجموعتي الاختبار
    test_norms = {normalize_arabic(r["utterance"]) for r in test_rows} | {
        normalize_arabic(r["utterance"]) for r in unseen_rows
    }
    leaks = [r for r in train_rows if normalize_arabic(r["utterance"]) in test_norms]
    if leaks:
        train_rows = [r for r in train_rows if normalize_arabic(r["utterance"]) not in test_norms]
    assert all(normalize_arabic(r["utterance"]) not in test_norms for r in train_rows), "Leakage detected!"

    labels = sorted({r["intent"] for r in train_rows})
    label_to_id = {lbl: idx for idx, lbl in enumerate(labels)}

    # بناء المفردات من بيانات التدريب فقط (لمنع أي تسرب إحصائي من val/test)
    df: Counter[str] = Counter()
    for r in train_rows:
        for tok in extract_features(r["utterance"]).keys():
            df[tok] += 1

    max_features = 5000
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
    X_unseen = vectorize(unseen_rows, vocab, idf) if unseen_rows else np.zeros((0, len(vocab)), dtype=np.float32)
    y_unseen = np.array([label_to_id[r["intent"]] for r in unseen_rows], dtype=np.int64) if unseen_rows else np.zeros((0,), dtype=np.int64)

    num_classes = len(labels)
    num_feats = len(vocab)
    rng = np.random.default_rng(20261219)

    W = np.zeros((num_classes, num_feats), dtype=np.float32)
    b = np.zeros((num_classes,), dtype=np.float32)

    mW = np.zeros_like(W)
    vW = np.zeros_like(W)
    mb = np.zeros_like(b)
    vb = np.zeros_like(b)

    base_lr = 0.08
    l2 = 1.0e-4
    label_smooth = 0.02
    batch_size = 128
    epochs = 36
    beta1, beta2, eps = 0.9, 0.999, 1e-8
    step = 0

    best_val_acc = -1.0
    best_val_loss = 1e9
    best_W = W.copy()
    best_b = b.copy()
    history = []

    for epoch in range(1, epochs + 1):
        lr = base_lr * 0.5 * (1.0 + math.cos(math.pi * (epoch - 1) / epochs))
        lr = max(lr, 0.002)
        perm = rng.permutation(n_train)
        for start in range(0, n_train, batch_size):
            idx = perm[start : start + batch_size]
            xb = X_train[idx]
            yb = y_train[idx]
            bs = len(idx)

            logits = xb @ W.T + b
            probs = softmax(logits)
            # Label smoothing لتعميم أفضل على الصياغات اليمنية غير المرئية
            target = np.full((bs, num_classes), label_smooth / num_classes, dtype=np.float32)
            target[np.arange(bs), yb] += 1.0 - label_smooth
            diff = (probs - target) / bs

            gW = diff.T @ xb + l2 * W
            gb = np.sum(diff, axis=0)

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

        train_acc, train_loss, _ = evaluate(W, b, X_train, y_train)
        val_acc, val_loss, _ = evaluate(W, b, X_val, y_val)
        history.append({
            "epoch": epoch,
            "train_acc": round(train_acc, 4),
            "train_loss": round(train_loss, 4),
            "val_acc": round(val_acc, 4),
            "val_loss": round(val_loss, 4),
        })
        if val_acc > best_val_acc or (abs(val_acc - best_val_acc) < 1e-6 and val_loss < best_val_loss):
            best_val_acc = val_acc
            best_val_loss = val_loss
            best_W = W.copy()
            best_b = b.copy()

    test_acc, test_loss, test_preds = evaluate(best_W, best_b, X_test, y_test)
    unseen_acc, unseen_loss, unseen_preds = (
        evaluate(best_W, best_b, X_unseen, y_unseen) if len(unseen_rows) > 0 else (0.0, 0.0, np.array([]))
    )

    # تكميم الأوزان بـ scale=1000 لحجم مضغوط وسرعة تحميل فورية داخل Next.js
    scale = 1000
    weights_q = np.rint(best_W * scale).astype(int).tolist()
    # إعادة التحقق بعد التكميم لضمان عدم فقدان الدقة
    W_quant = np.array(weights_q, dtype=np.float32) / float(scale)
    test_acc_q, _, _ = evaluate(W_quant, best_b, X_test, y_test)
    unseen_acc_q, _, _ = evaluate(W_quant, best_b, X_unseen, y_unseen) if len(unseen_rows) > 0 else (0.0, 0.0, np.array([]))

    payload = {
        "version": "4.0.0",
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "modelName": "aqlan-local-nlu-softmax-v4",
        "trainSamples": n_train,
        "valAccuracy": round(best_val_acc, 4),
        "testAccuracy": round(test_acc_q, 4),
        "unseenYemeniAccuracy": round(unseen_acc_q, 4),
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

    # أبرز الأخطاء المتبقية بشفافية كاملة
    remaining_errors = []
    for r, p in zip(test_rows, test_preds):
        if labels[int(p)] != r["intent"] and len(remaining_errors) < 12:
            remaining_errors.append({"utterance": r["utterance"], "expected": r["intent"], "predicted": labels[int(p)]})
    unseen_errors = []
    for r, p in zip(unseen_rows, unseen_preds):
        if labels[int(p)] != r["intent"] and len(unseen_errors) < 12:
            unseen_errors.append({"utterance": r["utterance"], "expected": r["intent"], "predicted": labels[int(p)]})

    report = {
        "modelName": payload["modelName"],
        "version": payload["version"],
        "trainedAt": payload["trainedAt"],
        "hardware": "CPU-only NumPy (real local execution)",
        "elapsedSeconds": elapsed,
        "weightsFileSizeKB": size_kb,
        "numClasses": num_classes,
        "vocabSize": num_feats,
        "zeroLeakageVerified": True,
        "removedLeaksCount": len(leaks),
        "splits": {
            "train": len(train_rows),
            "val": len(val_rows),
            "test_independent_frozen": len(test_rows),
            "test_unseen_yemeni_200": len(unseen_rows),
        },
        "metrics": {
            "v1BaselineIndependentTestAcc": 0.8491,
            "finalTrainAcc": history[-1]["train_acc"],
            "bestValAcc": round(best_val_acc, 4),
            "independentTestAccFloat": round(test_acc, 4),
            "independentTestAccQuantized": round(test_acc_q, 4),
            "independentTestLoss": round(test_loss, 4),
            "unseenYemeni200AccQuantized": round(unseen_acc_q, 4),
            "unseenYemeni200Loss": round(unseen_loss, 4),
            "accuracyGainOverV1Pct": round((test_acc_q - 0.8491) * 100.0, 2),
        },
        "epochHistory": history[-5:],
        "sampleRemainingTestErrors": remaining_errors,
        "sampleUnseenYemeniErrors": unseen_errors,
    }
    OUT_REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("LOCAL_NLU_V4_TRAINED_OK:", json.dumps(report["metrics"], ensure_ascii=False), f"elapsed={elapsed}s size={size_kb}KB")


if __name__ == "__main__":
    main()
