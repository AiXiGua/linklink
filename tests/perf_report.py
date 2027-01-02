"""Regenerate RESULTS.md with python3 tests/perf_report.py > RESULTS.md."""
import json,statistics
from pathlib import Path
root=Path("perf-results")
def rows(name):
    return [json.loads(x) for x in (root/(name+".jsonl")).read_text().splitlines()]
old=rows("edits-old")+rows("large-old")+rows("baseline")[-1:]+rows("million-old")
new=rows("new")+rows("million-final")
assert len(old)==len(new)==7
print("""# Linklink 云端 Release 复测

基线 d8131cc，优化版为本提交代码。原始数据见 perf-results，复现与风险见 PERF.md。全部时延为毫秒，斜线分隔预热后的 p50、p95、p99，单独列出首次请求。每组图谱测 5 次，万条图测 3 次，记忆测 21 次，状态和历史各测 11 次。尾数常等于样本最大值。

## 存储与历史

|消息|版本|首查|预热 p50 / p95 / p99|后台就绪|索引 MiB|RSS MiB|启动|
|---:|---|---:|---|---:|---:|---:|---:|""")
def stats(r,key):
    return ' / '.join(map(str,r[key]['p']))
for a,b in zip(old,new):
    assert (a['notes'],a['msgs'],a.get('quality'))==(b['notes'],b['msgs'],b.get('quality'))
    if not a['msgs']:continue
    for version,r in [('旧',a),('新',b)]:
        print(f"|{r['msgs']}|{version}|{r['history']['first']}|{stats(r,'history')}|{r.get('index_ready_ms','—')}|{r['bytes'].get('data.redb.search-v1.sqlite',0)/2**20:.2f}|{r['rss_kib']/1024:.1f}|{r['start_ms']}|")
print("""
## 图谱、记忆与整理状态

|记忆|版本|首图|预热图|插入一条后首图|记忆搜索|整理状态|RSS MiB|
|---:|---|---:|---|---:|---|---|---:|""")
for a,b in zip(old,new):
    if 'graph' not in a:continue
    for version,r in [('旧',a),('新',b)]:
        print(f"|{r['notes']}|{version}|{r['graph']['first']}|{stats(r,'graph')}|{r['after_one_insert_ms']}|{stats(r,'memory')}|{stats(r,'status')}|{r['rss_kib']/1024:.1f}|")
print("""
## CLI 导入

三轮交替执行，分别取中位数。首导与重放的单位为秒。导入不包含首次历史查询时才建立的 FTS 索引。

|来源|行数|版本|首导|重放|首导行每秒|
|---|---:|---|---:|---:|---:|""")
for n in (1000,10000,100000):
    for version,name in [('旧','cli-old'),('新','cli-final')]:
        data=[x for x in rows(name) if x['n']==n]
        assert len(data)==3
        metrics=[statistics.median(x[k] for x in data) for k in ['initial_s','replay_s','rows_s']]
        print('',data[0]['kind'],n,version,*metrics,'',sep='|')
print("""
## 模型与后续取舍

三条来源的相同 REM 输入从三次请求降到一次，重启后重新授权的累计请求从六次降到一次。新增证据和更换模型并授权各增加一次。模型无效返回在退避中重启仍不重复发送。该结果只度量请求次数，不推算费用。

dense_probe 使用合成 f32 向量，取点积前 64 名。只测连续内存计算，不含模型、修订核对、过滤、图谱或真实查询质量。单位为微秒。

~~~text""")
print((root/'dense.log').read_text().strip())
print("""~~~

万条向量的精确扫描中位数为 3.47 和 15.97 毫秒，384 维有明显尾部抖动。百万消息测试只验证词法路径，不能代表百万向量。没有真实召回损失预算或密集图基准支持引入 ANN、量化、深层模型查询，暂保留精确扫描。若扩充向量覆盖，应先按项目过滤、记录实际向量规模和端到端尾部开销，再以相同候选的精确召回作对照。""")
