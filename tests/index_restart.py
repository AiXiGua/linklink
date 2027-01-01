"""Crash during the first build. Compare the recovered HTTP path to scan-only."""
import json, os, socket, sqlite3, subprocess, sys, tempfile, time
from pathlib import Path
from urllib.request import build_opener, ProxyHandler, Request
binary=Path(sys.argv[1]).resolve()
client=build_opener(ProxyHandler({}))
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    env={k:v for k,v in os.environ.items() if not k.startswith('LINKLINK_')}
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port=sock.getsockname()[1]
    env.update(HOME=tmp,CODEX_HOME=tmp,LINKLINK_DATA_DIR=tmp,LINKLINK_PORT=str(port))
    (root/'config.toml').write_text('auto_check_updates=false\n[llm]\nbase_url="http://127.0.0.1:1/v1"\napi_key=""\n')
    subprocess.run(['target/release/examples/seed',root/'data.redb','10000','100000'],check=True)
    file=root/'data.redb.search-v1.sqlite'
    def api(path,data=None):
        req=Request(f'http://127.0.0.1:{port}/api/'+path,None if data is None else json.dumps(data).encode(),{'Content-Type':'application/json'})
        with client.open(req,timeout=60) as response:return json.load(response)
    def find(q,**extra):
        return api('history/query',dict(tool='session_search',arguments=dict(project='A',query=q,**extra)))
    def committed():
        try:
            with sqlite3.connect(file.as_uri()+'?mode=ro',uri=True,timeout=.1) as db:
                return db.execute('SELECT seq FROM mark').fetchone()
        except sqlite3.Error:return None
    def results():
        return [find(q,**opts) for q,opts in [
            ('TQ-4317',{}),('TQ-4317',{'since_ms':1700000000001}),('TQ-4317',{'before_ms':1700000000001}),
            ('端口被占用',{}),('address already in use',{}),('不能回滚',{}),('VX-42',{'kind':'decision'}),
            ('forbiddenmarker',{}),('notfound-543',{}),('TQ-4317',{'tag':'g0','source':'codex'}),
            ('普通',{'offset':5,'limit':3}),('件',{'limit':1}),('TQ-43',{'mode':'literal','limit':2})]]
    for mode in ['crash','rebuild','reuse','scan']:
        proc=subprocess.Popen([binary,'serve'],env=env if mode!='scan' else dict(env,LINKLINK_DISABLE_FTS='1'),stdout=subprocess.DEVNULL)
        try:
            for _ in range(1000):
                assert proc.poll() is None
                try:
                    if api('health'):break
                except OSError:time.sleep(.02)
            api('dreaming',dict(action='pause'))
            assert find('TQ-4317')['total_hits']==1
            if mode=='crash':
                assert file.exists() and not committed()
                proc.kill()
            else:
                if mode!='scan':
                    for _ in range(3000):
                        if committed():break
                        time.sleep(.02)
                    assert committed()
                actual=results()
                if mode=='rebuild':
                    expected=actual
                    assert [a['total_hits'] for a in expected[:10]]==[1,0,1,1,1,1,1,0,0,1]
                else:
                    assert actual==expected,[(i,x['total_hits'],y['total_hits']) for i,(x,y) in enumerate(zip(actual,expected)) if x!=y]
            print(mode,'OK',flush=True)
        finally:
            if proc.poll() is None:proc.terminate()
            proc.wait(timeout=20)
