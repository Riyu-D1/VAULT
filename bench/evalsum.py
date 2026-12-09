#!/usr/bin/env python3
"""Compact benchmark-row summary for the iterative DEV loop."""
import json, sys
from collections import defaultdict
from pathlib import Path

def rows(path):
    out=[]
    for line in Path(path).read_text().splitlines():
        if not line.strip(): continue
        try: r=json.loads(line)
        except json.JSONDecodeError: continue
        if not r.get('error'): out.append(r)
    return out

def summarize(path):
    rs=rows(path)
    if not rs: return {'file':path,'n':0}
    by=defaultdict(lambda:[0,0])
    for r in rs:
        t=r.get('type','?').replace('/abs','')
        by[t][0]+=bool(r.get('correct')); by[t][1]+=1
    return {
        'file':path,'n':len(rs),'correct':sum(bool(r.get('correct')) for r in rs),
        'acc':sum(bool(r.get('correct')) for r in rs)/len(rs),
        'ctx':sum(r.get('ctxTokens',0) for r in rs)/len(rs),
        'prompt':sum(r.get('promptTokens',0) for r in rs)/len(rs),
        'ret_ms':sum(r.get('retrievalMs',0) for r in rs)/len(rs),
        'ans_ms':sum(r.get('answerMs',0) for r in rs)/len(rs),
        'by_type':{k:{'correct':v[0],'n':v[1],'acc':v[0]/v[1]} for k,v in sorted(by.items())},
        'errors':sum('ERROR:' in str(r.get('hypothesis','')) for r in rs),
    }

if __name__=='__main__':
    for p in sys.argv[1:]:
        s=summarize(p)
        print(json.dumps(s,indent=2))
