import json
import subprocess
from pathlib import Path

def registry(questions=()):
    output = subprocess.run(
        ["node", "--experimental-strip-types", str(Path(__file__).with_name("registry.mjs"))],
        input=json.dumps(questions), text=True, capture_output=True, check=True, timeout=15,
    )
    return json.loads(output.stdout)

if __name__ == "__main__":
    from cases import CASES
    rows = registry([(r[2], r[3]) for r in CASES])["baseline"]
    for row, (found, elapsed) in zip(CASES, rows, strict=True):
        print(row[0], row[1], found, round(elapsed, 4))
    print("Exact ordered source match for answerable questions",
          sum(row[4] == hit[0] for row, hit in zip(CASES, rows) if row[5]),
          "/", sum(bool(row[5]) for row in CASES))
