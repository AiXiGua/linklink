"""Synthetic release benchmark. Run from the repository root with binary path and scale."""
import json,math,os,socket,subprocess,sys,tempfile,time,urllib.request
from pathlib import Path
binary=Path(sys.argv[1]).resolve()
sizes=[int(n) for n in sys.argv[2:]] or [100,500,1000,1500,10000,100000]
def tick():
    return time.perf_counter()
def sample(fn,n,wait=False):
    xs=[]
    for _ in range(n+1):
        t=tick()
        value=fn()
        xs.append(round(1000*(tick()-t),3))
        if wait and len(xs)==1 and os.getenv("WAIT_INDEX"):
            import sqlite3
            file=root/'data.redb.search-v1.sqlite'
            while tick()-t<240:
                if file.exists():
                    try:
                        with sqlite3.connect(file.as_uri()+'?mode=ro',uri=True,timeout=.1) as c:
                            if c.execute('SELECT seq FROM mark').fetchone():break
                    except sqlite3.Error:pass
                time.sleep(.02)
            else:raise AssertionError("Index not committed")
            stats['index_ready_ms']=round((tick()-t)*1000,2)
    cold=xs.pop(0)
    xs.sort()
    return dict(first=cold,n=n,p=[xs[math.ceil(n*q)-1] for q in [.5,.95,.99]])
def api(path,body=None):
    req=urllib.request.Request(url+path,None if body is None else json.dumps(body).encode(),headers={'Content-Type':'application/json'})
    with opener.open(req,timeout=180) as response:
        return json.load(response)
def search(q,**args):
    return api('history/query',dict(tool='session_search',arguments=dict(project='A',query=q,**args)))
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
for size in sizes:
    notes=min(size,10000)
    messages=0 if size<10000 else size
    with tempfile.TemporaryDirectory() as tmp:
        root=Path(tmp)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port=sock.getsockname()[1]
        url=f'http://127.0.0.1:{port}/api/'
        env={k:v for k,v in os.environ.items() if not k.startswith('LINKLINK_')}
        env.update(LINKLINK_DATA_DIR=tmp,LINKLINK_PORT=str(port),HOME=tmp,CODEX_HOME=tmp)
        (root/'config.toml').write_text('auto_check_updates=false\n[llm]\nbase_url="http://127.0.0.1:1/v1"\napi_key=""\n')
        subprocess.run(['target/release/examples/seed',root/'data.redb',str(notes),str(messages)],check=True)
        t=tick()
        daemon=subprocess.Popen([binary,'serve'],env=env,stdout=subprocess.DEVNULL)
        try:
            for _ in range(6000):
                assert daemon.poll() is None
                try:
                    if api('health'):break
                except OSError:time.sleep(.02)
            stats=dict(notes=notes,msgs=messages,start_ms=round((tick()-t)*1000,2))
            api('dreaming',{'action':'pause'})
            stats['memory']=sample(lambda:api('memories?q=VX-42&limit=8&project=A'),21)
            stats['status']=sample(lambda:api('dreaming'),11)
            if messages:
                stats['history']=sample(lambda:search('TQ-4317'),11,True)
                stats['quality']={}
                for q,kwargs in [('TQ-4317',{}),('端口被占用',{}),('不能回滚',{}),('forbiddenmarker',{}),('no-such-key-0',{}),('TQ-4317',{'kind':'decision','tag':'g0'})]:
                    v=search(q,**kwargs)
                    stats['quality'][q+str(kwargs)]=[v['total_hits'],next((x.get('message_id') for x in v['items']),None)]
            if size<=1500 or size==10000 and os.getenv('LARGE_GRAPH'):
                stats['graph']=sample(lambda:api('graph/query?focus_id=m0000000&hops=1&project=A'),5 if size<=1500 else 3)
                api('memories',dict(project='A',kind='decision',title='edit',content='工程快照',tags=['g0']))
                t=tick()
                api('graph/query?focus_id=m0000000&hops=1&project=A')
                stats['after_one_insert_ms']=round(1000*(tick()-t),3)
            stats['bytes']={p.name:p.stat().st_size for p in root.iterdir() if p.is_file()}
            stats['rss_kib']=int(Path(f'/proc/{daemon.pid}/status').read_text().split('VmRSS:')[1].split()[0])
            print(json.dumps(stats,ensure_ascii=False),flush=True)
        finally:
            daemon.terminate()
            daemon.wait(timeout=15)
