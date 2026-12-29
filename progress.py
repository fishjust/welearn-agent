import json, os, re, sys
ROOT = os.path.dirname(os.path.abspath(__file__))
STATE = os.path.abspath(os.environ.get('WELEARN_STATE_DIR', os.path.join(ROOT, '.state')))
p = sys.argv[1] if len(sys.argv) > 1 else os.path.join(STATE, 'course_info_now.html')
s = open(p, encoding='utf-8', errors='replace').read()
print('UNIT COUNTS:')
for m in re.finditer(r'已完成：<span>(\d+)</span>\s*/(\d+)', s):
    print('  ', m.group(1), '/', m.group(2))
if '已完成：<span>' not in s:
    print('No course progress rows parsed. Check that your WE Learn session is logged in and you joined the course.')
st = {}
for m in re.finditer(r'<li id="liSCO_(m-3-\d+-\d+)"[^>]*class="stu_testlist_(\d+)[^"]*"[^>]*>(.*?)</li>', s, flags=re.S):
    sco, idx, body = m.group(1), m.group(2), m.group(3)
    icon = re.search(r'fa fa-([a-z-]+)', body)
    tm = re.search(r'用时\s*([0-9:]+)', body)
    st[sco] = {'done': bool(icon and icon.group(1) == 'check-circle-o'), 'icon': icon.group(1) if icon else None, 'time': tm.group(1) if tm else None}
json.dump(st, open(os.path.join(STATE, 'progress.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
done = [k for k, v in st.items() if v['done']]
print('TOTAL parsed', len(st), 'done', len(done))
print('DONE:', ' '.join(done))
if len(sys.argv) > 2:
    for sco in sys.argv[2:]: print(sco, st.get(sco))
