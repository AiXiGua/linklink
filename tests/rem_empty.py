"""Synthetic loopback smoke test. Run after cargo build. Optional --browser needs Playwright."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import Request, build_opener, ProxyHandler

binary = Path(os.getenv('LINKLINK_BIN','target/debug/linklink')).resolve()
calls = []
class Model(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        messages = data['messages']
        body = json.loads(messages[1]['content'])
        if "归纳同一主题" in messages[0]["content"]:
            calls.append(body)
        payload = {}
        self.send_response(200)
        self.send_header('Content-Type','text/event-stream')
        self.end_headers()
        chunk = {"choices":[{"delta":{"content":json.dumps(payload)}}]}
        self.wfile.write(("data: "+json.dumps(chunk)+"\n\ndata: [DONE]\n\n").encode())

def api(path='dreaming', **args):
    req = Request(base+path, json.dumps(args).encode() if args else None,
                  headers={'Content-Type':'application/json'})
    with build_opener(ProxyHandler({})).open(req,timeout=5) as r:
        return json.load(r)

def until(test):
    for _ in range(250):
        try:
            if test():
                return
        except OSError:
            pass
        time.sleep(.1)
    raise AssertionError("timeout: "+str(api()))

def mcp(tool, args, history=True):
    req = {'method':'tools/call','id':1,'jsonrpc':'2.0','params':{'name':tool,'arguments':args}}
    cmd = [binary,'mcp']+(['--history-only','--project','A'] if history else [])
    out = subprocess.check_output(cmd,input=json.dumps(req)+'\n',env=env,text=True,timeout=10)
    result = json.loads(out)['result']
    assert not result.get('isError'),result
    return result['content'][0]['text']

def ingest(sid,project,question,answer):
    for e in [dict(event='session_start',project=project,title=question),
              dict(event='user_prompt',content=question),dict(event='assistant_text',content=answer)]:
        api("ingest",session_id=sid,**e)

with tempfile.TemporaryDirectory() as tmp:
    model = ThreadingHTTPServer(('127.0.0.1',0),Model)
    threading.Thread(target=model.serve_forever,daemon=True).start()
    import socket
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port = sock.getsockname()[1]
    env = {k:v for k,v in os.environ.items() if not k.startswith("LINKLINK_")}
    env.update(LINKLINK_DATA_DIR=tmp,LINKLINK_PORT=str(port))
    base = f'http://127.0.0.1:{port}/api/'
    Path(tmp,'config.toml').write_text(f'auto_check_updates=false\n[llm]\nbase_url="http://127.0.0.1:{model.server_port}/v1"\nmodel="mock"\napi_key="test"\n')
    def launch():
        daemon = subprocess.Popen([binary,'serve'],env=env,stdout=subprocess.DEVNULL)
        until(lambda: api('health'))
        return daemon
    proc=launch()
    try:
        for i in range(3):
            sid=f"s{i}"
            ingest(sid,'A',f"重连约定 TQ-{i}","确认")
            api("memories",project="A",kind="decision",title="重连快照",tags=["same"],
                content=f"重读权威快照方案 {i}",source_session_id=sid)
        opts=api()['settings']
        opts.update(memories=True,projects=[])
        def batch():
            api(action='run')
            until(lambda:api()['pending']==0)
        api(action='settings',settings=opts)
        batch()
        first=len(calls)
        unique=len(set(json.dumps(x,sort_keys=True) for x in calls))
        assert unique==1
        proc.terminate()
        proc.wait(timeout=10)
        proc=launch()
        api(action='settings',settings=dict(opts,memories=False))
        batch()
        api(action='settings',settings=opts)
        batch()
        print(dict(first=first,unique=unique,after_restart_and_reseed=len(calls),progress=api()['progress']))
        if '--baseline' not in sys.argv:
            assert first==len(calls)==1
    finally:
        proc.terminate()
        proc.wait(timeout=10)
        model.shutdown()
