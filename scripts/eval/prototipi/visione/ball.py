import json, gzip, numpy as np, math
for m in (1, 2):
    e = json.load(open(f"/tmp/claude-0/vis/metrica/metrica{m}/events.json"))["events"]
    doc = json.load(gzip.open(f"/tmp/claude-0/vis/metrica/metrica{m}/analysis.json.gz"))
    T = np.array([s["t"] for s in doc["samples"]]); B = [s["ball"][3] if s["ball"] else None for s in doc["samples"]]
    for name, sel in (("tiri", lambda x: x["type"] == "SHOT"), ("cross", lambda x: "CROSS" in (x["sub"] or "")),
                      ("passaggi", lambda x: x["type"] == "PASS" and "CROSS" not in (x["sub"] or ""))):
        d = np.array([x["end"] - x["t"] for x in e if sel(x) and x["end"] is not None and x["end"] > x["t"]])
        if not len(d): continue
        row = [f"partita {m} {name}: n {len(d)}, volo mediano {np.median(d):.2f} s (p25 {np.quantile(d,.25):.2f})"]
        for hz in (5, 10, 25):
            n = np.floor(d * hz)          # sampling instants strictly inside the flight (worst phase)
            for p in (0.3, 0.5):
                # chance that at least 2 samples inside the flight are detected, each seen with probability p
                ok = np.mean([1 - (1 - p) ** k - k * p * (1 - p) ** (k - 1) if k >= 2 else 0 for k in n])
                row.append(f"{hz} Hz p={p}: {ok:.0%}")
        print(" | ".join(row))
    # peak ball speed seen at 5 Hz over each shot
    for x in e:
        pass
