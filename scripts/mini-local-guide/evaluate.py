"""Run regression cases without recording questions, model output or identity data."""
import os
import sys
import resource
import time
import statistics
import math
from collections import Counter
if "--challenge" in sys.argv:
    from challenge import CASES
else:
    from cases import CASES
from guide import Guide, Ranker

start = time.perf_counter()
if "--retrieval-only" in sys.argv and "--initial" in sys.argv:
    raise SystemExit("Choose one comparison mode")
model = None if "--retrieval-only" in sys.argv else Ranker(os.environ["MINI_GGUF"])

def count():
    return 0 if model is None else model.calls

guide = Guide(model, enhanced="--initial" not in sys.argv)
print("load_s", round(time.perf_counter()-start, 3))
totals, passed, durations, calls = Counter(), Counter(), [], []
for module, scenario, profile, q, expected, steps in CASES:
    start = time.perf_counter()
    before = count()
    out = guide.ask(q, profile, case_context="synthetic" if scenario == "scope" else None)
    ms = (time.perf_counter()-start)*1000
    durations.append(ms)
    if count() != before:
        calls.append(ms)
    sources = out["sources"]
    actual = "+".join(k for k, _ in sources) or out["status"]
    for key, n in sources:
        doc = guide.docs[key]
        assert doc["steps"][n-1] in out["answer"] and doc["name"] in out["answer"]
    if out["status"] == "clarify":
        assert out["answer"].count("؟") == 1
    if not steps:
        assert not sources and count() == before, (module, scenario)
    ok = actual == expected and steps == [n for _, n in sources]
    for category in [module, "all", "answerable" if steps else expected]:
        totals[category] += 1
        passed[category] += int(ok)
    if steps:
        totals["source"] += 1
        passed["source"] += int(actual == expected)
    if not ok:
        print("MISS", module, scenario, expected, steps, "got", actual, sources)
for key in totals:
    print(key, passed[key], "/", totals[key])
for name, values in [("all", durations), ("inference", calls)]:
    if not values:
        print(name, "no samples")
        continue
    print(name, "p50/p95 ms", round(statistics.median(values), 3),
          round(sorted(values)[math.ceil(.95*len(values))-1], 3))
print("calls", count(), "maxRSS KiB (Linux)", resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
