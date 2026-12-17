"""Offline routing experiment only. No deployment, serialization or record access.
Supply exclusively synthetic scenarios from outside the checkout. No raw text output.
"""
import argparse
import json
import time
import re
import resource
from pathlib import Path
from collections import Counter
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.metrics import accuracy_score

def normalize(text):
    return " ".join(re.sub("[ً-ْـ]", "", text.lower()).translate(
        str.maketrans("أإآىة", "ااايه")).split())

def partitions(rows):
    owners = {}
    normalized = {}
    sets = {"train": [], "dev": [], "test": []}
    for row in rows:
        split, family, label = row["split"], row["family"], row["label"]
        text = normalize(row["text"])
        if not text or not family or not label or split not in sets:
            raise ValueError("invalid scenario")
        if owners.setdefault(family, split) != split or normalized.setdefault(text, split) != split:
            raise ValueError("scenario or text shared by partitions")
        sets[split].append((text, label))
    if not all(sets.values()):
        raise ValueError("missing partition")
    return [tuple(zip(*sets[s])) for s in ("train", "dev", "test")]

def run(rows):
    (x, y), (xd, yd), (xt, yt) = partitions(rows)
    print("samples", len(x), len(xd), len(xt))
    for analyzer, grams in [("word", (1, 1)), ("char_wb", (2, 5))]:
        candidates = []
        for strength in (1, 4, 16):
            model = make_pipeline(TfidfVectorizer(analyzer=analyzer, ngram_range=grams),
                                  LogisticRegression(C=strength, max_iter=500, random_state=7))
            model.fit(x, y)
            candidates.append((model.score(xd, yd), strength, model))
        score, strength, model = max(candidates, key=lambda item: item[0])
        start = time.perf_counter()
        labels = model.predict(xt)
        print(analyzer, "dev", score, "C", strength, "test", accuracy_score(yt, labels),
              "batch_ms", round(1000*(time.perf_counter()-start), 3))
        print("hits", dict(Counter(truth for truth, guess in zip(yt, labels) if truth == guess)))
        print("errors", [(i, a, b) for i, (a, b) in enumerate(zip(yt, labels)) if a != b])
    print("peak KiB on Linux", resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("synthetic", type=Path)
    args = parser.parse_args()
    if args.synthetic.resolve().is_relative_to(Path(__file__).resolve().parents[2]):
        raise ValueError("keep synthetic training data outside the checkout")
    run(json.loads(args.synthetic.read_text(encoding="utf-8")))
