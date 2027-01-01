"""Measure CLI throughput separately from raw legacy database seeding."""
import tempfile,sys,json,os,subprocess,time
from pathlib import Path
bin=Path(sys.argv[1]).resolve()
for n,kind in [(1000,'json'),(10000,'codex'),(100000,'codex')]:
    with tempfile.TemporaryDirectory() as tmp:
        home=Path(tmp)/'sessions'
        home.mkdir()
        env={k:v for k,v in os.environ.items() if not k.startswith("LINKLINK_")}
        env.update(HOME=tmp,LINKLINK_DATA_DIR=tmp,CODEX_HOME=tmp)
        cmd=[bin,'import','--source',kind]
        if kind=='codex':
            with (home/'rollout-bench.jsonl').open('w') as f:
                print(json.dumps(dict(id='bench',timestamp='2026-01-01T00:00:00Z')),file=f)
                for i in range(n):
                    print(json.dumps(dict(type='message',role='user',content=[dict(type='input_text',text=f'TQ-{i} 进度')]),ensure_ascii=False),file=f)
        else:
            f=Path(tmp)/'bench.json'
            f.write_text(json.dumps([dict(id='bench',messages=[dict(id=str(i),role='user',content=f'TQ-{i}') for i in range(n)])]))
            cmd+=['--file',f]
        timings=[]
        for iteration in range(2):
            t=time.perf_counter()
            out=subprocess.check_output(cmd,text=True,env=env)
            timings.append(round(time.perf_counter()-t,4))
            assert f'新导入 {1-iteration} 条' in out,out
        print(json.dumps(dict(n=n,kind=kind,initial_s=timings[0],replay_s=timings[1],rows_s=round(n/timings[0]),db_bytes=(Path(tmp)/'data.redb').stat().st_size)),flush=True)
