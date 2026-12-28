"""Build an offline distribution using an explicit allowlist. Never bundle private queues or recordings."""
import argparse
import hashlib
import io
import json
import subprocess
import zipfile
from pathlib import Path

src = Path(__file__).resolve().parent
version = json.loads((src / 'package.json').read_text('utf-8'))['version']
name = 'netease-wiki-subtitle-importer'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('output', type=Path)
parser.add_argument('--github', action='store_true', help='只生成 GitHub Release 附件及其校验文件')
args = parser.parse_args()
out = args.output.resolve()
subprocess.run(['node', 'build.mjs', '--check'], cwd=src, check=True)
if not out.exists() or out.is_dir() and not any(out.iterdir()):
    subprocess.run(['node', 'demo.mjs', str(out)], cwd=src, check=True)
else:
    raise SystemExit('请选择尚未使用的输出目录，原成品保留。')

extension = ['extension/'+p for p in ('manifest.json','content.js','ai.js','ai-options.html','styles.css')]
docs = ['docs/harbor-cover.jpg','docs/timing-v33.png','docs/external-v33.png']+['docs/'+p+'-v32.png' for p in ('workbench','compare','queue','ai','config')]
examples = ['examples/'+p for p in ('README.md','harbor.lrc','harbor.srt','harbor-zh-first.srt','template.wiki.json')]
common = extension+docs+examples+[
    name+'.user.js','README.md','GUIDE.md','使用说明.txt','GREASYFORK_DESCRIPTION.md','CHANGELOG.md','LICENSE'
]
source = common+[
    '.gitignore','build.mjs','package.json','package-lock.json','ai-runtime.js','page-runtime.js',
    'docs/harbor.srt','docs/harbor-zh-first.srt',
    'ai-options.html','comparison.js','drafts.js','translation.js','queue.js','audio-align.js',
    'insights.js','workbench.js','demo.mjs','editor-fixture.mjs','fixtures.mjs','release.py',
]+['test_'+s+'.mjs' for s in ('ai','ai_manager','audio_align','comparison','demo','drafts','editor','insights','parser','queue','v2','workbench')]
assert set(p.name for p in src.glob('test_*.mjs')) == {x for x in source if x.startswith('test_')}
assert len(set(source)) == len(source)
data = {x:(src/x).read_bytes() for x in source}
assert json.loads(data['extension/manifest.json'])['version']==version

def archive(entries):
    buf=io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as z:
        for filename, content in sorted(entries.items()):
            info=zipfile.ZipInfo(filename)
            info.external_attr=0o100644<<16
            z.writestr(info,content,compress_type=zipfile.ZIP_DEFLATED,compresslevel=9)
    with zipfile.ZipFile(buf) as z:
        assert z.testzip() is None and set(z.namelist())==set(entries)
        for k,v in entries.items():assert z.read(k)==v,k
    return buf.getvalue()

files={k:data[k] for k in ([name+'.user.js'] if args.github else common)}
files['demo.html']=(out/'demo.html').read_bytes()
files[name+'-extension-v'+version+'.zip']=archive({k.split('/',1)[1]:data[k] for k in extension})
files[name+'-source-v'+version+'.zip']=archive(data)
for k,v in files.items():
    if k=='demo.html':continue
    (out/k).parent.mkdir(parents=True,exist_ok=True)
    with (out/k).open('xb') as f:f.write(v)
    assert (out/k).read_bytes()==v,k
checks=''.join(hashlib.sha256(v).hexdigest()+'  '+k+'\n' for k,v in sorted(files.items()))
(out/'SHA256SUMS.txt').write_bytes(checks.encode('utf8'))
print('Verified',len(files),'files,',len(extension),'extension entries,',len(data),'source entries.')
