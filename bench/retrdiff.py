#!/usr/bin/env python3
"""Compare two retrieval summary/jsonl pairs for loop decisions."""
import json,sys
from pathlib import Path

def load(prefix):
    p=Path(prefix)
    if p.suffix=='.jsonl': p=p.with_suffix('').with_suffix('.summary.json')
    if not str(p).endswith('.summary.json'): p=Path(str(p)+'.summary.json')
    return json.loads(p.read_text())

def pct(x): return 100*x
for a,b in zip(sys.argv[1::2],sys.argv[2::2]):
    A,B=load(a),load(b)
    print(f"{a} -> {b}")
    print(f"overall recall_all {pct(A['overall']['recall_all']):.2f} -> {pct(B['overall']['recall_all']):.2f} ({pct(B['overall']['recall_all']-A['overall']['recall_all']):+.2f} pts)")
    print(f"any {pct(A['overall']['recall_any']):.2f}->{pct(B['overall']['recall_any']):.2f}, frac {pct(A['overall']['recall_frac']):.2f}->{pct(B['overall']['recall_frac']):.2f}, ndcg {A['overall']['ndcg']:.3f}->{B['overall']['ndcg']:.3f}, p50 {A['overall']['ms_p50']:.0f}->{B['overall']['ms_p50']:.0f}ms")
    for t in sorted(set(A['by_type'])|set(B['by_type'])):
        x=A['by_type'].get(t,{'recall_all':0,'n':0}); y=B['by_type'].get(t,{'recall_all':0,'n':0})
        print(f"  {t}: {pct(x['recall_all']):.1f}->{pct(y['recall_all']):.1f} ({pct(y['recall_all']-x['recall_all']):+.1f} pts, n={y['n']})")
