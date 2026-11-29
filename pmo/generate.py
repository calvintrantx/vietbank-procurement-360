#!/usr/bin/env python3
"""
VIETBANK PROCUREMENT 360 – PMO generator. Designed by Calvin Tran.

Nguồn dữ liệu chính duy nhất: pmo/data/*.csv (requirements.csv là Master Requirements Register).
Script này sinh TẤT CẢ báo cáo từ các CSV đó để không có số liệu mâu thuẫn:
  pmo/output/*.xlsx (7 file), pmo/output/*.docx (2 file), pmo/output/img/*.png
  và các file Markdown sinh tự động: MASTER_EXECUTION_PLAN.md, RISK_REGISTER.md, PLATFORM_COMPATIBILITY.md,
  pmo/STATUS_SNAPSHOT.md.
Sửa dữ liệu → sửa CSV → chạy lại:  python3 pmo/generate.py
Yêu cầu: openpyxl, python-docx, matplotlib (pip). Không cần mạng.
"""
import csv, os, re, glob, datetime
from collections import Counter, defaultdict, OrderedDict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'pmo', 'data')
OUT = os.path.join(ROOT, 'pmo', 'output')
IMG = os.path.join(OUT, 'img')
os.makedirs(IMG, exist_ok=True)

VERSION = '2.1'
REPORT_DATE = '28/11/2026'
PREFIX = 'Vietbank_Procurement_360_'
NAVY, NAVY_D, ACCENT = '0A3D91', '062A66', 'F5A623'
CREDIT = 'Designed by Calvin Tran'

def load(name):
    with open(os.path.join(DATA, name), encoding='utf-8-sig') as f:
        return list(csv.DictReader(f))

REQ = load('requirements.csv'); TASKS = load('tasks.csv'); RISKS = load('risks.csv'); DEC = load('decisions.csv')
PLAT = load('platforms.csv'); RC = load('release_checklist.csv'); RECON = load('reconciliation.csv')
RUNS = load('test_runs.csv'); MODS = load('modules.csv'); PHASES = load('phases.csv')
VERS = load('version_control.csv'); DOCS = load('docs.csv'); QAP = load('qa_plan.csv')
MOD_NAME = {m['Module ID']: m['Module'] for m in MODS}

# ---------------------------------------------------------------- validation (single source integrity)
DEV_ST = ['Not Started', 'In Progress', 'Partially Implemented', 'Implemented', 'Integrated', 'Testing', 'Failed',
          'Verified', 'Completed', 'Blocked', 'Deferred – Approved', 'Superseded']
def validate():
    ids = [r['Requirement ID'] for r in REQ]
    assert len(ids) == len(set(ids)), 'Trùng Requirement ID'
    for r in REQ:
        for c in ('Development Status', 'Integration Status', 'Test Status'):
            assert r[c] in DEV_ST, (r['Requirement ID'], c, r[c])
        assert r['Module ID'] in MOD_NAME, r['Requirement ID']
    tids = [t['Task ID'] for t in TASKS]
    assert len(tids) == len(set(tids)), 'Trùng Task ID'
    rid = set(ids)
    for t in TASKS:
        assert t['Related Requirement ID'] in rid, t['Task ID']
validate()

# ---------------------------------------------------------------- derived data
def overall(r):
    d, t, b = r['Development Status'], r['Test Status'], r['Blocker']
    if d == 'Superseded': return 'Superseded'
    if t == 'Verified': return 'Verified'
    if t == 'Blocked' or b not in ('—', ''): return 'Blocked'
    if d == 'Not Started': return 'Not Started'
    if t == 'Testing': return 'Testing'
    if d in ('Implemented', 'Partially Implemented'): return d
    return 'In Progress'
for r in REQ: r['Overall Status'] = overall(r)
ACTIVE = [r for r in REQ if r['Overall Status'] != 'Superseded']

DEFECTS_BY_REQ = defaultdict(list)
for k in RISKS:
    for x in re.split(r'[;,]\s*', k['Related Requirement']):
        if x.startswith('REQ-'): DEFECTS_BY_REQ[x].append(k['ID'])

def build_tests():
    """Test Coverage Matrix sinh từ Register (không duy trì riêng để tránh lệch)."""
    tcs = []
    for r in REQ:
        if r['Overall Status'] == 'Superseded': continue
        n = r['Requirement ID'].split('-', 1)[1]; ev = r['Evidence']; ai = 'nhánh AI' in ev
        defects = '; '.join(d for d in DEFECTS_BY_REQ.get(r['Requirement ID'], []) if d.startswith('DEF'))
        if '.test.ts' in ev or '.test' in ev:
            tcs.append(['TC-%s-01' % n, r['Requirement ID'], 'Unit / API (tự động)', 'Backend – Linux, PostgreSQL 16',
                        'Bộ test tự động: ' + ev, r['Acceptance Criteria'],
                        'Đạt (nhánh feature/ai-copilot: 262/262)' if ai else 'Đạt (main 836250d: 232/232)', 'Passed',
                        'TR-004' if ai else 'TR-015', 'Rà soát PMO 28/11 (chạy lại)', defects])
        if 'widget' in ev or 'app_test' in ev or 'parity' in ev:
            tcs.append(['TC-%s-02' % n, r['Requirement ID'], 'Widget (Flutter, tự động)', 'Flutter (CI)',
                        'Widget test liên quan', r['Acceptance Criteria'], 'Đạt trên CI 28/11', 'Passed', 'TR-005', 'CI GitHub Actions', defects])
        if 'trình duyệt' in ev or 'E2E' in ev or 'Docker' in ev:
            tcs.append(['TC-%s-03' % n, r['Requirement ID'], 'E2E / trình duyệt (một phần)', 'Web – Chromium',
                        'Kiểm tra trình duyệt/Docker như ghi trong bằng chứng', r['Acceptance Criteria'], 'Đạt phạm vi đã thử: ' + ev,
                        'Passed', 'TR-009' if 'Docker' in ev else 'TR-011', 'Thread khác (chưa chạy lại trong rà soát)', defects])
        if r['Test Status'] != 'Verified':
            st = 'Blocked' if r['Overall Status'] == 'Blocked' else 'Not Run'
            tcs.append(['TC-%s-09' % n, r['Requirement ID'], 'Nghiệm thu đầy đủ (E2E/UAT)', 'Theo nền tảng áp dụng',
                        'Kiểm thử chấp nhận toàn bộ tiêu chí', r['Acceptance Criteria'], '—', st, '—', '—', defects])
    return tcs
TESTS = build_tests()
TC_BY_REQ = defaultdict(list)
for t in TESTS: TC_BY_REQ[t[1]].append(t[0])
TASK_BY_REQ = defaultdict(list)
for t in TASKS: TASK_BY_REQ[t['Related Requirement ID']].append(t['Task ID'])

# real code facts (scanned from repository, not typed by hand)
def code_facts():
    f = {}
    mig = sorted(glob.glob(os.path.join(ROOT, 'backend', 'migrations', '*.sql')))
    f['migrations'] = [os.path.basename(m) for m in mig]
    tables = []
    for m in mig:
        tables += re.findall(r'CREATE TABLE (?:IF NOT EXISTS )?([a-z_]+)', open(m, encoding='utf-8').read())
    f['tables'] = tables
    ep = OrderedDict()
    for d in sorted(glob.glob(os.path.join(ROOT, 'backend', 'src', 'modules', '*'))):
        n = 0
        for p in glob.glob(os.path.join(d, '*.ts')):
            n += len(re.findall(r'app\.(get|post|patch|put|delete)\(', open(p, encoding='utf-8').read()))
        ep[os.path.basename(d)] = n
    f['endpoints'] = ep
    f['screens'] = sorted(os.path.basename(p) for p in glob.glob(os.path.join(ROOT, 'frontend', 'lib', 'screens', '*.dart')))
    f['be_tests'] = sorted(os.path.basename(p) for p in glob.glob(os.path.join(ROOT, 'backend', 'test', '*', '*.test.ts')))
    cat = open(os.path.join(ROOT, 'backend', 'src', 'core', 'rbac', 'catalog.ts'), encoding='utf-8').read()
    f['roles'] = len(re.findall(r"code: '[A-Z_]+'", cat))
    return f
FACTS = code_facts()

# ---------------------------------------------------------------- metrics (Python mirror of the Excel formulas, for docx/md)
def pct(a, b): return (100.0 * a / b) if b else 0.0
def module_rows():
    rows = []
    for m in MODS:
        rs = [r for r in ACTIVE if r['Module ID'] == m['Module ID']]
        if not rs: continue
        tot = len(rs)
        c = dict(total=tot,
                 impl=sum(r['Development Status'] == 'Implemented' for r in rs),
                 partial=sum(r['Development Status'] == 'Partially Implemented' for r in rs),
                 integ=sum(r['Integration Status'] == 'Integrated' for r in rs),
                 tested=sum(r['Test Status'] in ('Testing', 'Verified') for r in rs),
                 verified=sum(r['Test Status'] == 'Verified' for r in rs),
                 failed=sum(r['Test Status'] == 'Failed' for r in rs),
                 blocked=sum(r['Overall Status'] == 'Blocked' for r in rs),
                 completed=sum(r['Overall Status'] == 'Completed' for r in rs))
        c['remaining'] = tot - c['verified']
        rows.append((m['Module ID'], m['Module'], c))
    return rows
MODROWS = module_rows()
def totals():
    t = Counter()
    for _, _, c in MODROWS:
        for k, v in c.items(): t[k] += v
    return t
TOT = totals()
OVERALL = Counter(r['Overall Status'] for r in ACTIVE)
open_def = [k for k in RISKS if k['Type'] == 'Defect' and k['Status'] == 'Open']
ch_def = [k for k in open_def if k['Severity'] in ('Critical', 'High')]
tc_exec = [t for t in TESTS if t[7] in ('Passed', 'Failed')]
tc_pass = [t for t in TESTS if t[7] == 'Passed']
MUST = [x for x in RC if x['Gate (Must/Should)'] == 'Must']
EFF_MIN = sum(int(t['Effort Min (ngày công)']) for t in TASKS); EFF_MAX = sum(int(t['Effort Max (ngày công)']) for t in TASKS)
BE_LINE_COV = 84.76

# ================================================================ images
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch
plt.rcParams['font.family'] = 'DejaVu Sans'
C_NAVY = '#' + NAVY; C_ACC = '#' + ACCENT

def logo_png(path):
    fig = plt.figure(figsize=(3.2, 1.0), dpi=200); ax = fig.add_axes([0, 0, 1, 1]); ax.axis('off')
    ax.set_xlim(0, 3.2); ax.set_ylim(0, 1)
    ax.add_patch(FancyBboxPatch((0.06, 0.12), 0.76, 0.76, boxstyle='round,pad=0.02,rounding_size=0.12', fc=C_NAVY, ec='none'))
    ax.text(0.44, 0.5, 'VB', color='white', fontsize=22, fontweight='bold', ha='center', va='center')
    ax.text(0.98, 0.62, 'VIETBANK', color=C_NAVY, fontsize=17, fontweight='bold', va='center')
    ax.text(0.98, 0.30, 'PROCUREMENT 360', color=C_ACC, fontsize=10, fontweight='bold', va='center')
    fig.savefig(path, transparent=True); plt.close(fig)

def chart_status(path):
    order = ['Verified', 'Testing', 'Implemented', 'Partially Implemented', 'In Progress', 'Not Started', 'Blocked']
    col = ['#1E8E3E', '#7CB342', '#1A73E8', '#F5A623', '#9C27B0', '#9AA0A6', '#C5221F']
    vals = [OVERALL.get(o, 0) for o in order]
    fig, ax = plt.subplots(figsize=(7.5, 3.0), dpi=160)
    bars = ax.barh(order[::-1], vals[::-1], color=col[::-1])
    for b, v in zip(bars, vals[::-1]): ax.text(b.get_width() + 0.8, b.get_y() + b.get_height() / 2, str(v), va='center', fontsize=9)
    ax.set_title('Trạng thái tổng hợp %d yêu cầu hiện hành (nguồn: requirements.csv)' % len(ACTIVE), fontsize=10)
    ax.spines[['top', 'right']].set_visible(False); ax.set_xlabel('Số yêu cầu')
    fig.tight_layout(); fig.savefig(path); plt.close(fig)

def chart_modules(path):
    rows = MODROWS
    labels = [m for m, _, _ in rows]
    ver = [c['verified'] for *_, c in rows]
    tst = [c['tested'] - c['verified'] for *_, c in rows]
    rest = [c['total'] - c['tested'] for *_, c in rows]
    fig, ax = plt.subplots(figsize=(8.5, 3.6), dpi=160)
    ax.bar(labels, ver, color='#1E8E3E', label='Verified')
    ax.bar(labels, tst, bottom=ver, color='#7CB342', label='Đã có test chạy đạt (chưa Verified)')
    ax.bar(labels, rest, bottom=[a + b for a, b in zip(ver, tst)], color='#DADCE0', label='Chưa có test chạy')
    ax.set_title('Mức kiểm thử theo module (số yêu cầu)', fontsize=10); ax.legend(fontsize=7, frameon=False)
    ax.tick_params(axis='x', labelsize=7, rotation=90); ax.spines[['top', 'right']].set_visible(False)
    fig.tight_layout(); fig.savefig(path); plt.close(fig)

def chart_defects(path):
    sev = ['Critical', 'High', 'Medium', 'Low']; types = ['Defect', 'Blocker', 'Risk', 'Issue']
    colr = {'Defect': '#C5221F', 'Blocker': '#E37400', 'Risk': '#1A73E8', 'Issue': '#9AA0A6'}
    fig, ax = plt.subplots(figsize=(7, 2.8), dpi=160); bottom = [0] * 4
    for t in types:
        v = [sum(1 for k in RISKS if k['Type'] == t and k['Severity'] == s and k['Status'] == 'Open') for s in sev]
        ax.bar(sev, v, bottom=bottom, color=colr[t], label=t); bottom = [a + b for a, b in zip(bottom, v)]
    ax.set_title('Defect / Blocker / Risk / Issue đang mở theo mức độ', fontsize=10); ax.legend(fontsize=8, frameon=False)
    ax.spines[['top', 'right']].set_visible(False); fig.tight_layout(); fig.savefig(path); plt.close(fig)

def chart_tests(path):
    c = Counter(t[7] for t in TESTS)
    lab = ['Passed', 'Not Run', 'Blocked', 'Failed']; col = ['#1E8E3E', '#9AA0A6', '#E37400', '#C5221F']
    fig, ax = plt.subplots(figsize=(6, 2.6), dpi=160)
    b = ax.bar(lab, [c.get(x, 0) for x in lab], color=col)
    for bb in b: ax.text(bb.get_x() + bb.get_width() / 2, bb.get_height() + 1, int(bb.get_height()), ha='center', fontsize=9)
    ax.set_title('Test case trong Test Coverage Matrix (%d)' % len(TESTS), fontsize=10)
    ax.spines[['top', 'right']].set_visible(False); fig.tight_layout(); fig.savefig(path); plt.close(fig)

def phase_schedule(fte=2.0):
    """Lịch tương đối (tuần) theo effort/FTE – cùng công thức với sheet Roadmap."""
    deps = {1: [], 2: [], 3: [1], 4: [2], 5: [1], 6: [2], 7: [3, 4, 5, 6], 8: [7], 9: [7], 10: [8, 9]}
    res = {}
    for i in range(1, 11):
        ts = [t for t in TASKS if t['Target Milestone'] == 'Phase %d' % i]
        lo = sum(int(t['Effort Min (ngày công)']) for t in ts); hi = sum(int(t['Effort Max (ngày công)']) for t in ts)
        dmin = max(1, -(-lo // int(fte * 5))); dmax = max(1, -(-hi // int(fte * 5)))
        smin = max([res[d]['emin'] for d in deps[i]] or [0]) + 1
        smax = max([res[d]['emax'] for d in deps[i]] or [0]) + 1
        res[i] = dict(lo=lo, hi=hi, n=len(ts), smin=smin, emin=smin + dmin - 1, smax=smax, emax=smax + dmax - 1, deps=deps[i])
    return res
SCHED = phase_schedule()

def chart_gantt(path):
    fig, ax = plt.subplots(figsize=(9, 3.8), dpi=160)
    for i in range(1, 11):
        s = SCHED[i]
        ax.barh(i, s['emin'] - s['smin'] + 1, left=s['smin'] - 0.5, color=C_NAVY, height=0.55)
        ax.barh(i, s['emax'] - s['emin'], left=s['emin'] + 0.5, color='#8AB4F8', height=0.55)
    ax.set_yticks(range(1, 11)); ax.set_yticklabels(['Phase %d' % i for i in range(1, 11)], fontsize=8); ax.invert_yaxis()
    ax.set_xlabel('Tuần tương đối (giả định 2 FTE/phase; không phải deadline)', fontsize=8)
    ax.set_title('Roadmap theo effort: xanh đậm = phương án min, xanh nhạt = phần thêm tới phương án max', fontsize=9)
    ax.spines[['top', 'right']].set_visible(False); fig.tight_layout(); fig.savefig(path); plt.close(fig)

def boxes(path, title, nodes, edges, size=(9, 4.6), note=None):
    """nodes: key -> (x, y, w, h, label, color); edges: (a, b, label)."""
    fig = plt.figure(figsize=size, dpi=160); ax = fig.add_axes([0, 0, 1, 1]); ax.axis('off')
    ax.set_xlim(0, 100); ax.set_ylim(0, 100)
    ax.text(50, 96, title, ha='center', va='center', fontsize=11, fontweight='bold', color=C_NAVY)
    for k, (x, y, w, h, lab, colr) in nodes.items():
        ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle='round,pad=0.3,rounding_size=1.2', fc=colr, ec='#5F6368', lw=0.8))
        ax.text(x + w / 2, y + h / 2, lab, ha='center', va='center', fontsize=7.2, wrap=True)
    for a, b, lab in edges:
        xa, ya, wa, ha, *_ = nodes[a]; xb, yb, wb, hb, *_ = nodes[b]
        p1 = (xa + wa / 2, ya + ha / 2); p2 = (xb + wb / 2, yb + hb / 2)
        ax.annotate('', xy=p2, xytext=p1, arrowprops=dict(arrowstyle='->', color='#5F6368', lw=0.9, shrinkA=18, shrinkB=18))
        if lab: ax.text((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2 + 1.5, lab, fontsize=6.5, ha='center', color='#3C4043')
    if note: ax.text(50, 2.5, note, ha='center', fontsize=7, style='italic', color='#5F6368')
    fig.savefig(path); plt.close(fig)

L, G, Y, R_, B_ = '#E8F0FE', '#E6F4EA', '#FEF7E0', '#FCE8E6', '#F1F3F4'
def diagrams():
    boxes(os.path.join(IMG, 'arch_current.png'), 'Kiến trúc HIỆN TẠI (đã kiểm chứng): Modular Monolith',
          {'cli': (3, 70, 26, 14, 'Flutter app\nWeb · Windows · Android · iOS*\n(*iOS chưa build)', L),
           'ng': (37, 70, 26, 14, 'nginx (web + reverse proxy)\nCSP, giới hạn 30 MB', B_),
           'api': (20, 30, 60, 30, 'API Fastify / TypeScript (1 tiến trình)\n21 module: auth · rbac · plans · pr · sla · assignments · vendors · rfq · ttms\ncontracts · deliveries · documents · tasks · kpi · analytics · notifications · audit ...\nJob nền setInterval: bàn giao · báo cáo · outbox · nhắc việc', G),
           'db': (8, 6, 28, 14, 'PostgreSQL 16\n%d migration · %d bảng\naudit hash-chain + trigger' % (len(FACTS['migrations']), len(FACTS['tables'])), Y),
           'fs': (40, 6, 24, 14, 'Kho tài liệu (volume)\nwatermark · quét mã độc', Y),
           'mail': (68, 6, 28, 14, 'Email transport\nGIẢ LẬP (chưa có SMTP)', R_)},
          [('cli', 'ng', 'HTTP(S)*'), ('ng', 'api', '/api/v1'), ('api', 'db', ''), ('api', 'fs', ''), ('api', 'mail', '')],
          note='* HTTPS chưa cấu hình (chưa có chứng chỉ/tên miền). Nguồn: deploy/docker-compose.yml, backend/src.')
    boxes(os.path.join(IMG, 'arch_target.png'), 'Kiến trúc MỤC TIÊU (đề xuất, chưa triển khai): tách service theo giai đoạn',
          {'gw': (35, 78, 30, 10, 'API Gateway + Identity (SSO/MFA)', L),
           'core': (3, 50, 30, 20, 'Core Procurement (monolith thu gọn)\nPlanning · PR · RFQ · TTMS · Contract\nPayment · Vendor · Task · KPI/SLA', G),
           'wf': (36, 56, 28, 14, 'Workflow & Configuration\n(Admin Studio, Rules, Versioning)', Y),
           'au': (67, 56, 30, 14, 'Notification & Automation\n(event, outbox, retry)', Y),
           'doc': (36, 36, 28, 14, 'Document Service\n(watermark, OCR, redaction)', Y),
           'ai': (67, 36, 30, 14, 'AI Copilot Service\n(gateway, KB, RAG) – tuỳ chọn bật', Y),
           'int': (67, 16, 30, 14, 'Integration Hub\nERP · HRM · M365 · CRM · BI', R_),
           'bus': (3, 22, 60, 9, 'Event bus / Outbox (PostgreSQL → message queue khi cần)', B_),
           'obs': (3, 6, 60, 9, 'Logging tập trung · Metrics · Tracing · Audit & Compliance', B_)},
          [('gw', 'core', ''), ('gw', 'wf', ''), ('gw', 'au', ''), ('core', 'bus', ''), ('au', 'bus', ''), ('doc', 'bus', ''),
           ('ai', 'core', 'chỉ đọc'), ('int', 'bus', '')],
          note='Thứ tự tách đề xuất (Q-03): Notification/Automation → Document → AI → Integration; Core giữ monolith cho tới khi có lợi ích chứng minh.')
    boxes(os.path.join(IMG, 'lowcode.png'), 'Low-code/No-code Platform & Configuration Governance (mục tiêu)',
          {'st': (3, 62, 30, 22, 'Administration Studio\nRole · Workflow · Form/Field · Rules\nSLA/KPI · Notification · Template\nAI · Integration · Monitoring', L),
           'dr': (38, 70, 14, 10, 'Draft', B_), 'pv': (55, 70, 14, 10, 'Validate\n& Test', B_), 'ap': (72, 70, 12, 10, 'Approve\n(Checker)', Y),
           'pb': (86, 70, 12, 10, 'Publish\n(hiệu lực)', G),
           'rep': (38, 40, 60, 16, 'Config Repository có phiên bản (JSON schema)\nlịch sử · rollback · export/import · environment promotion', G),
           'eng': (3, 14, 30, 22, 'Runtime engines\nWorkflow · Safe Expression\nAutomation WHEN-IF-THEN\nDynamic Field', Y),
           'app': (38, 14, 60, 16, 'Ứng dụng nghiệp vụ đọc cấu hình đã Publish\n(hồ sơ đang chạy giữ phiên bản cũ)', B_)},
          [('st', 'dr', ''), ('dr', 'pv', ''), ('pv', 'ap', ''), ('ap', 'pb', ''), ('pb', 'rep', ''), ('rep', 'eng', ''), ('eng', 'app', '')],
          note='Hiện trạng: chỉ Approval Matrix có đề xuất/duyệt; nền tảng chung đang làm ở nhánh feature/admin-studio.')
    boxes(os.path.join(IMG, 'workflow.png'), 'Visual Workflow Builder – mô hình quy trình (mục tiêu)',
          {'s': (3, 45, 12, 12, 'Start\n(PR tiếp nhận)', G), 'c': (19, 45, 14, 12, 'Điều kiện\nIF giá trị/loại', Y),
           'a1': (37, 62, 16, 12, 'Duyệt tuần tự\nTrưởng phòng', L), 'a2': (37, 28, 16, 12, 'Duyệt song song\nTài chính + Pháp chế', L),
           'h': (57, 45, 16, 12, 'HĐQLMS\n(nếu vượt ngưỡng)', L), 'sla': (57, 70, 18, 11, 'SLA · Reminder\nEscalation', R_),
           'ret': (57, 18, 18, 11, 'Return / Reject\nResubmission', R_), 'e': (80, 45, 16, 12, 'End\n(TTMS/PO)', G)},
          [('s', 'c', ''), ('c', 'a1', '≤ ngưỡng'), ('c', 'a2', '> ngưỡng'), ('a1', 'h', ''), ('a2', 'h', ''), ('h', 'e', ''),
           ('a1', 'sla', ''), ('a2', 'ret', '')],
          note='Hiện trạng: workflow PR 14 trạng thái viết trong mã (backend/src/modules/pr/workflow.ts).')
    boxes(os.path.join(IMG, 'datamodel.png'), 'Dynamic Data Model (mục tiêu) trên mô hình hiện có',
          {'ent': (5, 55, 28, 22, 'Bảng nghiệp vụ hiện có\nprocurement_requests · ttms\ncontracts · vendors · payments ...', G),
           'def': (38, 62, 26, 15, 'field_definitions\n(type, validation, quyền,\nphiên bản, công thức)', Y),
           'val': (69, 62, 27, 15, 'custom_values (jsonb theo\nphiên bản định nghĩa)', Y),
           'idx': (38, 30, 26, 14, 'Chỉ mục tìm kiếm / báo cáo\n(GIN jsonb, view sinh)', B_),
           'api': (69, 30, 27, 14, 'Form · Filter · Report\nImport/Export · API', L),
           'aud': (5, 20, 28, 14, 'Audit before/after\ncho giá trị động', R_)},
          [('ent', 'val', ''), ('def', 'val', ''), ('val', 'idx', ''), ('idx', 'api', ''), ('val', 'aud', '')],
          note='Hiện trạng: một cột custom_fields jsonb (migration 003), chưa có định nghĩa trường.')
    boxes(os.path.join(IMG, 'automation.png'), 'Real-time Automation Architecture (mục tiêu; một phần đã có)',
          {'ev': (3, 60, 22, 16, 'Sự kiện nghiệp vụ\n(trong cùng transaction)', G), 'ob': (29, 60, 20, 16, 'Outbox\n(đã có cho email)', G),
           'en': (53, 60, 22, 16, 'Automation Engine\nWHEN–IF–THEN', Y), 'ac': (79, 60, 18, 16, 'Actions\nthông báo · task\nmilestone · tính lại', Y),
           'jb': (29, 25, 20, 16, 'Scheduler / Job\n(đã có: setInterval)', G), 'mon': (53, 25, 22, 16, 'Retry · Idempotency\nFailed job monitor', R_),
           'no': (79, 25, 18, 16, 'KHÔNG tự duyệt /\ncam kết / thanh toán', R_)},
          [('ev', 'ob', ''), ('ob', 'en', ''), ('en', 'ac', ''), ('jb', 'en', ''), ('en', 'mon', ''), ('ac', 'no', '')])
    boxes(os.path.join(IMG, 'ai.png'), 'AI Platform Architecture (nhánh feature/ai-copilot – chưa merge)',
          {'ui': (3, 62, 22, 14, 'Copilot UI\nAI Search', L), 'gw': (30, 58, 26, 22, 'AI Gateway\nphân loại dữ liệu · DLP\nprompt-injection · audit · quota', G),
           'kb': (61, 70, 17, 12, 'Knowledge Base\n(phiên bản)', G), 'tl': (80, 70, 17, 12, 'Tools chỉ đọc\n(Reporting Engine)', G),
           'pv': (61, 42, 36, 14, 'Provider adapters: on-prem LLM / Private Cloud\n(chưa có provider được duyệt → RETRIEVAL_ONLY)', R_),
           'adm': (3, 28, 25, 14, 'AI Admin Console\nbật/tắt · provider · quota', Y), 'st': (32, 22, 26, 14, 'AI Studio (mục tiêu)\nuse case · assistant', B_)},
          [('ui', 'gw', ''), ('gw', 'kb', ''), ('gw', 'tl', ''), ('gw', 'pv', ''), ('adm', 'gw', ''), ('st', 'gw', '')])
    boxes(os.path.join(IMG, 'integration.png'), 'Open Ecosystem & CRM Integration (mục tiêu, chưa triển khai)',
          {'p': (36, 40, 28, 20, 'VIETBANK\nPROCUREMENT 360\n(System of Record: mua sắm)', G),
           'hub': (36, 70, 28, 12, 'Integration Hub\nREST · Webhook · Event · File · MQ', Y),
           'erp': (3, 75, 22, 10, 'ERP / Finance', B_), 'hrm': (3, 55, 22, 10, 'HRM / AD (SSO)', B_), 'm365': (3, 35, 22, 10, 'M365 / Exchange / Teams', B_),
           'bi': (75, 75, 22, 10, 'Power BI / DWH', B_), 'crm': (75, 55, 22, 10, 'CRM (bật/tắt)', B_), 'oth': (75, 35, 22, 10, 'BPM / DMS / AI Platform', B_)},
          [('hub', 'p', ''), ('erp', 'hub', ''), ('hrm', 'hub', ''), ('m365', 'hub', ''), ('bi', 'hub', ''), ('crm', 'hub', ''), ('oth', 'hub', '')],
          note='Không lưu dữ liệu khách hàng ngân hàng; mỗi connector bật/tắt độc lập.')
    boxes(os.path.join(IMG, 'deploy.png'), 'On-premise / Private Cloud Deployment (mục tiêu)',
          {'u': (3, 70, 20, 14, 'Người dùng nội bộ\n(Web, Windows, mobile qua VPN/MDM)', L),
           'lb': (28, 70, 20, 14, 'Load balancer / WAF\nTLS', Y), 'w1': (53, 75, 20, 10, 'web + api #1', G), 'w2': (53, 60, 20, 10, 'web + api #2', G),
           'db': (78, 68, 19, 14, 'PostgreSQL\nprimary + replica', Y), 'st': (78, 45, 19, 12, 'Storage tài liệu\n(mã hoá)', Y),
           'bk': (53, 30, 20, 12, 'Backup / DR site', R_), 'mon': (28, 30, 20, 12, 'Monitoring / SIEM', B_),
           'env': (3, 6, 94, 12, 'Môi trường: Dev · Test · UAT · Production · DR — cùng artefact, khác biến môi trường', B_)},
          [('u', 'lb', ''), ('lb', 'w1', ''), ('lb', 'w2', ''), ('w1', 'db', ''), ('w2', 'db', ''), ('w1', 'st', ''), ('db', 'bk', ''), ('w2', 'mon', '')],
          note='Hiện trạng: Docker Compose 1 máy (db/api/web) đã chạy thử; chưa có HA, TLS, backup, DR.')
    # critical path
    cp = [('Register\nduyệt', G), ('DEF-002\n+ PR Closed', Y), ('E2E luồng\nghi chính', Y), ('Hồi quy sau\nmerge PR #1–#5', Y),
          ('Backup · Pentest\n· Tải (NFR)', R_), ('Máy chủ UAT\nHTTPS (BLK-001)', R_), ('Bộ cài ký số\n4 nền tảng', R_), ('UAT', R_), ('Bàn giao /\nProduction', B_)]
    nodes = {}; edges = []
    for i, (lab, c) in enumerate(cp):
        nodes[i] = (2 + i * 10.8, 45, 9.5, 18, lab, c)
        if i: edges.append((i - 1, i, ''))
    boxes(os.path.join(IMG, 'critical_path.png'), 'Critical Path tới Production Ready', nodes, edges, size=(10, 2.8),
          note='Đỏ = phụ thuộc bên ngoài (hạ tầng, chứng thư, tài khoản, người dùng UAT). Low-code/AI chạy song song, không chặn lõi.')

# ================================================================ Excel
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import CellIsRule, FormulaRule
from openpyxl.chart import BarChart, PieChart, Reference
from openpyxl.chart.label import DataLabelList
from openpyxl.drawing.image import Image as XLImage

F = 'Arial'
HFILL = PatternFill('solid', fgColor=NAVY); HFONT = Font(name=F, bold=True, color='FFFFFF', size=10)
BFONT = Font(name=F, size=9); TFONT = Font(name=F, bold=True, size=16, color=NAVY)
thin = Side(style='thin', color='D0D5DD'); BORDER = Border(left=thin, right=thin, top=thin, bottom=thin)
WRAP = Alignment(wrap_text=True, vertical='top')
STATUS_FILL = {'Verified': 'C6EFCE', 'Completed': '9BD3AE', 'Passed': 'C6EFCE', 'Testing': 'E2F0D9', 'Integrated': 'DDEBF7',
               'Implemented': 'DDEBF7', 'Partially Implemented': 'FFF2CC', 'In Progress': 'EADCF8', 'Not Started': 'EDEDED',
               'Not Run': 'EDEDED', 'Blocked': 'FFC7CE', 'Failed': 'FF9999', 'Superseded': 'D9D9D9', 'Deferred – Approved': 'F2F2F2',
               'Open': 'FFC7CE', 'Closed': 'C6EFCE', 'Critical': 'FF9999', 'High': 'FFC7CE', 'Medium': 'FFEB9C', 'Low': 'E2F0D9',
               'Yes': 'FFC7CE', 'Not Ready': 'FFC7CE', 'GO': 'C6EFCE', 'NO-GO': 'FF9999', 'Chờ Calvin': 'FFEB9C'}
LISTS = OrderedDict([
    ('Status', DEV_ST), ('TestStatus', ['Not Started', 'Testing', 'Verified', 'Failed', 'Blocked', 'Superseded']),
    ('TCStatus', ['Passed', 'Failed', 'Not Run', 'Blocked']), ('Priority', ['P0', 'P1', 'P2', 'P3']),
    ('Severity', ['Critical', 'High', 'Medium', 'Low']), ('RiskStatus', ['Open', 'Monitoring', 'Closed']),
    ('TaskStatus', ['Not Started', 'In Progress', 'Done', 'Blocked', 'Deferred – Approved']),
    ('RCStatus', ['Passed', 'Failed', 'In Progress', 'Not Started', 'Blocked', 'N/A']),
    ('MO', ['Mandatory', 'Optional (có điều kiện)']), ('YesNo', ['Yes', 'No']),
    ('DecStatus', ['Chờ Calvin', 'Đã quyết định', 'Huỷ'])])

def lists_sheet(wb):
    ws = wb.create_sheet('Lists')
    for j, (k, vals) in enumerate(LISTS.items(), 1):
        ws.cell(1, j, k).font = HFONT; ws.cell(1, j).fill = HFILL
        for i, v in enumerate(vals, 2): ws.cell(i, j, v).font = BFONT
        ws.column_dimensions[get_column_letter(j)].width = 22
    ws.sheet_state = 'visible'
    return ws
def list_ref(name):
    j = list(LISTS).index(name) + 1; col = get_column_letter(j)
    return "=Lists!$%s$2:$%s$%d" % (col, col, len(LISTS[name]) + 1)

def table(ws, r0, headers, rows, widths=None, status_cols=(), dv=None, wrap_cols=None, freeze=True):
    for j, h in enumerate(headers, 1):
        c = ws.cell(r0, j, h); c.font = HFONT; c.fill = HFILL; c.alignment = Alignment(wrap_text=True, vertical='center'); c.border = BORDER
    for i, row in enumerate(rows, r0 + 1):
        for j, v in enumerate(row, 1):
            c = ws.cell(i, j, v); c.font = BFONT; c.border = BORDER; c.alignment = WRAP
    last = r0 + max(len(rows), 1)
    if widths:
        for j, wdt in enumerate(widths, 1): ws.column_dimensions[get_column_letter(j)].width = wdt
    ws.auto_filter.ref = '%s%d:%s%d' % ('A', r0, get_column_letter(len(headers)), last)
    if freeze: ws.freeze_panes = ws.cell(r0 + 1, 3 if len(headers) > 4 else 1)
    for col in status_cols:
        L_ = get_column_letter(col); rng = '%s%d:%s%d' % (L_, r0 + 1, L_, last + 200)
        for k, fill in STATUS_FILL.items():
            ws.conditional_formatting.add(rng, CellIsRule(operator='equal', formula=['"%s"' % k], fill=PatternFill('solid', fgColor=fill)))
    if dv:
        for col, lname in dv.items():
            v = DataValidation(type='list', formula1=list_ref(lname), allow_blank=True, showErrorMessage=True,
                               errorTitle='Giá trị không hợp lệ', error='Chọn trong danh sách')
            ws.add_data_validation(v); L_ = get_column_letter(col); v.add('%s%d:%s%d' % (L_, r0 + 1, L_, last + 200))
    ws.row_dimensions[r0].height = 30
    return last

def cover(wb, title, purpose, sheets):
    ws = wb.active; ws.title = 'Cover'
    ws.sheet_view.showGridLines = False
    img = XLImage(os.path.join(IMG, 'logo.png')); img.width, img.height = 256, 80; ws.add_image(img, 'B2')
    ws['B7'] = 'VIETBANK PROCUREMENT 360'; ws['B7'].font = Font(name=F, bold=True, size=12, color=ACCENT)
    ws['B8'] = title; ws['B8'].font = TFONT
    ws['B9'] = purpose; ws['B9'].font = Font(name=F, size=10, italic=True); ws['B9'].alignment = Alignment(wrap_text=True)
    ws.merge_cells('B9:H11')
    info = [('Phiên bản', VERSION), ('Ngày dữ liệu', REPORT_DATE), ('Nguồn dữ liệu chính', 'pmo/data/*.csv (requirements.csv) – sinh bởi pmo/generate.py'),
            ('Repository', 'github.com/calvintrantx/vietbank-procurement-360'), ('Logo', 'Logo chữ VB tạm thời (DECISION_LOG D-13: không cần logo chính thức)'),
            ('Phân loại', 'Nội bộ – Confidential'), ('Thiết kế', CREDIT)]
    for i, (k, v) in enumerate(info, 13):
        ws.cell(i, 2, k).font = Font(name=F, bold=True, size=10); ws.cell(i, 3, v).font = Font(name=F, size=10)
    ws.cell(21, 2, 'MỤC LỤC').font = Font(name=F, bold=True, size=11, color=NAVY)
    for i, (s, d) in enumerate(sheets, 22):
        c = ws.cell(i, 2, s); c.hyperlink = "#'%s'!A1" % s; c.font = Font(name=F, size=10, color='0563C1', underline='single')
        ws.cell(i, 3, d).font = Font(name=F, size=10)
    ws.cell(22 + len(sheets) + 1, 2, CREDIT).font = Font(name=F, bold=True, italic=True, size=10, color=NAVY)
    ws.column_dimensions['A'].width = 3; ws.column_dimensions['B'].width = 30; ws.column_dimensions['C'].width = 90
    return ws

def version_sheet(wb):
    ws = wb.create_sheet('Version Control')
    table(ws, 1, ['Version', 'Date', 'Author', 'Change', 'Source'], [[v['Version'], v['Date'], v['Author'], v['Change'], v['Source']] for v in VERS],
          widths=[10, 14, 26, 90, 40], freeze=False)
    ws.cell(len(VERS) + 3, 1, CREDIT).font = Font(name=F, italic=True, size=9, color=NAVY)

REQ_COLS = ['Requirement ID', 'Requirement Group', 'Module ID', 'Requirement', 'Source', 'Version/Date', 'Priority', 'Requirement Type',
            'Mandatory/Optional', 'Acceptance Criteria', 'Current Implementation', 'Development Status', 'Integration Status', 'Test Status',
            'Evidence', 'Gap', 'Dependency', 'Blocker', 'Next Action', 'Target Milestone', 'Legacy RTM ID']
def req_sheet(wb, name='Requirements'):
    ws = wb.create_sheet(name)
    rows = [[r[c] for c in REQ_COLS] for r in REQ]
    hdr = REQ_COLS + ['Overall Status (công thức)', 'Active (1/0)']
    last = table(ws, 1, hdr, rows, widths=[14, 18, 8, 48, 26, 16, 7, 11, 12, 34, 34, 15, 15, 12, 36, 34, 18, 26, 34, 10, 10, 16, 8],
                 status_cols=(12, 13, 14, 22), dv={7: 'Priority', 9: 'MO', 12: 'Status', 13: 'Status', 14: 'TestStatus'})
    for i in range(2, last + 1):
        ws.cell(i, 22, '=IF(L{0}="Superseded","Superseded",IF(N{0}="Verified","Verified",IF(OR(N{0}="Blocked",AND(R{0}<>"—",R{0}<>"")),"Blocked",'
                       'IF(L{0}="Not Started","Not Started",IF(N{0}="Testing","Testing",IF(OR(L{0}="Implemented",L{0}="Partially Implemented"),L{0},"In Progress"))))))'.format(i)).font = BFONT
        ws.cell(i, 23, '=IF(L{0}="Superseded",0,1)'.format(i)).font = BFONT
    return ws, last

def module_sheet(wb, rs, last, name='Module Status'):
    ws = wb.create_sheet(name)
    hdr = ['Module ID', 'Module', 'Total Requirements', 'Implemented', 'Partially Implemented', 'Integrated', 'Tested', 'Verified',
           'Remaining', 'Failed', 'Blocked', 'Development %', 'Integration %', 'Testing %', 'Verified Completion %', 'Release Readiness %']
    mods = [(m, n) for m, n, _ in MODROWS]
    table(ws, 3, hdr, [[m, n] + [None] * 14 for m, n in mods], widths=[9, 34] + [11] * 14, freeze=False)
    ws['A1'] = 'Module Status Summary – tính bằng công thức COUNTIFS từ sheet %s (không nhập tay)' % rs; ws['A1'].font = Font(name=F, bold=True, size=12, color=NAVY)
    ws['A2'] = ('Định nghĩa: Implemented = Development Status "Implemented"; Tested = Test Status "Testing" hoặc "Verified" (đã có test tự động chạy đạt '
                'cho ít nhất một phần); Verified = toàn bộ tiêu chí có bằng chứng; Release Readiness = Completed (DoD 10 điểm). Không tính Superseded.')
    ws['A2'].font = Font(name=F, size=8, italic=True)
    R = "'%s'!" % rs
    def cnt(col, val, r): return 'COUNTIFS(%s$C$2:$C$%d,$A%d,%s$%s$2:$%s$%d,"%s")' % (R, last, r, R, col, col, last, val)
    n = len(mods)
    for i in range(4, 4 + n):
        ws.cell(i, 3, '=COUNTIFS(%s$C$2:$C$%d,$A%d,%s$W$2:$W$%d,1)' % (R, last, i, R, last))
        ws.cell(i, 4, '=' + cnt('L', 'Implemented', i)); ws.cell(i, 5, '=' + cnt('L', 'Partially Implemented', i))
        ws.cell(i, 6, '=' + cnt('M', 'Integrated', i)); ws.cell(i, 7, '=%s+%s' % (cnt('N', 'Testing', i), cnt('N', 'Verified', i)))
        ws.cell(i, 8, '=' + cnt('N', 'Verified', i)); ws.cell(i, 9, '=C%d-H%d' % (i, i)); ws.cell(i, 10, '=' + cnt('N', 'Failed', i))
        ws.cell(i, 11, '=' + cnt('V', 'Blocked', i))
        for j, num in zip(range(12, 17), ['D', 'F', 'G', 'H', None]):
            if num: ws.cell(i, j, '=IFERROR(%s%d/$C%d,0)' % (num, i, i))
            else: ws.cell(i, j, '=IFERROR(%s/$C%d,0)' % (cnt('V', 'Completed', i), i))
            ws.cell(i, j).number_format = '0.0%'
        for j in range(3, 17): ws.cell(i, j).font = BFONT; ws.cell(i, j).border = BORDER
    t = 4 + n
    ws.cell(t, 1, 'TOTAL').font = Font(name=F, bold=True, size=9); ws.cell(t, 2, 'Toàn dự án (không tính trùng)').font = Font(name=F, bold=True, size=9)
    for j in range(3, 12):
        L_ = get_column_letter(j); ws.cell(t, j, '=SUM(%s4:%s%d)' % (L_, L_, t - 1)).font = Font(name=F, bold=True, size=9)
    for j, num in zip(range(12, 17), ['D', 'F', 'G', 'H', None]):
        ws.cell(t, j, ('=IFERROR(%s%d/$C%d,0)' % (num, t, t)) if num else '=0').number_format = '0.0%'
        ws.cell(t, j).font = Font(name=F, bold=True, size=9)
    for j in range(1, 17): ws.cell(t, j).fill = PatternFill('solid', fgColor='DDEBF7'); ws.cell(t, j).border = BORDER
    for col in ('L', 'M', 'N', 'O'):
        ws.conditional_formatting.add('%s4:%s%d' % (col, col, t), FormulaRule(formula=['%s4>=0.8' % col], fill=PatternFill('solid', fgColor='C6EFCE')))
        ws.conditional_formatting.add('%s4:%s%d' % (col, col, t), FormulaRule(formula=['%s4<0.3' % col], fill=PatternFill('solid', fgColor='FFC7CE')))
    ch = BarChart(); ch.type = 'col'; ch.grouping = 'clustered'; ch.title = 'Verified vs Tested vs Total theo module'
    ch.add_data(Reference(ws, min_col=7, max_col=8, min_row=3, max_row=t - 1), titles_from_data=True)
    ch.add_data(Reference(ws, min_col=3, min_row=3, max_row=t - 1), titles_from_data=True)
    ch.set_categories(Reference(ws, min_col=1, min_row=4, max_row=t - 1)); style_chart(ch); ch.width, ch.height = 26, 9
    ws.add_chart(ch, 'B%d' % (t + 3))
    return ws, t

def style_chart(ch, axes=True):
    ch.roundedCorners = False
    if ch.legend is not None: ch.legend.overlay = False; ch.legend.position = 'b'
    if axes:
        ch.x_axis.delete = False; ch.y_axis.delete = False

def kpi_block(ws, r0, items, title):
    ws.cell(r0, 2, title).font = Font(name=F, bold=True, size=12, color=NAVY)
    for i, (k, f, fmt, note) in enumerate(items, r0 + 1):
        ws.cell(i, 2, k).font = Font(name=F, size=10, bold=True); c = ws.cell(i, 3, f); c.font = Font(name=F, size=11, bold=True, color=NAVY)
        if fmt: c.number_format = fmt
        ws.cell(i, 4, note).font = Font(name=F, size=8, italic=True, color='5F6368')
        for j in (2, 3, 4): ws.cell(i, j).border = BORDER
    return r0 + len(items) + 1

def status_count_block(ws, r0, rs, last, col='V', values=None, title='Requirement Status'):
    values = values or ['Verified', 'Testing', 'Implemented', 'Partially Implemented', 'In Progress', 'Not Started', 'Blocked', 'Superseded']
    ws.cell(r0, 6, title).font = Font(name=F, bold=True, size=11, color=NAVY)
    ws.cell(r0 + 1, 6, 'Status').font = HFONT; ws.cell(r0 + 1, 6).fill = HFILL; ws.cell(r0 + 1, 7, 'Count').font = HFONT; ws.cell(r0 + 1, 7).fill = HFILL
    for i, v in enumerate(values, r0 + 2):
        ws.cell(i, 6, v).font = BFONT; ws.cell(i, 7, "=COUNTIF('%s'!$%s$2:$%s$%d,F%d)" % (rs, col, col, last, i)).font = BFONT
        ws.cell(i, 6).border = ws.cell(i, 7).border = BORDER
    pie = PieChart(); pie.title = title
    pie.add_data(Reference(ws, min_col=7, min_row=r0 + 1, max_row=r0 + 1 + len(values)), titles_from_data=True)
    pie.set_categories(Reference(ws, min_col=6, min_row=r0 + 2, max_row=r0 + 1 + len(values)))
    pie.dataLabels = DataLabelList(); pie.dataLabels.showVal = True; style_chart(pie, axes=False); pie.width, pie.height = 13, 8
    ws.add_chart(pie, 'I%d' % r0)
    return r0 + len(values) + 2

def risks_sheet(wb, name='Risk & Issue Register'):
    ws = wb.create_sheet(name)
    cols = ['ID', 'Type', 'Title', 'Description', 'Module ID', 'Related Requirement', 'Severity', 'Likelihood', 'Status', 'Owner',
            'Action / Mitigation', 'Source', 'Raised', 'Release Blocker']
    last = table(ws, 1, cols, [[k[c] for c in cols] for k in RISKS], widths=[10, 9, 34, 46, 8, 22, 9, 10, 9, 18, 40, 26, 11, 9],
                 status_cols=(7, 9, 14), dv={7: 'Severity', 9: 'RiskStatus', 14: 'YesNo'})
    return ws, last

def tasks_sheet(wb, name='WBS Tasks'):
    ws = wb.create_sheet(name)
    cols = list(TASKS[0].keys())
    rows = []
    for t in TASKS:
        row = [t[c] for c in cols]
        row[7] = int(row[7]); row[8] = int(row[8]); row[9] = int(row[9]); rows.append(row)
    last = table(ws, 1, cols + ['Module'], [r + [MOD_NAME[r[2]]] for r in rows],
                 widths=[12, 14, 8, 60, 12, 7, 18, 9, 9, 9, 10, 34, 30, 28, 26, 30, 14, 9, 26],
                 status_cols=(5, 18), dv={5: 'TaskStatus', 6: 'Priority', 18: 'YesNo'})
    return ws, last

def save(wb, fname):
    p = os.path.join(OUT, fname); wb.save(p); return p

def tests_sheet(wb, name='Test Coverage Matrix'):
    ws = wb.create_sheet(name)
    cols = ['Test Case ID', 'Requirement ID', 'Test Type', 'Platform', 'Description', 'Expected Result', 'Actual Result', 'Test Status',
            'Evidence (Run ID)', 'Run By', 'Defect ID']
    last = table(ws, 1, cols, TESTS, widths=[14, 14, 18, 20, 40, 36, 40, 10, 12, 24, 12], status_cols=(8,), dv={8: 'TCStatus'})
    return ws, last

# ------------------------------------------------ workbook 1: Master Requirements Register
def wb_register():
    wb = Workbook()
    cover(wb, 'MASTER REQUIREMENTS REGISTER', 'Danh mục yêu cầu duy nhất (%d yêu cầu, %d hiện hành) với Requirement ID, nguồn, phiên bản, trạng thái phát triển/tích hợp/kiểm thử, bằng chứng, gap, phụ thuộc, blocker, việc tiếp theo.' % (len(REQ), len(ACTIVE)),
          [('Dashboard', 'Chỉ số tổng hợp + biểu đồ (công thức)'), ('Requirements', 'Master Requirements Register (lọc, dropdown, tô màu)'),
           ('Module Status', 'Module Status Summary (COUNTIFS)'), ('Reconciliation Log', 'Trùng lặp, mâu thuẫn, thay thế, chưa rõ'),
           ('Sources', 'Nguồn yêu cầu & phiên bản'), ('Modules', 'Danh mục Module ID'), ('Legend', 'Định nghĩa trạng thái & Definition of Done'),
           ('Version Control', 'Lịch sử phiên bản'), ('Lists', 'Danh sách giá trị cho dropdown')])
    dash = wb.create_sheet('Dashboard'); dash.sheet_view.showGridLines = False
    rs, last = req_sheet(wb)
    R = "'Requirements'!"
    items = [('Total Active Requirements', '=SUM(%sW2:W%d)' % (R, last), '0', 'Không tính Superseded'),
             ('Mandatory', '=COUNTIFS(%sI2:I%d,"Mandatory",%sW2:W%d,1)' % (R, last, R, last), '0', ''),
             ('Implemented (Dev)', '=COUNTIF(%sL2:L%d,"Implemented")' % (R, last), '0', 'Partially Implemented tính riêng'),
             ('Partially Implemented', '=COUNTIF(%sL2:L%d,"Partially Implemented")' % (R, last), '0', ''),
             ('Integrated', '=COUNTIF(%sM2:M%d,"Integrated")' % (R, last), '0', ''),
             ('Tested (Testing + Verified)', '=COUNTIF(%sN2:N%d,"Testing")+COUNTIF(%sN2:N%d,"Verified")' % (R, last, R, last), '0', 'Có test tự động đã chạy đạt'),
             ('Verified', '=COUNTIF(%sN2:N%d,"Verified")' % (R, last), '0', ''),
             ('Completed (DoD)', '=COUNTIF(%sV2:V%d,"Completed")' % (R, last), '0', 'Chưa yêu cầu nào đạt DoD'),
             ('Remaining (chưa Verified)', '=C5-C11', '0', ''),
             ('Failed', '=COUNTIF(%sN2:N%d,"Failed")' % (R, last), '0', ''),
             ('Blocked', '=COUNTIF(%sV2:V%d,"Blocked")' % (R, last), '0', 'Có blocker bên ngoài hoặc test bị chặn'),
             ('Development Completion', '=IFERROR(C7/C5,0)', '0.0%', 'Implemented / Active (không ước lượng)'),
             ('Integration Completion', '=IFERROR(C9/C5,0)', '0.0%', 'Integrated / Active'),
             ('Requirements Coverage (test)', '=IFERROR(C10/C5,0)', '0.0%', 'Tested / Active'),
             ('Verified Completion', '=IFERROR(C11/C5,0)', '0.0%', 'Verified / Active')]
    dash['B2'] = 'MASTER REQUIREMENTS – DASHBOARD'; dash['B2'].font = TFONT
    kpi_block(dash, 4, items, 'Chỉ số (công thức từ sheet Requirements)')
    status_count_block(dash, 4, 'Requirements', last)
    dash.column_dimensions['B'].width = 32; dash.column_dimensions['C'].width = 12; dash.column_dimensions['D'].width = 34
    dash.column_dimensions['F'].width = 22
    dash.cell(24, 2, CREDIT).font = Font(name=F, italic=True, size=9, color=NAVY)
    module_sheet(wb, 'Requirements', last)
    ws = wb.create_sheet('Reconciliation Log'); cols = list(RECON[0].keys())
    table(ws, 1, cols, [[x[c] for c in cols] for x in RECON], widths=[7, 12, 26, 40, 40, 50, 26, 18])
    ws = wb.create_sheet('Sources')
    src = [['MP', 'Master Prompt (topic dự án, 13 mục)', 'v1.0', 'trước 27/11/2026', 'Project topic'],
           ['ADV', 'ADVANCED 17 mục', 'v1.1', '27/11/2026', 'Project chat (memory dự án)'],
           ['SRD', 'SRD tham khảo ngân hàng nội địa (chỉ lấy ý tưởng)', 'v1.1', '27/11/2026', 'docs/08-srd-gap-analysis.md'],
           ['CR27', 'CR Calvin 27/11 (SUPER_ADMIN, TTMS = PO, gói mua sắm)', 'v1.2', '27/11/2026', 'MASTER_REQUIREMENTS.md'],
           ['CR28', 'CR Calvin 28/11 (stamp, ma trận 5 cấp › 9 dải, logo VB)', 'v1.3', '28/11/2026', 'REQUIREMENTS_MATRIX.csv R-036..038'],
           ['DIR', 'Chỉ thị điều hành liên tục', 'v1.3', '27–28/11/2026', 'HANDOVER.md'],
           ['AIC', 'CR AI Copilot', 'v1.4', '28/11/2026', 'docs/10-ai-copilot.md (nhánh AI)'],
           ['STR', 'Strategic Objectives & Enterprise Architecture (20 mục)', 'v2.0', '28/11/2026 07:18', 'Thread Gap analysis và Administration Studio'],
           ['REC', 'Master Requirements Reconciliation (19 mục)', 'v2.1', '28/11/2026 07:25', 'Thread này'],
           ['MENU', 'Master Menu Restructuring & Detailed Functional Specification (56 mục, 35 acceptance test)', 'v2.2', '28/11/2026 09:14', 'Thread Tái cấu trúc menu và module'],
           ['—', 'KHÔNG truy cập được: nguyên văn Master/Supplementary Prompt trước phiên đầu (ngoài dự án)', '—', '—', 'ISS-002']]
    table(ws, 1, ['Code', 'Source', 'Version', 'Date', 'Where'], src, widths=[8, 70, 9, 16, 46])
    ws = wb.create_sheet('Modules'); cols = list(MODS[0].keys())
    table(ws, 1, cols, [[m[c] for c in cols] for m in MODS], widths=[9, 40, 18, 52, 22])
    legend(wb)
    version_sheet(wb); lists_sheet(wb)
    return save(wb, PREFIX + 'Master_Requirements_Register.xlsx')

def legend(wb):
    ws = wb.create_sheet('Legend')
    rows = [['Not Started', 'Chưa có mã'], ['In Progress', 'Đang làm (thường ở nhánh khác)'], ['Partially Implemented', 'Có một phần, thiếu chức năng nêu ở cột Gap'],
            ['Implemented', 'Mã đã có cho phạm vi yêu cầu (chưa đủ điều kiện Verified)'], ['Integrated', 'Nối Frontend–Backend–DB và module liên quan'],
            ['Testing', 'Có test tự động chạy đạt, chưa đủ toàn bộ tiêu chí (thường thiếu E2E luồng ghi/UAT)'], ['Failed', 'Test chạy và không đạt'],
            ['Verified', 'Toàn bộ tiêu chí nghiệm thu có test chạy đạt + bằng chứng'], ['Completed', 'Đạt Definition of Done 10 điểm (REC §11) – hiện 0 yêu cầu'],
            ['Blocked', 'Vướng điều kiện bên ngoài (hạ tầng, chứng thư, tài khoản, quyết định)'], ['Deferred – Approved', 'Hoãn có phê duyệt của Calvin – hiện 0'],
            ['Superseded', 'Bị thay thế bởi yêu cầu mới hơn']]
    table(ws, 1, ['Status', 'Định nghĩa'], rows, widths=[22, 90], status_cols=(1,), freeze=False)
    dod = [['Development Complete', 'Code đủ phạm vi + unit/API test đạt'], ['Integration Complete', 'FE–BE–DB nối, module liên quan tích hợp'],
           ['Testing Complete', 'Test case bắt buộc chạy đạt (gồm E2E)'], ['Verified Complete', 'Có bằng chứng + hồi quy đạt'],
           ['Release Candidate', 'Không còn Critical/High, release checklist Must đạt trừ UAT'], ['UAT Accepted', 'Biên bản UAT ký'],
           ['Production Ready', 'Phê duyệt triển khai Production']]
    table(ws, 16, ['Level (không dùng thay thế nhau)', 'Điều kiện'], dod, widths=[30, 90], freeze=False)

# ------------------------------------------------ workbook 2: Project Master Tracker
def wb_tracker():
    wb = Workbook()
    cover(wb, 'PROJECT MASTER TRACKER', 'Bảng điều hành dự án: chỉ số REC §13, module, WBS, milestone, nền tảng, rủi ro/defect, quyết định, tài liệu, lần chạy test.',
          [('Dashboard', 'Project Management Dashboard (công thức + biểu đồ)'), ('Module Status', 'Module Status Summary'),
           ('Requirements', 'Register (bản sao từ cùng nguồn CSV)'), ('WBS Tasks', 'WBS đến Task'), ('Milestones', 'Milestone Tracker theo Phase'),
           ('Platform Readiness', 'Cross-platform Readiness'), ('Risk & Issue Register', 'Rủi ro, defect, blocker, issue'),
           ('Decisions', 'Quyết định cần Calvin'), ('Documentation', 'Documentation Readiness'), ('Test Runs', 'Lần chạy test thực tế'),
           ('Test Coverage Matrix', 'Test case theo yêu cầu'), ('Version Control', 'Lịch sử'), ('Lists', 'Dropdown')])
    dash = wb.create_sheet('Dashboard'); dash.sheet_view.showGridLines = False
    rs, last = req_sheet(wb)
    _, mt = module_sheet(wb, 'Requirements', last)
    ts, tl = tasks_sheet(wb)
    ws = wb.create_sheet('Milestones')
    hdr = ['Milestone', 'Phase', 'Exit criteria', 'Tasks', 'Tasks Done', 'Tasks Blocked', 'Effort Min', 'Effort Max', 'Status (công thức)']
    table(ws, 1, hdr, [['M%02d' % i, p['Phase'] + ' – ' + p['Name'], p['Exit criteria']] + [None] * 6 for i, p in enumerate(PHASES, 1)],
          widths=[10, 46, 60, 8, 10, 12, 10, 10, 16], status_cols=(9,), freeze=False)
    for i in range(2, 12):
        ph = "\"Phase %d\"" % (i - 1); T = "'WBS Tasks'!"
        ws.cell(i, 4, '=COUNTIF(%s$K$2:$K$%d,%s)' % (T, tl, ph)); ws.cell(i, 5, '=COUNTIFS(%s$K$2:$K$%d,%s,%s$E$2:$E$%d,"Done")' % (T, tl, ph, T, tl))
        ws.cell(i, 6, '=COUNTIFS(%s$K$2:$K$%d,%s,%s$E$2:$E$%d,"Blocked")' % (T, tl, ph, T, tl))
        ws.cell(i, 7, '=SUMIFS(%s$H$2:$H$%d,%s$K$2:$K$%d,%s)' % (T, tl, T, tl, ph)); ws.cell(i, 8, '=SUMIFS(%s$I$2:$I$%d,%s$K$2:$K$%d,%s)' % (T, tl, T, tl, ph))
        ws.cell(i, 9, '=IF(D{0}=0,"Not Started",IF(E{0}=D{0},"Completed",IF(F{0}>0,"Blocked","In Progress")))'.format(i))
        for j in range(4, 10): ws.cell(i, j).font = BFONT; ws.cell(i, j).border = BORDER
    ws = wb.create_sheet('Platform Readiness'); cols = list(PLAT[0].keys())
    table(ws, 1, cols, [[p[c] for c in cols] for p in PLAT], widths=[16, 30, 30, 26, 22, 14, 34, 30, 12, 34], status_cols=(9,))
    rk, rl = risks_sheet(wb)
    ws = wb.create_sheet('Decisions'); cols = list(DEC[0].keys())
    table(ws, 1, cols, [[d[c] for c in cols] for d in DEC], widths=[6, 44, 36, 30, 46, 16, 22, 12], status_cols=(8,), dv={8: 'DecStatus'})
    ws = wb.create_sheet('Documentation'); cols = list(DOCS[0].keys())
    dl = table(ws, 1, cols, [[d[c] for c in cols] for d in DOCS], widths=[34, 16, 50, 16], status_cols=(2,), dv={2: 'RCStatus'})
    ws = wb.create_sheet('Test Runs'); cols = list(RUNS[0].keys())
    rows = [[x[c] for c in cols] for x in RUNS]
    table(ws, 1, cols, rows, widths=[8, 11, 36, 30, 28, 12, 8, 8, 26, 40], status_cols=(6,))
    tc, tcl = tests_sheet(wb)
    R = "'Requirements'!"; RK = "'Risk & Issue Register'!"; TC = "'Test Coverage Matrix'!"; PL = "'Platform Readiness'!"; DO = "'Documentation'!"
    dash['B2'] = 'PROJECT MANAGEMENT DASHBOARD'; dash['B2'].font = TFONT
    dash['B3'] = 'Mọi chỉ số là công thức trên các sheet dữ liệu; sửa dữ liệu ở pmo/data/*.csv rồi chạy pmo/generate.py.'; dash['B3'].font = Font(name=F, size=8, italic=True)
    items = [('Total Active Requirements', '=SUM(%sW2:W%d)' % (R, last), '0', ''),
             ('Requirements Implemented', '=COUNTIF(%sL2:L%d,"Implemented")' % (R, last), '0', 'Dev = Implemented'),
             ('Requirements Integrated', '=COUNTIF(%sM2:M%d,"Integrated")' % (R, last), '0', ''),
             ('Requirements Verified', '=COUNTIF(%sN2:N%d,"Verified")' % (R, last), '0', ''),
             ('Requirements Remaining', '=C5-C8', '0', 'Active − Verified'),
             ('Requirements Failed', '=COUNTIF(%sN2:N%d,"Failed")' % (R, last), '0', ''),
             ('Requirements Blocked', '=COUNTIF(%sV2:V%d,"Blocked")' % (R, last), '0', ''),
             ('Requirements Coverage', '=IFERROR((COUNTIF(%sN2:N%d,"Testing")+COUNTIF(%sN2:N%d,"Verified"))/C5,0)' % (R, last, R, last), '0.0%', 'Yêu cầu có test chạy đạt / Active'),
             ('Development Completion', '=IFERROR(C6/C5,0)', '0.0%', 'Implemented / Active'),
             ('Integration Completion', '=IFERROR(C7/C5,0)', '0.0%', 'Integrated / Active'),
             ('Test Coverage (backend lines)', BE_LINE_COV / 100, '0.00%', 'npm run test:coverage, main, 28/11 (TR-003) – giá trị đo, nhập từ báo cáo'),
             ('Test Pass Rate', '=IFERROR(COUNTIF(%sH2:H%d,"Passed")/(COUNTIF(%sH2:H%d,"Passed")+COUNTIF(%sH2:H%d,"Failed")),0)' % (TC, tcl, TC, tcl, TC, tcl), '0.0%', 'Passed / (Passed + Failed) trong Test Coverage Matrix'),
             ('Test cases Not Run / Blocked', '=COUNTIF(%sH2:H%d,"Not Run")+COUNTIF(%sH2:H%d,"Blocked")' % (TC, tcl, TC, tcl), '0', 'Chưa chạy – không tính là Passed'),
             ('Open Defects', '=COUNTIFS(%sB2:B%d,"Defect",%sI2:I%d,"Open")' % (RK, rl, RK, rl), '0', ''),
             ('Critical/High Defects (open)', '=COUNTIFS(%sB2:B%d,"Defect",%sI2:I%d,"Open",%sG2:G%d,"Critical")+COUNTIFS(%sB2:B%d,"Defect",%sI2:I%d,"Open",%sG2:G%d,"High")' % ((RK, rl) * 6), '0', 'Còn > 0 thì không Release'),
             ('Open Blockers', '=COUNTIFS(%sB2:B%d,"Blocker",%sI2:I%d,"Open")' % (RK, rl, RK, rl), '0', ''),
             ('Platform Readiness', '=IFERROR(COUNTIF(%sI2:I5,"Ready")/4,0)' % PL, '0%', 'Windows, Web, Android, iOS sẵn sàng phát hành'),
             ('Documentation Readiness', '=IFERROR(COUNTIF(%sB2:B%d,"Passed")/COUNTA(%sA2:A%d),0)' % (DO, dl, DO, dl), '0.0%', 'Tài liệu đã cập nhật đồng bộ / tổng tài liệu'),
             ('Remaining effort (ngày công)', '=SUM(\'WBS Tasks\'!H2:H%d)&" – "&SUM(\'WBS Tasks\'!I2:I%d)' % (tl, tl), None, 'Range min–max, không phải deadline'),
             ('Overall Release Readiness', '=IF(AND(C19=0,C21=1),"Release Candidate","NOT READY")', None, 'Cần 0 Critical/High và 4 nền tảng sẵn sàng')]
    end = kpi_block(dash, 4, items, 'Chỉ số REC §13')
    status_count_block(dash, 4, 'Requirements', last)
    # defect severity chart data
    r0 = end + 2
    dash.cell(r0, 6, 'Defect/Blocker/Risk mở theo mức').font = Font(name=F, bold=True, size=11, color=NAVY)
    for j, h in enumerate(['Severity', 'Defect', 'Blocker', 'Risk'], 6):
        dash.cell(r0 + 1, j, h).font = HFONT; dash.cell(r0 + 1, j).fill = HFILL
    for i, s in enumerate(['Critical', 'High', 'Medium', 'Low'], r0 + 2):
        dash.cell(i, 6, s).font = BFONT
        for j, t in enumerate(['Defect', 'Blocker', 'Risk'], 7):
            dash.cell(i, j, '=COUNTIFS(%sB$2:B$%d,"%s",%sG$2:G$%d,$F%d,%sI$2:I$%d,"Open")' % (RK, rl, t, RK, rl, i, RK, rl)).font = BFONT
    bc = BarChart(); bc.type = 'col'; bc.grouping = 'stacked'; bc.overlap = 100; bc.title = 'Defect Severity Chart'
    bc.add_data(Reference(dash, min_col=7, max_col=9, min_row=r0 + 1, max_row=r0 + 5), titles_from_data=True)
    bc.set_categories(Reference(dash, min_col=6, min_row=r0 + 2, max_row=r0 + 5)); style_chart(bc); bc.width, bc.height = 13, 7
    dash.add_chart(bc, 'I%d' % r0)
    # test progress
    r1 = r0 + 8
    dash.cell(r1, 6, 'Testing Progress').font = Font(name=F, bold=True, size=11, color=NAVY)
    dash.cell(r1 + 1, 6, 'Status').font = HFONT; dash.cell(r1 + 1, 6).fill = HFILL; dash.cell(r1 + 1, 7, 'Test cases').font = HFONT; dash.cell(r1 + 1, 7).fill = HFILL
    for i, s in enumerate(['Passed', 'Failed', 'Not Run', 'Blocked'], r1 + 2):
        dash.cell(i, 6, s).font = BFONT; dash.cell(i, 7, '=COUNTIF(%sH$2:H$%d,F%d)' % (TC, tcl, i)).font = BFONT
    tb = BarChart(); tb.type = 'bar'; tb.title = 'Testing Progress Chart'
    tb.add_data(Reference(dash, min_col=7, min_row=r1 + 1, max_row=r1 + 5), titles_from_data=True)
    tb.set_categories(Reference(dash, min_col=6, min_row=r1 + 2, max_row=r1 + 5)); style_chart(tb); tb.width, tb.height = 13, 7
    dash.add_chart(tb, 'I%d' % r1)
    img = XLImage(os.path.join(IMG, 'gantt.png')); img.width, img.height = 720, 304; dash.add_image(img, 'B%d' % (r1 + 9))
    img = XLImage(os.path.join(IMG, 'critical_path.png')); img.width, img.height = 800, 224; dash.add_image(img, 'B%d' % (r1 + 26))
    dash.column_dimensions['B'].width = 32; dash.column_dimensions['C'].width = 16; dash.column_dimensions['D'].width = 40; dash.column_dimensions['F'].width = 20
    dash.cell(r1 + 39, 2, CREDIT).font = Font(name=F, italic=True, size=9, color=NAVY)
    version_sheet(wb); lists_sheet(wb)
    return save(wb, PREFIX + 'Project_Master_Tracker.xlsx')

# ------------------------------------------------ workbook 3: RTM
def wb_rtm():
    wb = Workbook()
    cover(wb, 'REQUIREMENTS TRACEABILITY MATRIX', 'Truy vết Requirement → Module → Task → Test Case → Bằng chứng → Defect, và ánh xạ ID cũ (R-xxx).',
          [('RTM', 'Ma trận truy vết'), ('Coverage by Module', 'Tỷ lệ yêu cầu có test case đã chạy (công thức)'),
           ('Legacy Mapping', 'R-xxx (REQUIREMENTS_MATRIX.csv cũ) → REQ-xx-nnn'), ('Version Control', 'Lịch sử'), ('Lists', 'Dropdown')])
    ws = wb.create_sheet('RTM')
    hdr = ['Requirement ID', 'Module ID', 'Module', 'Requirement', 'Source', 'Mandatory/Optional', 'Legacy RTM ID', 'Task IDs', 'Test Case IDs',
           'Development Status', 'Integration Status', 'Test Status', 'Evidence', 'Defect / Risk IDs', '# Test cases', '# Passed', 'Traceability']
    rows = []
    for r in REQ:
        rid = r['Requirement ID']
        rows.append([rid, r['Module ID'], MOD_NAME[r['Module ID']], r['Requirement'], r['Source'], r['Mandatory/Optional'], r['Legacy RTM ID'],
                     ', '.join(TASK_BY_REQ.get(rid, [])) or '—', ', '.join(TC_BY_REQ.get(rid, [])) or '—', r['Development Status'],
                     r['Integration Status'], r['Test Status'], r['Evidence'], ', '.join(DEFECTS_BY_REQ.get(rid, [])) or '—', None, None, None])
    last = table(ws, 1, hdr, rows, widths=[14, 8, 22, 44, 24, 12, 10, 18, 26, 14, 14, 12, 34, 16, 9, 9, 18], status_cols=(10, 11, 12, 17),
                 dv={10: 'Status', 11: 'Status', 12: 'TestStatus'})
    ws2 = wb.create_sheet('TC'); tl = table(ws2, 1, ['Test Case ID', 'Requirement ID', 'Test Type', 'Platform', 'Description', 'Expected', 'Actual', 'Status', 'Run', 'By', 'Defect'],
                                            TESTS, widths=[14, 14, 18, 20, 40, 36, 40, 10, 10, 22, 10], status_cols=(8,))
    for i in range(2, last + 1):
        ws.cell(i, 15, "=COUNTIF(TC!$B$2:$B$%d,A%d)" % (tl, i)).font = BFONT
        ws.cell(i, 16, "=COUNTIFS(TC!$B$2:$B$%d,A%d,TC!$H$2:$H$%d,\"Passed\")" % (tl, i, tl)).font = BFONT
        ws.cell(i, 17, '=IF(J{0}="Superseded","Superseded",IF(P{0}>0,"Covered (đã chạy)",IF(O{0}>0,"Planned (chưa chạy)","Not covered")))'.format(i)).font = BFONT
    for k, fill in [('Covered (đã chạy)', 'C6EFCE'), ('Planned (chưa chạy)', 'FFEB9C'), ('Not covered', 'FFC7CE')]:
        ws.conditional_formatting.add('Q2:Q%d' % last, CellIsRule(operator='equal', formula=['"%s"' % k], fill=PatternFill('solid', fgColor=fill)))
    ws = wb.create_sheet('Coverage by Module')
    hdr = ['Module ID', 'Module', 'Requirements', 'Covered (đã chạy)', 'Planned (chưa chạy)', 'Not covered', 'Coverage %']
    mods = [(m, n) for m, n, _ in MODROWS]
    table(ws, 1, hdr, [[m, n, None, None, None, None, None] for m, n in mods], widths=[9, 36, 13, 15, 16, 12, 11], freeze=False)
    for i in range(2, 2 + len(mods)):
        ws.cell(i, 3, "=COUNTIFS(RTM!$B$2:$B$%d,A%d,RTM!$Q$2:$Q$%d,\"<>Superseded\")" % (last, i, last))
        for j, v in zip((4, 5, 6), ('Covered (đã chạy)', 'Planned (chưa chạy)', 'Not covered')):
            ws.cell(i, j, "=COUNTIFS(RTM!$B$2:$B$%d,A%d,RTM!$Q$2:$Q$%d,\"%s\")" % (last, i, last, v))
        ws.cell(i, 7, '=IFERROR(D%d/C%d,0)' % (i, i)).number_format = '0.0%'
        for j in range(3, 8): ws.cell(i, j).font = BFONT; ws.cell(i, j).border = BORDER
    t = 2 + len(mods); ws.cell(t, 1, 'TOTAL').font = Font(name=F, bold=True, size=9)
    for j in range(3, 7):
        L_ = get_column_letter(j); ws.cell(t, j, '=SUM(%s2:%s%d)' % (L_, L_, t - 1)).font = Font(name=F, bold=True, size=9)
    ws.cell(t, 7, '=IFERROR(D%d/C%d,0)' % (t, t)).number_format = '0.0%'
    ws = wb.create_sheet('Legacy Mapping')
    lm = defaultdict(list)
    for r in REQ: lm[r['Legacy RTM ID']].append(r['Requirement ID'])
    rows = [[k, ', '.join(v), len(v)] for k, v in sorted(lm.items()) if k not in ('—', '')]
    table(ws, 1, ['Legacy ID', 'REQ IDs (mới)', 'Số REQ'], rows, widths=[12, 100, 8], freeze=False)
    ws.cell(len(rows) + 3, 1, 'R-001…R-038 main; R-039…R-044 nhánh AI (PR #2); R-045…R-079 Admin Studio (PR #3); R-080…R-133 Menu Restructuring (REQ-MN-002…055).').font = Font(name=F, italic=True, size=9)
    version_sheet(wb); lists_sheet(wb)
    return save(wb, PREFIX + 'Requirements_Traceability_Matrix.xlsx')

# ------------------------------------------------ workbook 4: Roadmap
def wb_roadmap():
    wb = Workbook()
    cover(wb, 'DEVELOPMENT ROADMAP', 'Lộ trình 10 Phase theo effort (ngày công, min–max), phụ thuộc, Critical Path, workstream song song. Tuần là tương đối theo giả định FTE – KHÔNG phải deadline.',
          [('Roadmap', 'Phase, effort, phụ thuộc, tuần tương đối (công thức)'), ('Gantt', 'Gantt theo tuần tương đối (conditional formatting)'),
           ('Critical Path', 'Task trên Critical Path'), ('Workstreams', 'Workstream song song (SUMIFS)'), ('WBS Tasks', 'WBS đầy đủ'),
           ('Milestone Tracker', 'Mốc & điều kiện ra'), ('Version Control', 'Lịch sử'), ('Lists', 'Dropdown')])
    ws = wb.create_sheet('Roadmap'); ts, tl = tasks_sheet(wb)
    ws['A1'] = 'Roadmap 10 Phase – effort tính bằng SUMIFS từ sheet WBS Tasks'; ws['A1'].font = Font(name=F, bold=True, size=12, color=NAVY)
    ws['A2'] = 'Giả định FTE mỗi phase (sửa ô vàng):'; ws['A2'].font = Font(name=F, size=9, bold=True)
    ws['D2'] = 2; ws['D2'].fill = PatternFill('solid', fgColor='FFFF00'); ws['D2'].font = Font(name=F, size=10, color='0000FF', bold=True)
    ws['E2'] = 'Người/phase (giả định để quy đổi tuần; 5 ngày công/tuần/người). Không phải cam kết nguồn lực.'; ws['E2'].font = Font(name=F, size=8, italic=True)
    hdr = ['#', 'Phase', 'Name', 'Tasks', 'Effort Min', 'Effort Max', 'Dep 1', 'Dep 2', 'Dep 3', 'Dep 4', 'Weeks Min', 'Weeks Max',
           'Start Min', 'End Min', 'Start Max', 'End Max', 'Exit criteria']
    deps = {1: [], 2: [], 3: [1], 4: [2], 5: [1], 6: [2], 7: [3, 4, 5, 6], 8: [7], 9: [7], 10: [8, 9]}
    rows = []
    for i, p in enumerate(PHASES, 1):
        d = deps[i] + [None] * (4 - len(deps[i]))
        rows.append([i, p['Phase'], p['Name'], None, None, None] + d + [None] * 6 + [p['Exit criteria']])
    table(ws, 4, hdr, rows, widths=[4, 9, 40, 7, 9, 9, 6, 6, 6, 6, 9, 9, 9, 9, 9, 9, 60], freeze=False)
    T = "'WBS Tasks'!"
    for r in range(5, 15):
        ws.cell(r, 4, '=COUNTIF(%s$K$2:$K$%d,B%d)' % (T, tl, r)); ws.cell(r, 5, '=SUMIFS(%s$H$2:$H$%d,%s$K$2:$K$%d,B%d)' % (T, tl, T, tl, r))
        ws.cell(r, 6, '=SUMIFS(%s$I$2:$I$%d,%s$K$2:$K$%d,B%d)' % (T, tl, T, tl, r))
        ws.cell(r, 11, '=MAX(1,ROUNDUP(E%d/($D$2*5),0))' % r); ws.cell(r, 12, '=MAX(1,ROUNDUP(F%d/($D$2*5),0))' % r)
        def depmax(col):
            return 'MAX(0,' + ','.join('IF(%s%d="",0,INDEX($%s$5:$%s$14,%s%d))' % (dc, r, col, col, dc, r) for dc in 'GHIJ') + ')'
        ws.cell(r, 13, '=%s+1' % depmax('N')); ws.cell(r, 14, '=M%d+K%d-1' % (r, r))
        ws.cell(r, 15, '=%s+1' % depmax('P')); ws.cell(r, 16, '=O%d+L%d-1' % (r, r))
        for j in range(4, 17): ws.cell(r, j).font = BFONT; ws.cell(r, j).border = BORDER
    ws.cell(15, 2, 'TOTAL').font = Font(name=F, bold=True, size=9)
    ws.cell(15, 4, '=SUM(D5:D14)'); ws.cell(15, 5, '=SUM(E5:E14)'); ws.cell(15, 6, '=SUM(F5:F14)')
    ws.cell(15, 14, '=MAX(N5:N14)'); ws.cell(15, 16, '=MAX(P5:P14)')
    ws.cell(16, 2, 'Tổng thời gian tương đối: phương án min tới tuần N15, max tới tuần P15 (với giả định FTE ở D2). Phase 9/10 còn phụ thuộc chứng thư, tài khoản, hạ tầng (không tính trong effort).').font = Font(name=F, size=8, italic=True)
    gw = wb.create_sheet('Gantt'); W = 60
    gw['A1'] = 'Gantt theo tuần tương đối (đậm = min, nhạt = phần thêm tới max). Tô màu bằng conditional formatting từ sheet Roadmap.'; gw['A1'].font = Font(name=F, bold=True, size=10, color=NAVY)
    gw.cell(3, 1, 'Phase').font = HFONT; gw.cell(3, 1).fill = HFILL
    for w_ in range(1, W + 1):
        c = gw.cell(3, w_ + 1, w_); c.font = Font(name=F, size=7, bold=True, color='FFFFFF'); c.fill = HFILL; c.alignment = Alignment(horizontal='center')
        gw.column_dimensions[get_column_letter(w_ + 1)].width = 3.2
    gw.column_dimensions['A'].width = 34
    for i in range(1, 11):
        r = 3 + i; gw.cell(r, 1, "=Roadmap!B%d&\" – \"&Roadmap!C%d" % (4 + i, 4 + i)).font = BFONT
        for w_ in range(1, W + 1): gw.cell(r, w_ + 1).border = BORDER
    rng = 'B4:%s13' % get_column_letter(W + 1)
    gw.conditional_formatting.add(rng, FormulaRule(formula=['AND(B$3>=INDEX(Roadmap!$M$5:$M$14,ROW()-3),B$3<=INDEX(Roadmap!$N$5:$N$14,ROW()-3))'],
                                                   fill=PatternFill('solid', fgColor=NAVY), stopIfTrue=True))
    gw.conditional_formatting.add(rng, FormulaRule(formula=['AND(B$3>=INDEX(Roadmap!$M$5:$M$14,ROW()-3),B$3<=INDEX(Roadmap!$P$5:$P$14,ROW()-3))'],
                                                   fill=PatternFill('solid', fgColor='8AB4F8')))
    img = XLImage(os.path.join(IMG, 'gantt.png')); img.width, img.height = 760, 320; gw.add_image(img, 'B16')
    ws = wb.create_sheet('Critical Path')
    cols = ['Implementation Sequence', 'Task ID', 'Related Requirement ID', 'Task Description', 'Current Status', 'Priority', 'Dependency',
            'Effort Min (ngày công)', 'Effort Max (ngày công)', 'Target Milestone', 'Blocker']
    crit = [t for t in TASKS if t['Critical Path'] == 'Yes']
    table(ws, 1, cols, [[int(t[c]) if c in ('Implementation Sequence', 'Effort Min (ngày công)', 'Effort Max (ngày công)') else t[c] for c in cols] for t in crit],
          widths=[10, 12, 14, 60, 12, 7, 22, 9, 9, 10, 34], status_cols=(5,))
    n = len(crit); ws.cell(n + 3, 7, 'Tổng').font = Font(name=F, bold=True, size=9)
    ws.cell(n + 3, 8, '=SUM(H2:H%d)' % (n + 1)); ws.cell(n + 3, 9, '=SUM(I2:I%d)' % (n + 1))
    img = XLImage(os.path.join(IMG, 'critical_path.png')); img.width, img.height = 900, 252; ws.add_image(img, 'B%d' % (n + 6))
    ws = wb.create_sheet('Workstreams')
    wss = sorted(set(t['Workstream'] for t in TASKS))
    table(ws, 1, ['Workstream', 'Tasks', 'Effort Min', 'Effort Max', 'Blocked tasks', 'Critical tasks'], [[w_, None, None, None, None, None] for w_ in wss],
          widths=[24, 8, 10, 10, 12, 12], freeze=False)
    for i in range(2, 2 + len(wss)):
        ws.cell(i, 2, '=COUNTIF(%s$Q$2:$Q$%d,A%d)' % (T, tl, i)); ws.cell(i, 3, '=SUMIFS(%s$H$2:$H$%d,%s$Q$2:$Q$%d,A%d)' % (T, tl, T, tl, i))
        ws.cell(i, 4, '=SUMIFS(%s$I$2:$I$%d,%s$Q$2:$Q$%d,A%d)' % (T, tl, T, tl, i))
        ws.cell(i, 5, '=COUNTIFS(%s$Q$2:$Q$%d,A%d,%s$E$2:$E$%d,"Blocked")' % (T, tl, i, T, tl))
        ws.cell(i, 6, '=COUNTIFS(%s$Q$2:$Q$%d,A%d,%s$R$2:$R$%d,"Yes")' % (T, tl, i, T, tl))
    ch = BarChart(); ch.type = 'bar'; ch.title = 'Effort theo workstream (ngày công)'
    ch.add_data(Reference(ws, min_col=3, max_col=4, min_row=1, max_row=1 + len(wss)), titles_from_data=True)
    ch.set_categories(Reference(ws, min_col=1, min_row=2, max_row=1 + len(wss))); style_chart(ch); ch.width, ch.height = 18, 9
    ws.add_chart(ch, 'H2')
    ws = wb.create_sheet('Milestone Tracker')
    table(ws, 1, ['Milestone', 'Phase', 'Name', 'Objective', 'Depends on', 'Exit criteria', 'Status'],
          [['M%02d' % i, p['Phase'], p['Name'], p['Objective'], p['Depends on'], p['Exit criteria'], None] for i, p in enumerate(PHASES, 1)],
          widths=[10, 9, 36, 50, 22, 50, 14], status_cols=(7,), freeze=False)
    for i in range(2, 12):
        ws.cell(i, 7, '=IF(COUNTIFS(%s$K$2:$K$%d,B%d)=0,"Not Started",IF(COUNTIFS(%s$K$2:$K$%d,B%d,%s$E$2:$E$%d,"Done")=COUNTIFS(%s$K$2:$K$%d,B%d),"Completed",IF(COUNTIFS(%s$K$2:$K$%d,B%d,%s$E$2:$E$%d,"Blocked")>0,"Blocked","In Progress")))'
                % (T, tl, i, T, tl, i, T, tl, T, tl, i, T, tl, i, T, tl)).font = BFONT
    version_sheet(wb); lists_sheet(wb)
    return save(wb, PREFIX + 'Development_Roadmap.xlsx')

# ------------------------------------------------ workbook 5: QA & Test
def wb_qa():
    wb = Workbook()
    cover(wb, 'QUALITY ASSURANCE & TEST TRACKER', 'Quality Management Plan, Test Coverage Matrix (Requirement ID ↔ Test Case ID), lần chạy test thật, coverage, defect.',
          [('QA Dashboard', 'Tổng hợp (công thức + biểu đồ)'), ('Quality Plan', 'Hoạt động QA theo REC §10'), ('Test Coverage Matrix', 'Test case theo yêu cầu'),
           ('Test Runs', 'Lần chạy thực tế'), ('Code Coverage', 'Coverage backend theo thư mục (đo 28/11)'), ('Defects', 'Defect'),
           ('Version Control', 'Lịch sử'), ('Lists', 'Dropdown')])
    dash = wb.create_sheet('QA Dashboard'); dash.sheet_view.showGridLines = False
    ws = wb.create_sheet('Quality Plan'); cols = list(QAP[0].keys())
    ql = table(ws, 1, cols, [[q[c] for c in cols] for q in QAP], widths=[8, 30, 46, 16, 40, 22], status_cols=(4,), dv={4: 'RCStatus'})
    tc, tcl = tests_sheet(wb)
    ws = wb.create_sheet('Test Runs'); cols = list(RUNS[0].keys())
    rl = table(ws, 1, cols, [[int(x[c]) if c in ('Passed', 'Total') and x[c].isdigit() else x[c] for c in cols] for x in RUNS],
               widths=[8, 11, 36, 30, 28, 14, 8, 8, 26, 40], status_cols=(6,))
    ws = wb.create_sheet('Code Coverage')
    cov = [['src/core', 100.0, 91.2], ['src/core/rbac', 94.1, 87.1], ['modules/analytics', 91.8, 72.6], ['modules/assignments', 97.7, 77.2],
           ['modules/audit', 100.0, 70.0], ['modules/auth', 100.0, 78.6], ['modules/catalogue', 83.5, 63.6], ['modules/contracts', 85.6, 63.1],
           ['modules/dashboard', 100.0, 72.7], ['modules/deliveries', 100.0, 74.4], ['modules/documents', 83.4, 70.7], ['modules/finance', 98.8, 91.1],
           ['modules/kpi', 97.1, 77.6], ['modules/master', 69.9, 66.2], ['modules/notifications', 92.8, 71.7], ['modules/plans', 95.9, 76.2],
           ['modules/pr', 94.5, 78.7], ['modules/rfq', 93.6, 74.4], ['modules/sla', 100.0, 92.5], ['modules/tasks', 94.0, 77.4],
           ['modules/ttms', 91.6, 83.3], ['modules/users', 84.0, 62.3], ['modules/vendors', 100.0, 78.7], ['src/db (seed, migrate)', 3.5, 0.3]]
    cl = table(ws, 1, ['Thư mục', 'Lines %', 'Branches %', 'Đạt mục tiêu 80% lines?'], [[a, b / 100, c / 100, None] for a, b, c in cov], widths=[28, 10, 12, 22], freeze=False)
    for i in range(2, cl + 1):
        ws.cell(i, 2).number_format = ws.cell(i, 3).number_format = '0.0%'
        ws.cell(i, 4, '=IF(B%d>=0.8,"Đạt","Chưa đạt")' % i).font = BFONT
    ws.conditional_formatting.add('D2:D%d' % cl, CellIsRule(operator='equal', formula=['"Chưa đạt"'], fill=PatternFill('solid', fgColor='FFC7CE')))
    ws.conditional_formatting.add('D2:D%d' % cl, CellIsRule(operator='equal', formula=['"Đạt"'], fill=PatternFill('solid', fgColor='C6EFCE')))
    ws.cell(cl + 2, 1, 'Nguồn: backend/coverage/coverage-summary.json, npm run test:coverage trên main cf6faf5, 28/11/2026 (TR-003). Tổng: statements 79,18%, branches 70,05%, functions 89,77%, lines 84,76%. src/db là seed/migrate (không phải logic nghiệp vụ). Chưa đo coverage Flutter.').font = Font(name=F, size=8, italic=True)
    ws = wb.create_sheet('Defects'); cols = ['ID', 'Title', 'Description', 'Module ID', 'Related Requirement', 'Severity', 'Status', 'Owner', 'Action / Mitigation', 'Release Blocker']
    dfs = [k for k in RISKS if k['Type'] == 'Defect']
    dl = table(ws, 1, cols, [[k[c] for c in cols] for k in dfs], widths=[9, 36, 44, 8, 18, 9, 9, 12, 40, 9], status_cols=(6, 7, 10), dv={6: 'Severity', 7: 'RiskStatus'})
    TC = "'Test Coverage Matrix'!"; TR = "'Test Runs'!"; QP = "'Quality Plan'!"
    dash['B2'] = 'QA DASHBOARD'; dash['B2'].font = TFONT
    items = [('Test cases (tổng)', '=COUNTA(%sA2:A%d)' % (TC, tcl), '0', 'Sinh từ Register'),
             ('Passed', '=COUNTIF(%sH2:H%d,"Passed")' % (TC, tcl), '0', ''), ('Failed', '=COUNTIF(%sH2:H%d,"Failed")' % (TC, tcl), '0', ''),
             ('Not Run', '=COUNTIF(%sH2:H%d,"Not Run")' % (TC, tcl), '0', 'Không được ghi Passed'),
             ('Blocked', '=COUNTIF(%sH2:H%d,"Blocked")' % (TC, tcl), '0', ''),
             ('Executed %', '=IFERROR((C6+C7)/C5,0)', '0.0%', '(Passed+Failed)/Total'),
             ('Pass rate (executed)', '=IFERROR(C6/(C6+C7),0)', '0.0%', ''),
             ('Backend tests (main, chạy lại 28/11)', "=INDEX(%sG2:G%d,MATCH(\"TR-001\",%sA2:A%d,0))&\"/\"&INDEX(%sH2:H%d,MATCH(\"TR-001\",%sA2:A%d,0))" % (TR, rl, TR, rl, TR, rl, TR, rl), None, 'TR-001'),
             ('Backend tests (nhánh AI, chạy lại 28/11)', "=INDEX(%sG2:G%d,MATCH(\"TR-004\",%sA2:A%d,0))&\"/\"&INDEX(%sH2:H%d,MATCH(\"TR-004\",%sA2:A%d,0))" % (TR, rl, TR, rl, TR, rl, TR, rl), None, 'TR-004'),
             ('Backend line coverage', BE_LINE_COV / 100, '0.00%', 'TR-003 (giá trị đo)'),
             ('QA activities done', '=COUNTIF(%sD2:D%d,"Passed")&"/"&COUNTA(%sA2:A%d)' % (QP, ql, QP, ql), None, 'Theo Quality Plan'),
             ('Open defects (Critical/High)', "=COUNTIFS(Defects!G2:G%d,\"Open\",Defects!F2:F%d,\"High\")+COUNTIFS(Defects!G2:G%d,\"Open\",Defects!F2:F%d,\"Critical\")" % (dl, dl, dl, dl), '0', 'Còn > 0 thì không Release')]
    kpi_block(dash, 4, items, 'Chỉ số kiểm thử')
    dash.cell(4, 6, 'Status').font = HFONT; dash.cell(4, 6).fill = HFILL; dash.cell(4, 7, 'Count').font = HFONT; dash.cell(4, 7).fill = HFILL
    for i, s in enumerate(['Passed', 'Failed', 'Not Run', 'Blocked'], 5):
        dash.cell(i, 6, s).font = BFONT; dash.cell(i, 7, '=COUNTIF(%sH$2:H$%d,F%d)' % (TC, tcl, i)).font = BFONT
    pie = PieChart(); pie.title = 'Test case status'
    pie.add_data(Reference(dash, min_col=7, min_row=4, max_row=8), titles_from_data=True); pie.set_categories(Reference(dash, min_col=6, min_row=5, max_row=8))
    pie.dataLabels = DataLabelList(); pie.dataLabels.showVal = True; style_chart(pie, axes=False); pie.width, pie.height = 12, 8
    dash.add_chart(pie, 'I4')
    dash.column_dimensions['B'].width = 36; dash.column_dimensions['C'].width = 14; dash.column_dimensions['D'].width = 34
    dash.cell(20, 2, CREDIT).font = Font(name=F, italic=True, size=9, color=NAVY)
    version_sheet(wb); lists_sheet(wb)
    return save(wb, PREFIX + 'Quality_Assurance_and_Test_Tracker.xlsx')

# ------------------------------------------------ workbook 6: Risk & Issue
def wb_risk():
    wb = Workbook()
    cover(wb, 'RISK & ISSUE REGISTER', 'Rủi ro, vấn đề, defect, blocker, phụ thuộc bên ngoài và quyết định cần Calvin.',
          [('Risk Dashboard', 'Tổng hợp + heat map (công thức)'), ('Risk & Issue Register', 'Danh sách đầy đủ'), ('Decisions', 'Quyết định cần Calvin'),
           ('Version Control', 'Lịch sử'), ('Lists', 'Dropdown')])
    dash = wb.create_sheet('Risk Dashboard'); dash.sheet_view.showGridLines = False
    rk, rl = risks_sheet(wb)
    ws = wb.create_sheet('Decisions'); cols = list(DEC[0].keys())
    table(ws, 1, cols, [[d[c] for c in cols] for d in DEC], widths=[6, 44, 36, 30, 46, 16, 22, 12], status_cols=(8,), dv={8: 'DecStatus'})
    RK = "'Risk & Issue Register'!"
    dash['B2'] = 'RISK & ISSUE DASHBOARD'; dash['B2'].font = TFONT
    types = ['Defect', 'Blocker', 'Risk', 'Issue']; sev = ['Critical', 'High', 'Medium', 'Low']
    dash.cell(4, 2, 'Đang mở theo loại × mức độ').font = Font(name=F, bold=True, size=11, color=NAVY)
    dash.cell(5, 2, 'Type').font = HFONT; dash.cell(5, 2).fill = HFILL
    for j, s in enumerate(sev + ['Total'], 3): dash.cell(5, j, s).font = HFONT; dash.cell(5, j).fill = HFILL
    for i, t in enumerate(types, 6):
        dash.cell(i, 2, t).font = BFONT
        for j, s in enumerate(sev, 3):
            dash.cell(i, j, '=COUNTIFS(%s$B$2:$B$%d,$B%d,%s$G$2:$G$%d,%s$5,%s$I$2:$I$%d,"Open")' % (RK, rl, i, RK, rl, get_column_letter(j), RK, rl)).font = BFONT
        dash.cell(i, 7, '=SUM(C%d:F%d)' % (i, i)).font = Font(name=F, bold=True, size=9)
    dash.cell(10, 2, 'Total').font = Font(name=F, bold=True, size=9)
    for j in range(3, 8): L_ = get_column_letter(j); dash.cell(10, j, '=SUM(%s6:%s9)' % (L_, L_)).font = Font(name=F, bold=True, size=9)
    dash.conditional_formatting.add('C6:F9', FormulaRule(formula=['AND(C6>0,OR(C$5="Critical",C$5="High"))'], fill=PatternFill('solid', fgColor='FFC7CE')))
    dash.cell(12, 2, 'Release blockers đang mở').font = Font(name=F, bold=True, size=10)
    dash.cell(12, 4, '=COUNTIFS(%sN2:N%d,"Yes",%sI2:I%d,"Open")' % (RK, rl, RK, rl)).font = Font(name=F, bold=True, size=11, color='C5221F')
    dash.cell(13, 2, 'Quyết định chờ Calvin').font = Font(name=F, bold=True, size=10)
    dash.cell(13, 4, '=COUNTIF(Decisions!H2:H%d,"Chờ Calvin")' % (len(DEC) + 1)).font = Font(name=F, bold=True, size=11, color=NAVY)
    dash.cell(14, 2, 'Đã đóng').font = Font(name=F, bold=True, size=10); dash.cell(14, 4, '=COUNTIF(%sI2:I%d,"Closed")' % (RK, rl)).font = BFONT
    bc = BarChart(); bc.type = 'col'; bc.grouping = 'stacked'; bc.overlap = 100; bc.title = 'Risk & Blocker Dashboard'
    bc.add_data(Reference(dash, min_col=3, max_col=6, min_row=5, max_row=9), titles_from_data=True)
    bc.set_categories(Reference(dash, min_col=2, min_row=6, max_row=9)); style_chart(bc); bc.width, bc.height = 15, 8
    dash.add_chart(bc, 'I4')
    dash.column_dimensions['B'].width = 26
    dash.cell(18, 2, CREDIT).font = Font(name=F, italic=True, size=9, color=NAVY)
    version_sheet(wb); lists_sheet(wb)
    return save(wb, PREFIX + 'Risk_and_Issue_Register.xlsx')

# ------------------------------------------------ workbook 7: Release checklist
def wb_release():
    wb = Workbook()
    cover(wb, 'FINAL RELEASE CHECKLIST', 'Điều kiện phát hành (Must/Should), Cross-platform Readiness, mức hoàn thành (Definition of Done). Quyết định GO/NO-GO bằng công thức.',
          [('Release Summary', 'GO/NO-GO (công thức)'), ('Checklist', 'Danh mục kiểm tra'), ('Platform Readiness', 'Nền tảng'),
           ('Definition of Done', 'Các mức hoàn thành'), ('Version Control', 'Lịch sử'), ('Lists', 'Dropdown')])
    sm = wb.create_sheet('Release Summary'); sm.sheet_view.showGridLines = False
    ws = wb.create_sheet('Checklist'); cols = list(RC[0].keys())
    cl = table(ws, 1, cols, [[x[c] for c in cols] for x in RC], widths=[7, 12, 56, 10, 12, 40, 22], status_cols=(5,), dv={4: None} if False else {5: 'RCStatus'})
    ws = wb.create_sheet('Platform Readiness'); cols = list(PLAT[0].keys())
    table(ws, 1, cols, [[p[c] for c in cols] for p in PLAT], widths=[16, 30, 30, 26, 22, 14, 34, 30, 12, 34], status_cols=(9,))
    legend_ws = wb.create_sheet('Definition of Done')
    dod = [['Development Complete', 'Code đủ phạm vi + unit/API test đạt'], ['Integration Complete', 'FE–BE–DB nối, module liên quan tích hợp'],
           ['Testing Complete', 'Test case bắt buộc chạy đạt (gồm E2E)'], ['Verified Complete', 'Có bằng chứng + hồi quy đạt'],
           ['Release Candidate', 'Không còn Critical/High; checklist Must đạt trừ UAT/Production'], ['UAT Accepted', 'Biên bản UAT ký'],
           ['Production Ready', 'Phê duyệt triển khai Production']]
    table(legend_ws, 1, ['Level', 'Điều kiện (REC §11)'], dod, widths=[26, 90], freeze=False)
    C = 'Checklist!'
    sm['B2'] = 'RELEASE SUMMARY'; sm['B2'].font = TFONT
    items = [('Must items', '=COUNTIF(%sD2:D%d,"Must")' % (C, cl), '0', ''),
             ('Must Passed', '=COUNTIFS(%sD2:D%d,"Must",%sE2:E%d,"Passed")' % (C, cl, C, cl), '0', ''),
             ('Must Failed', '=COUNTIFS(%sD2:D%d,"Must",%sE2:E%d,"Failed")' % (C, cl, C, cl), '0', ''),
             ('Must Blocked', '=COUNTIFS(%sD2:D%d,"Must",%sE2:E%d,"Blocked")' % (C, cl, C, cl), '0', ''),
             ('Must Not Started / In Progress', '=COUNTIFS(%sD2:D%d,"Must",%sE2:E%d,"Not Started")+COUNTIFS(%sD2:D%d,"Must",%sE2:E%d,"In Progress")' % (C, cl, C, cl, C, cl, C, cl), '0', ''),
             ('Release Readiness (Must Passed %)', '=IFERROR(C6/C5,0)', '0.0%', ''),
             ('Platforms Ready', "=COUNTIF('Platform Readiness'!I2:I5,\"Ready\")&\"/4\"", None, 'Windows, Web, Android, iOS'),
             ('RELEASE DECISION', '=IF(C6=C5,"GO","NO-GO")', None, 'GO chỉ khi mọi mục Must Passed (gồm 0 Critical/High)')]
    kpi_block(sm, 4, items, 'Gate phát hành')
    sm.conditional_formatting.add('C13', CellIsRule(operator='equal', formula=['"NO-GO"'], fill=PatternFill('solid', fgColor='FF9999')))
    sm.conditional_formatting.add('C13', CellIsRule(operator='equal', formula=['"GO"'], fill=PatternFill('solid', fgColor='C6EFCE')))
    sm.column_dimensions['B'].width = 34; sm.column_dimensions['C'].width = 14; sm.column_dimensions['D'].width = 46
    sm.cell(16, 2, CREDIT).font = Font(name=F, italic=True, size=9, color=NAVY)
    version_sheet(wb); lists_sheet(wb)
    return save(wb, PREFIX + 'Final_Release_Checklist.xlsx')

# ================================================================ Word
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

def shade(cell, hexcolor):
    tcPr = cell._tc.get_or_add_tcPr(); s = OxmlElement('w:shd')
    s.set(qn('w:val'), 'clear'); s.set(qn('w:color'), 'auto'); s.set(qn('w:fill'), hexcolor); tcPr.append(s)

def add_field(par, instr):
    r = par.add_run(); f1 = OxmlElement('w:fldChar'); f1.set(qn('w:fldCharType'), 'begin'); r._r.append(f1)
    r2 = par.add_run(); it = OxmlElement('w:instrText'); it.set(qn('xml:space'), 'preserve'); it.text = instr; r2._r.append(it)
    r3 = par.add_run(); f2 = OxmlElement('w:fldChar'); f2.set(qn('w:fldCharType'), 'end'); r3._r.append(f2)

class Doc:
    def __init__(self, title, subtitle):
        d = self.d = Document()
        st = d.styles['Normal']; st.font.name = 'Arial'; st.font.size = Pt(10)
        st.element.rPr.rFonts.set(qn('w:eastAsia'), 'Arial')
        for s in ('Heading 1', 'Heading 2', 'Heading 3'):
            d.styles[s].font.name = 'Arial'; d.styles[s].font.color.rgb = RGBColor.from_string(NAVY)
        sec = d.sections[0]; sec.left_margin = sec.right_margin = Cm(2); sec.top_margin = Cm(2); sec.bottom_margin = Cm(1.8)
        hp = sec.header.paragraphs[0]; hp.add_run().add_picture(os.path.join(IMG, 'logo.png'), width=Cm(3.6))
        hp.add_run('    ' + title).font.size = Pt(8)
        fp = sec.footer.paragraphs[0]; fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
        fr = fp.add_run('VIETBANK PROCUREMENT 360 · %s · Nội bộ – Confidential · Trang ' % CREDIT); fr.font.size = Pt(8)
        add_field(fp, 'PAGE')
        self.title = title; self.heads = []
        p = d.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER; p.add_run().add_picture(os.path.join(IMG, 'logo.png'), width=Cm(9))
        p = d.add_paragraph('Logo chữ VB tạm thời (DECISION_LOG D-13)'); p.alignment = WD_ALIGN_PARAGRAPH.CENTER; p.runs[0].font.size = Pt(8); p.runs[0].italic = True
        for txt, sz, col in (('VIETBANK PROCUREMENT 360', 22, NAVY), (title, 16, NAVY), (subtitle, 11, '5F6368')):
            p = d.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER; r = p.add_run(txt); r.bold = sz > 12; r.font.size = Pt(sz); r.font.color.rgb = RGBColor.from_string(col)
        self.kv([('Phiên bản', VERSION), ('Ngày dữ liệu', REPORT_DATE), ('Nguồn dữ liệu', 'pmo/data/*.csv – sinh tự động bởi pmo/generate.py'),
                 ('Repository', 'github.com/calvintrantx/vietbank-procurement-360 (main 836250d tại thời điểm rà soát)'),
                 ('Phân loại', 'Nội bộ – Confidential')])
        p = d.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER; r = p.add_run(CREDIT); r.bold = True; r.italic = True; r.font.color.rgb = RGBColor.from_string(NAVY)
        d.add_page_break()
        self.toc_par = None
    def kv(self, pairs):
        t = self.d.add_table(rows=0, cols=2); t.style = 'Table Grid'; t.alignment = WD_TABLE_ALIGNMENT.CENTER
        for k, v in pairs:
            c = t.add_row().cells; c[0].text = k; c[1].text = str(v); shade(c[0], 'DDEBF7')
            for cc in c:
                for pp in cc.paragraphs:
                    for rr in pp.runs: rr.font.size = Pt(9)
            c[0].paragraphs[0].runs[0].bold = True
        self.d.add_paragraph()
    def version_control(self):
        self.h('Version Control', 1)
        self.table(['Version', 'Date', 'Author', 'Change'], [[v['Version'], v['Date'], v['Author'], v['Change']] for v in VERS], [1.6, 2.2, 3.5, 9.7])
    def toc(self, heads):
        self.d.add_heading('Mục lục', 1)
        for lvl, txt in heads:
            p = self.d.add_paragraph(('    ' * (lvl - 1)) + txt); p.paragraph_format.space_after = Pt(1)
            p.runs[0].font.size = Pt(10 if lvl == 1 else 9)
        p = self.d.add_paragraph('(Mục lục tĩnh sinh cùng tài liệu. Trong Word có thể chèn thêm References › Table of Contents nếu cần số trang.)')
        p.runs[0].font.size = Pt(7); p.runs[0].italic = True
        self.d.add_page_break()
    def h(self, txt, lvl=1): self.d.add_heading(txt, lvl)
    def p(self, txt, bold=False, size=10, italic=False):
        par = self.d.add_paragraph(); r = par.add_run(txt); r.bold = bold; r.italic = italic; r.font.size = Pt(size); return par
    def bullets(self, items):
        for it in items:
            par = self.d.add_paragraph(style='List Bullet'); par.add_run(it).font.size = Pt(9.5)
    def img(self, path, w=16.5, caption=None):
        self.d.add_picture(path, width=Cm(w))
        if caption:
            par = self.d.add_paragraph(caption); par.alignment = WD_ALIGN_PARAGRAPH.CENTER; par.runs[0].font.size = Pt(8); par.runs[0].italic = True
    def table(self, hdr, rows, widths=None, status_col=None, size=8):
        t = self.d.add_table(rows=1, cols=len(hdr)); t.style = 'Table Grid'
        for j, h_ in enumerate(hdr):
            c = t.rows[0].cells[j]; c.text = h_; shade(c, NAVY)
            r = c.paragraphs[0].runs[0]; r.bold = True; r.font.size = Pt(size); r.font.color.rgb = RGBColor(255, 255, 255)
        for row in rows:
            cells = t.add_row().cells
            for j, v in enumerate(row):
                cells[j].text = str(v)
                for pp in cells[j].paragraphs:
                    for rr in pp.runs: rr.font.size = Pt(size)
                if status_col is not None and j in (status_col if isinstance(status_col, (list, tuple)) else [status_col]):
                    fill = STATUS_FILL.get(str(v))
                    if fill: shade(cells[j], fill)
        if widths:
            t.autofit = False
            for j, wd in enumerate(widths): t.columns[j].width = Cm(wd)
            for row in t.rows:
                for j, wd in enumerate(widths): row.cells[j].width = Cm(wd)
        self.d.add_paragraph()
        return t
    def save(self, name):
        p = os.path.join(OUT, name); self.d.save(p); return p

def mod_table(doc):
    rows = []
    for m, n, c in MODROWS:
        rows.append([m, n, c['total'], c['impl'], c['partial'], c['integ'], c['tested'], c['verified'], c['remaining'], c['failed'], c['blocked'],
                     '%.0f%%' % pct(c['impl'], c['total']), '%.0f%%' % pct(c['integ'], c['total']), '%.0f%%' % pct(c['tested'], c['total']),
                     '%.0f%%' % pct(c['verified'], c['total'])])
    t = TOT
    rows.append(['TOTAL', 'Toàn dự án', t['total'], t['impl'], t['partial'], t['integ'], t['tested'], t['verified'], t['remaining'], t['failed'], t['blocked'],
                 '%.1f%%' % pct(t['impl'], t['total']), '%.1f%%' % pct(t['integ'], t['total']), '%.1f%%' % pct(t['tested'], t['total']),
                 '%.1f%%' % pct(t['verified'], t['total'])])
    doc.table(['ID', 'Module', 'Total', 'Impl', 'Partial', 'Integ', 'Tested', 'Verif', 'Remain', 'Failed', 'Blocked', 'Dev%', 'Int%', 'Test%', 'Verified%'],
              rows, [1.0, 3.6, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 1.0, 0.9, 1.0, 1.0, 1.0, 1.0, 1.2], size=7)

def docx_status():
    heads = [(1, 'A. Executive Summary'), (1, 'B. Tổng số yêu cầu hiện hành'), (1, 'C. Module và chức năng'), (1, 'D. Yêu cầu đã Verified'),
             (1, 'E. Yêu cầu đang triển khai'), (1, 'F. Yêu cầu chưa triển khai'), (1, 'G. Triển khai chưa đúng / chưa đầy đủ'),
             (1, 'H. Công việc bị gián đoạn'), (1, 'I. Vấn đề Architecture, Security, Quality'), (1, 'J. Gap Analysis'),
             (1, 'K. Updated Development Roadmap'), (1, 'L. Critical Path'), (1, 'M. Công việc tiếp theo'), (1, 'N. Quyết định cần Calvin xác nhận'),
             (1, 'O. External Dependencies & Blockers'), (1, 'P. Cross-platform Readiness'), (1, 'Q. Final Delivery Readiness'),
             (1, 'Phụ lục: Phương pháp, nguồn, Quality Management Plan'), (1, 'Version Control')]
    doc = Doc('PROJECT STATUS & EXECUTION PLAN', 'Master Requirements Reconciliation · Project Status · Execution Plan')
    doc.toc(heads)
    a = TOT
    doc.h('A. Executive Summary')
    doc.p('Kết luận: dự án ở mức Development In Progress, chưa phải Release Candidate. Phần lõi nghiệp vụ đã có mã và test tự động chạy đạt, '
          'nhưng phần lớn yêu cầu chưa đủ điều kiện Verified vì thiếu kiểm thử luồng ghi trên trình duyệt, UAT và các điều kiện hạ tầng.', bold=True)
    doc.bullets([
        '%d yêu cầu trong Register (%d hiện hành, 1 Superseded), %d module.' % (len(REQ), len(ACTIVE), len(MODROWS)),
        'Development Completion %.1f%% (Implemented), Integration %.1f%%, có test chạy đạt %.1f%%, Verified %.1f%% (%d yêu cầu), Completed 0%%.' %
        (pct(a['impl'], a['total']), pct(a['integ'], a['total']), pct(a['tested'], a['total']), pct(a['verified'], a['total']), a['verified']),
        'Kiểm thử do rà soát này chạy lại ngày 28/11: backend main a7ea199 (sau merge PR #3, #4, #5) 308/308 đạt, tsc sạch; trước đó main 836250d 232/232, line coverage 84,76% (đo trên cf6faf5; branches 70,05%); nhánh AI 262/262 đạt; nhánh Admin Studio (PR #3) 263/263 đạt; npm audit production 0 lỗ hổng. Flutter không chạy lại được (không có SDK), dùng kết quả CI xanh.',
        'Lỗi mở: %d defect (%d mức High), %d blocker bên ngoài. Release bị chặn bởi DEF-002 và các blocker hạ tầng/chứng thư (DEF-001 đã sửa trên main 9b5c86d).' % (len(open_def), len(ch_def), sum(1 for k in RISKS if k['Type'] == 'Blocker' and k['Status'] == 'Open')),
        'Nền tảng: Windows đã build và cài/đăng nhập được (bản v0.2, chưa ký); Android đã build APK, chưa thử trên điện thoại; Web build được, chưa có HTTPS/máy chủ thật; iOS chưa build.',
        'Effort còn lại ước tính %d–%d ngày công (range theo task, không phải deadline).' % (EFF_MIN, EFF_MAX),
        'Yêu cầu chiến lược mới (Low-code, Workflow Builder, Microservices, Integration Hub) gần như chưa có mã trên main; PR #3 (Admin Studio, đã merge main 28/11) có backend lõi Configuration Governance, Custom Fields, Formula, Automation, Workflow (định nghĩa + mô phỏng).',
        'Đặc tả Menu Restructuring (Calvin 28/11 09:14) thêm 55 yêu cầu REQ-MN-001…055 và 35 acceptance test AT-MN-01…35: 8 menu đầu theo thứ tự bắt buộc, Budget/Plan/Line Item, Excel import, PR con, RFx độc lập, tách TTMS và PO, Gói mua sắm như đối tượng tổng hợp, Contract renewal, Payment forecast, Vendor 360, Financial Calculation Dictionary. Chưa có yêu cầu nào Verified; thread Tái cấu trúc menu đang triển khai.'])
    doc.img(os.path.join(IMG, 'status.png'), 15.5, 'Hình 1. Trạng thái tổng hợp (nguồn requirements.csv)')
    doc.h('B. Tổng số yêu cầu hiện hành')
    c_grp = Counter(r['Requirement Group'] for r in ACTIVE)
    doc.table(['Nhóm', 'Số yêu cầu', 'Verified', 'Testing', 'Not Started', 'Blocked'],
              [[g, n, sum(1 for r in ACTIVE if r['Requirement Group'] == g and r['Overall Status'] == 'Verified'),
                sum(1 for r in ACTIVE if r['Requirement Group'] == g and r['Overall Status'] == 'Testing'),
                sum(1 for r in ACTIVE if r['Requirement Group'] == g and r['Overall Status'] == 'Not Started'),
                sum(1 for r in ACTIVE if r['Requirement Group'] == g and r['Overall Status'] == 'Blocked')] for g, n in sorted(c_grp.items())],
              [6, 2.2, 2, 2, 2.2, 2])
    doc.p('Đối chiếu nguồn: %d mục trong Reconciliation Log (trùng lặp, mâu thuẫn, thay thế, chưa rõ). Không yêu cầu bắt buộc nào bị hạ thành Optional; 5 mục Optional là những mục mà nguyên văn ghi "nếu phù hợp/được phê duyệt/theo nhu cầu".' % len(RECON), size=9)
    doc.table(['ID', 'Loại', 'Chủ đề', 'Giải quyết', 'Cần Calvin'], [[x['ID'], x['Type'], x['Topic'], x['Resolution (effective)'], x['Needs Calvin']] for x in RECON],
              [1.2, 2, 3.5, 8, 2.3])
    doc.h('C. Module và chức năng')
    doc.p('Module Status Summary (tính từ dữ liệu, không ước lượng). Tested = có test tự động đã chạy đạt cho ít nhất một phần; Verified = đủ tiêu chí có bằng chứng.', size=9)
    mod_table(doc)
    doc.img(os.path.join(IMG, 'modules.png'), 16.5, 'Hình 2. Mức kiểm thử theo module')
    f = FACTS
    doc.p('Dữ kiện mã nguồn (quét tự động từ repo): %d migration, %d bảng, %d vai trò, %d endpoint API trong %d module, %d màn hình Flutter, %d file test backend.' %
          (len(f['migrations']), len(f['tables']), f['roles'], sum(f['endpoints'].values()), len(f['endpoints']), len(f['screens']), len(f['be_tests'])), size=9)
    def lst(filter_, cols=('Requirement ID', 'Module ID', 'Requirement', 'Evidence')):
        return [[r[c] for c in cols] for r in ACTIVE if filter_(r)]
    doc.h('D. Yêu cầu đã Verified')
    doc.table(['ID', 'Module', 'Yêu cầu', 'Bằng chứng'], lst(lambda r: r['Overall Status'] == 'Verified'), [2.4, 1.2, 7, 6.4])
    doc.h('E. Yêu cầu đang triển khai')
    doc.p('Gồm Testing (có test chạy đạt, chưa đủ tiêu chí), Implemented/Partially Implemented chưa có test đầy đủ, và In Progress ở nhánh khác. Danh sách đầy đủ trong Register; dưới đây là In Progress và Implemented-chưa-test:', size=9)
    doc.table(['ID', 'Module', 'Yêu cầu', 'Gap'], lst(lambda r: r['Overall Status'] in ('In Progress', 'Implemented'), ('Requirement ID', 'Module ID', 'Requirement', 'Gap')), [2.4, 1.2, 7, 6.4])
    doc.p('Số yêu cầu ở trạng thái Testing: %d (xem Register, cột Overall Status).' % OVERALL.get('Testing', 0), size=9)
    doc.h('F. Yêu cầu chưa triển khai')
    doc.table(['ID', 'Module', 'Yêu cầu', 'Phase'], lst(lambda r: r['Overall Status'] == 'Not Started', ('Requirement ID', 'Module ID', 'Requirement', 'Target Milestone')), [2.4, 1.2, 10, 3.4])
    doc.h('G. Triển khai chưa đúng hoặc chưa đầy đủ')
    doc.table(['ID', 'Module', 'Yêu cầu', 'Còn thiếu'], lst(lambda r: r['Development Status'] == 'Partially Implemented', ('Requirement ID', 'Module ID', 'Requirement', 'Gap')), [2.4, 1.2, 7, 6.4])
    doc.p('Defect (sai so với quy tắc nghiệp vụ / kỹ thuật):', bold=True, size=9)
    doc.table(['ID', 'Mức', 'Tiêu đề', 'Trạng thái', 'Hành động'], [[k['ID'], k['Severity'], k['Title'], k['Status'], k['Action / Mitigation']] for k in RISKS if k['Type'] == 'Defect'],
              [1.6, 1.4, 6, 1.6, 6.4], status_col=[1, 3])
    doc.h('H. Công việc bị gián đoạn')
    doc.bullets(['Bộ cài Windows: bản build mới nhất (Setup-20261128T054041) đã tạo nhưng chưa cài thử và chưa chạy máy chủ bản mới; thread build dừng do hết hạn mức, mất kết nối máy Calvin lúc 07:06 UTC.',
                 'Android: APK 0.2.0 đã build, chưa thử trên điện thoại.',
                 'PR #1 (bộ cài) và PR #2 (AI Copilot) đã merge 28/11.',
                 'PR #3 (Admin Studio) merge 024d4e0, PR #4 (PMO) ef860d2, PR #5 (Menu MN-1) a7ea199; main 308/308.',
                 'Menu: MN-1 đã merge (PR #5); MN-2 trên nhánh feature/menu-mn2-budget.',
                 'Từ HANDOVER: chặn thanh toán khi chưa nghiệm thu; ma trận cấu hình cho TTMS; phiếu trình ký TTMS/HĐ; UI cấp quyền hồ sơ; UI quản trị thông báo; test trình duyệt luồng ghi; backup/restore; ClamAV thật.',
                 'Câu hỏi treo từ 27/11: tài khoản demo SUPER_ADMIN; MFA bắt buộc cho SUPER_ADMIN (dashboard theo gói đã bao hàm trong đặc tả Menu).'])
    doc.h('I. Vấn đề Architecture, Security và Quality')
    doc.table(['ID', 'Loại', 'Mức', 'Vấn đề', 'Hành động'], [[k['ID'], k['Type'], k['Severity'], k['Title'], k['Action / Mitigation']] for k in RISKS
                                                        if k['Type'] in ('Risk',) and k['Status'] == 'Open'], [1.6, 1.3, 1.4, 6, 6.7], status_col=2)
    doc.h('J. Gap Analysis')
    doc.p('Bảng dưới đây là các gap ưu tiên P0/P1 chưa Verified. Bảng đầy đủ: Register (cột Gap, Dependency, Blocker, Next Action). Ảnh hưởng của yêu cầu chiến lược mới đến Architecture/DB/API/Business Logic/UI/Security/Deployment tóm tắt ngay sau.', size=9)
    gp = [r for r in ACTIVE if r['Priority'] in ('P0', 'P1') and r['Overall Status'] not in ('Verified',) and r['Gap'] not in ('—', '')]
    doc.table(['ID', 'Ưu tiên', 'Yêu cầu', 'Hiện trạng', 'Gap', 'Đề xuất'], [[r['Requirement ID'], r['Priority'], r['Requirement'][:90], r['Current Implementation'][:70], r['Gap'], r['Next Action'][:90]] for r in gp],
              [2.1, 1.1, 4.2, 3.4, 3.2, 3.0], size=7)
    impact = [['Microservices', 'Tách dần theo strangler; thêm outbox/event bus, gateway', 'Không đổi lớn; mỗi service sở hữu schema riêng khi tách', 'Versioning API, service auth', 'Giữ nguyên', 'Không', 'Service auth, zero trust', 'Nhiều container, observability'],
              ['Low-code / Workflow Builder', 'Engine workflow + config repository', 'Bảng định nghĩa quy trình, phiên bản, ghim phiên bản cho hồ sơ', 'API cấu hình + publish', 'Thay workflow.ts code cứng', 'Studio, designer kéo-thả', 'SoD cấu hình 3 vai trò', 'Environment promotion'],
              ['Dynamic Roles/Attributes', 'Permission động', 'field_definitions, custom values jsonb, role/permission tables', 'Trả trường động theo quyền', 'Validation động', 'Form/field động', 'Field-level security', '—'],
              ['Real-time Automation', 'Automation engine + job runner phân tán', 'outbox_events, job_runs', 'API quy tắc', 'Không tự duyệt', 'Automation Studio', 'Audit quy tắc', 'Worker riêng'],
              ['AI Copilot / AI Studio', 'Service AI tách được', 'Bảng AI (migration 030 nhánh AI)', '/api/v1/ai', 'Chỉ đọc', 'Copilot panel', 'DLP, phân loại', 'Provider on-prem'],
              ['CRM / Open Ecosystem', 'Integration Hub', 'connector, mapping, sync log', 'Webhook, event subscription', 'System of Record', 'Integration Studio', 'Secret/credential vault', 'Kết nối mạng nội bộ'],
              ['On-prem / Private Cloud', 'Cấu hình theo môi trường', 'Backup, replica', '—', '—', '—', 'TLS, mã hoá', 'VM/K8s, DR'],
              ['Cross-platform', '—', '—', '—', '—', 'Kiểm thử từng nền tảng', 'Secure storage token', 'Ký số bộ cài']]
    doc.table(['Yêu cầu mới', 'Architecture', 'Database', 'API', 'Business Logic', 'UI/UX', 'Security', 'Deployment'], impact, [2.4, 2.4, 2.6, 1.9, 1.9, 1.9, 1.9, 2.0], size=6.5)
    doc.h('K. Updated Development Roadmap')
    doc.p('Effort tính bằng tổng range của task trong WBS; tuần tương đối quy đổi với giả định 2 FTE/phase (chỉnh được trong file Roadmap). Không đưa ra ngày hoàn thành vì chưa có nguồn lực và hạ tầng xác định.', size=9)
    doc.table(['Phase', 'Tên', 'Tasks', 'Effort (ngày công)', 'Phụ thuộc', 'Tuần (min–max)', 'Điều kiện ra'],
              [['Phase %d' % i, PHASES[i - 1]['Name'], SCHED[i]['n'], '%d–%d' % (SCHED[i]['lo'], SCHED[i]['hi']),
                ', '.join('P%d' % d for d in SCHED[i]['deps']) or '—', '%d–%d → %d–%d' % (SCHED[i]['smin'], SCHED[i]['emin'], SCHED[i]['smax'], SCHED[i]['emax']),
                PHASES[i - 1]['Exit criteria']] for i in range(1, 11)], [1.4, 3.6, 1.1, 1.9, 1.6, 2.4, 5])
    doc.img(os.path.join(IMG, 'gantt.png'), 16.5, 'Hình 3. Gantt theo effort (tuần tương đối)')
    doc.h('L. Critical Path')
    doc.img(os.path.join(IMG, 'critical_path.png'), 17, 'Hình 4. Critical Path')
    crit = [t for t in TASKS if t['Critical Path'] == 'Yes']
    doc.table(['Task', 'REQ', 'Mô tả', 'Trạng thái', 'Effort', 'Phase'], [[t['Task ID'], t['Related Requirement ID'], t['Task Description'][:110], t['Current Status'],
                                                                         '%s–%s' % (t['Effort Min (ngày công)'], t['Effort Max (ngày công)']), t['Target Milestone']] for t in crit],
              [1.8, 2.2, 7.6, 1.8, 1.4, 1.6], status_col=3, size=7)
    doc.p('Song song (không chặn lõi): Low-code Platform, AI, Integration, UX nâng cao. Quick wins: DEF-001 (đã sửa 28/11), phiếu trình ký TTMS/HĐ, UI cấp quyền hồ sơ, xuất XLSX, dashboard theo Loại gói.', size=9)
    doc.h('M. Công việc sẽ thực hiện tiếp theo')
    nxt = [t for t in TASKS if t['Target Milestone'] in ('Phase 1', 'Phase 2') and t['Current Status'] != 'Blocked'][:20]
    doc.table(['Seq', 'Task', 'Mô tả', 'Effort'], [[t['Implementation Sequence'], t['Task ID'], t['Task Description'][:130], '%s–%s' % (t['Effort Min (ngày công)'], t['Effort Max (ngày công)'])] for t in nxt],
              [1.1, 1.9, 12, 1.6], size=7.5)
    doc.h('N. Quyết định cần Calvin xác nhận')
    doc.table(['ID', 'Câu hỏi', 'Đề xuất', 'Loại'], [[d['ID'], d['Question'], d['Recommendation'], d['Category']] for d in DEC], [1.1, 6.5, 7, 2.4])
    doc.h('O. External Dependencies & Blockers')
    doc.table(['ID', 'Mức', 'Blocker', 'Ảnh hưởng', 'Cần'], [[k['ID'], k['Severity'], k['Title'], k['Description'], k['Action / Mitigation']] for k in RISKS if k['Type'] == 'Blocker'],
              [1.5, 1.4, 4.2, 5, 4.9], status_col=1)
    doc.h('P. Cross-platform Readiness')
    doc.table(['Nền tảng', 'Build', 'Cài đặt', 'Chức năng', 'Bảo mật', 'Hiệu năng', 'Blocker', 'Sẵn sàng'],
              [[p['Platform'], p['Build Status'], p['Installation Status'], p['Functional Test'], p['Security Test'], p['Performance Test'], p['Blocker'], p['Release Readiness']] for p in PLAT],
              [1.8, 2.6, 2.6, 2.2, 2, 1.4, 2.6, 1.6], status_col=7, size=7)
    doc.h('Q. Final Delivery Readiness')
    passed = sum(1 for x in MUST if x['Status'] == 'Passed')
    doc.p('Quyết định phát hành: NO-GO. Mục Must đạt %d/%d. Lý do chính: còn %d defect High mở, chưa E2E luồng ghi, chưa pentest/tải/backup, chưa có máy chủ, chứng thư, keystore, tài khoản Apple, chưa UAT.' % (passed, len(MUST), len(ch_def)), bold=True)
    doc.table(['ID', 'Hạng mục', 'Gate', 'Trạng thái', 'Bằng chứng'], [[x['ID'], x['Check item'], x['Gate (Must/Should)'], x['Status'], x['Evidence']] for x in RC],
              [1.3, 7.5, 1.4, 2.0, 4.8], status_col=3, size=7.5)
    doc.h('Phụ lục: Phương pháp, nguồn và Quality Management Plan')
    doc.bullets(['Đã đọc: CLAUDE.md, MASTER_REQUIREMENTS.md, REQUIREMENTS_MATRIX.csv, PROJECT_STATUS.md, HANDOVER.md, ISSUE_REGISTER.md, TEST_REPORT.md, DEVELOPMENT_BACKLOG.md, docs/01–09, memory dự án, tin nhắn của Calvin trong các thread.',
                 'Đã kiểm tra mã: main cf6faf5 rồi 836250d, feature/ai-copilot 7998a3b, build/windows-installer-verified 6a8f06e, feature/admin-studio 43be887 (diff so với main); quét route, migration, màn hình, test.',
                 'Đã chạy lại: backend test + typecheck + coverage (main), backend test + typecheck (nhánh AI, nhánh Admin Studio), npm audit production. Không chạy lại: Flutter, E2E Playwright, Docker, bộ cài (ghi rõ nguồn trong Test Runs).',
                 'Không truy cập được: nguyên văn Master/Supplementary Prompt trước phiên đầu; máy Windows của Calvin (thread build đã offline); nhánh feature/menu-restructure (chưa đẩy lúc rà soát).',
                 'Quy tắc trạng thái: không đánh Verified/Completed khi chưa có test chạy đạt và bằng chứng; Completed chỉ khi đạt DoD 10 điểm (hiện 0).'])
    doc.table(['ID', 'Hoạt động QA', 'Phạm vi', 'Trạng thái', 'Bằng chứng / kế hoạch'], [[q['ID'], q['Activity'], q['Scope'], q['Status'], q['Evidence / Plan']] for q in QAP],
              [1.2, 3.6, 5, 2, 5.2], status_col=3, size=7.5)
    doc.version_control()
    doc.p(CREDIT, bold=True, italic=True)
    return doc.save(PREFIX + 'Project_Status_and_Execution_Plan.docx')

def docx_spec():
    heads = [(1, '1. Giới thiệu, mục đích, phạm vi'), (1, '2. Định hướng chiến lược'), (1, '3. Người dùng, vai trò và phân quyền'),
             (1, '4. Kiến trúc hiện tại (đã kiểm chứng)'), (1, '5. Kiến trúc doanh nghiệp mục tiêu'), (2, '5.1 Microservices Architecture'),
             (2, '5.2 Low-code/No-code Platform'), (2, '5.3 Visual Workflow Builder'), (2, '5.4 Dynamic Data Model'), (2, '5.5 Real-time Automation'),
             (2, '5.6 AI Platform'), (2, '5.7 Open Ecosystem & CRM Integration'), (2, '5.8 On-premise / Private Cloud Deployment'),
             (1, '6. Yêu cầu chức năng theo module'), (1, '7. Yêu cầu phi chức năng (NFR)'), (1, '8. Kiến trúc bảo mật'), (1, '9. Mô hình dữ liệu'),
             (1, '10. API'), (1, '11. Administration Studio Catalogue'), (1, '12. Configuration Governance Matrix'), (1, '13. Architecture Decision Records'),
             (1, '14. Tiêu chí nghiệm thu và kết quả kiểm thử'), (1, '15. Cross-platform & triển khai'), (1, '16. Vấn đề mở'), (1, 'Version Control')]
    doc = Doc('MASTER SOFTWARE DESCRIPTION & SYSTEM SPECIFICATION', 'Đặc tả hệ thống – bản cập nhật theo Strategic Objectives (v2.0) và Reconciliation (v2.1)')
    doc.toc(heads)
    doc.h('1. Giới thiệu, mục đích, phạm vi')
    doc.p('VIETBANK PROCUREMENT 360 là nền tảng quản trị Phòng Mua sắm Vietbank: kế hoạch ngân sách, PR/TTNS, RFQ/báo giá, TTMS/PO, phê duyệt nội bộ và HĐQLMS, hợp đồng, nghiệm thu, thanh toán, nhà cung cấp, công việc, KPI/SLA, báo cáo, tài liệu bảo mật, AI tuỳ chọn. Nền tảng chạy trên Windows, Web, Android, iOS với backend tập trung on-premise/private cloud.')
    doc.p('Tài liệu phân biệt rõ: ĐÃ TRIỂN KHAI & KIỂM THỬ (có bằng chứng), ĐANG TRIỂN KHAI, và MỤC TIÊU (thiết kế, chưa có mã). Trạng thái từng yêu cầu lấy từ Master Requirements Register (%d yêu cầu).' % len(REQ), italic=True, size=9)
    doc.kv([('Stack', 'Flutter 3.50 (Web/Windows/Android/iOS) · Node 22 + Fastify 5 + TypeScript · PostgreSQL 16 · Docker Compose · nginx'),
            ('Mức hiện tại', 'Development In Progress (v0.2 trên main; AI Copilot ở PR #2; bộ cài Windows ở PR #1)'),
            ('Ngôn ngữ / tiền tệ', 'Việt/Anh; đa tiền tệ, tiền lưu numeric'), ('Dữ liệu', 'Chỉ dữ liệu giả lập ở Dev/Test')])
    doc.h('2. Định hướng chiến lược')
    doc.p('Flexible – Secure – Scalable – Intuitive – Configurable – Automated – AI-enabled – Open – Future-ready (STR §1, §20). Nguyên tắc thực hiện: không viết lại toàn bộ; nâng cấp từng phần từ Modular Monolith; không hạ yêu cầu bắt buộc; core chạy khi AI tắt; không tự động phê duyệt/cam kết/thanh toán.')
    doc.h('3. Người dùng, vai trò và phân quyền')
    doc.p('Hiện có %d vai trò khai báo trong backend/src/core/rbac/catalog.ts và 62 quyền trên main (66 quyền trên nhánh AI). RBAC backend 4 tầng, SoD, Maker-Checker, 404 chống IDOR. Mục tiêu: Role & Permission Studio (custom roles, hierarchy, uỷ quyền, quyền tạm, Preview as Role).' % FACTS['roles'])
    doc.table(['ID', 'Yêu cầu', 'Trạng thái'], [[r['Requirement ID'], r['Requirement'], r['Overall Status']] for r in ACTIVE if r['Module ID'] in ('M01', 'M02')], [2.4, 11.6, 3], status_col=2)
    doc.h('4. Kiến trúc hiện tại (đã kiểm chứng)')
    doc.img(os.path.join(IMG, 'arch_current.png'), 16.5, 'Hình 1. Kiến trúc hiện tại – Modular Monolith (nguồn: mã nguồn main)')
    doc.table(['Module backend', 'Endpoint'], [[k, v] for k, v in FACTS['endpoints'].items()], [8, 3], size=8)
    doc.h('5. Kiến trúc doanh nghiệp mục tiêu')
    doc.p('Các sơ đồ trong mục này là THIẾT KẾ MỤC TIÊU (chưa triển khai trừ khi ghi khác). Lộ trình ở Development Roadmap; quyết định Q-03, Q-04.', italic=True, size=9)
    doc.h('5.1 Microservices Architecture', 2); doc.img(os.path.join(IMG, 'arch_target.png'), 16.5, 'Hình 2. Kiến trúc mục tiêu')
    doc.h('5.2 Low-code/No-code Platform', 2); doc.img(os.path.join(IMG, 'lowcode.png'), 16.5, 'Hình 3. Low-code Platform & Configuration Governance')
    doc.h('5.3 Visual Workflow Builder', 2); doc.img(os.path.join(IMG, 'workflow.png'), 16.5, 'Hình 4. Mô hình quy trình cấu hình được')
    doc.h('5.4 Dynamic Data Model', 2); doc.img(os.path.join(IMG, 'datamodel.png'), 16.5, 'Hình 5. Dynamic Data Model')
    doc.h('5.5 Real-time Automation', 2); doc.img(os.path.join(IMG, 'automation.png'), 16.5, 'Hình 6. Automation Architecture')
    doc.h('5.6 AI Platform', 2); doc.img(os.path.join(IMG, 'ai.png'), 16.5, 'Hình 7. AI Platform')
    doc.h('5.7 Open Ecosystem & CRM Integration', 2); doc.img(os.path.join(IMG, 'integration.png'), 16.5, 'Hình 8. Integration Hub')
    doc.h('5.8 On-premise / Private Cloud Deployment', 2); doc.img(os.path.join(IMG, 'deploy.png'), 16.5, 'Hình 9. Deployment')
    doc.h('6. Yêu cầu chức năng theo module')
    for m, n, c in MODROWS:
        rs = [r for r in ACTIVE if r['Module ID'] == m and r['Requirement Type'] in ('Functional', 'UX', 'Integration')]
        if not rs: continue
        doc.h('%s – %s' % (m, n), 2)
        doc.table(['ID', 'Yêu cầu', 'Tiêu chí nghiệm thu', 'Trạng thái'], [[r['Requirement ID'], r['Requirement'], r['Acceptance Criteria'], r['Overall Status']] for r in rs],
                  [2.2, 7, 5.6, 2.2], status_col=3, size=7.5)
    doc.h('7. Yêu cầu phi chức năng (NFR)')
    nfr = [['Availability', '≥ 99,5% giờ làm việc (đề xuất)', 'Chưa đo'], ['API response', 'p95 < 500 ms, p99 < 1,5 s ở 200 người dùng đồng thời (đề xuất)', 'Chưa đo'],
           ['Dashboard refresh', '< 3 s với 1 năm dữ liệu (đề xuất)', 'Chưa đo'], ['Event latency', '< 60 s từ sự kiện tới thông báo (đề xuất)', 'Chưa đo'],
           ['Concurrent users', '200 (đề xuất, theo quy mô Phòng + đơn vị)', 'Chưa đo'], ['Data volume', '50.000 PR/năm, 500 GB tài liệu (đề xuất)', 'Chưa đo'],
           ['RPO / RTO', '15 phút / 4 giờ (đề xuất)', 'Chưa có backup/DR'], ['Security', 'Không còn lỗi High theo ASVS L2', 'Chưa pentest'],
           ['Maintainability', 'Coverage logic nghiệp vụ ≥ 80% lines', 'Backend 84,76% lines (đạt), branches 70,05%'],
           ['Cross-platform', 'Luồng chính chạy trên 4 nền tảng', 'Windows/Web một phần; Android chưa thử; iOS chưa build']]
    doc.table(['Chỉ tiêu', 'Ngưỡng đề xuất (chờ duyệt Q-09)', 'Kết quả hiện tại'], nfr, [3.4, 8.6, 5])
    doc.p('Không tuyên bố đáp ứng NFR nào khi chưa kiểm thử (STR §17).', italic=True, size=9)
    doc.h('8. Kiến trúc bảo mật')
    doc.table(['ID', 'Yêu cầu', 'Trạng thái', 'Bằng chứng / Gap'], [[r['Requirement ID'], r['Requirement'], r['Overall Status'], (r['Evidence'] if r['Overall Status'] == 'Verified' else r['Gap'])]
                                                                  for r in ACTIVE if r['Requirement Type'] == 'Security'], [2.2, 7, 2.2, 5.6], status_col=2, size=7.5)
    doc.h('9. Mô hình dữ liệu')
    doc.p('%d migration (chỉ thêm, có checksum), %d bảng. Danh sách migration:' % (len(FACTS['migrations']), len(FACTS['tables'])), size=9)
    doc.bullets(FACTS['migrations'])
    doc.p('Bảng: ' + ', '.join(sorted(set(FACTS['tables']))), size=7.5)
    doc.h('10. API')
    doc.p('REST /api/v1, schema validation TypeBox, Swagger UI ở môi trường dev, tài liệu docs/06-api.md. Tổng %d endpoint (quét mã). Mục tiêu: xuất OpenAPI chính thức, chính sách versioning, webhook/event subscription (REQ-EA-003, REQ-IN-002).' % sum(FACTS['endpoints'].values()), size=9)
    doc.h('11. Administration Studio Catalogue')
    studio = [['Organization Studio', 'Đơn vị, người dùng, phân cấp', 'Một phần (quản lý người dùng)'], ['Role & Permission Studio', 'Custom roles, ma trận quyền, Preview as Role', 'Một phần (vai trò trong mã)'],
              ['Workflow Studio', 'Thiết kế quy trình kéo-thả, mô phỏng', 'Chưa có'], ['Form & Dynamic Field Studio', 'Trường động, form', 'Chưa có'],
              ['Business Rules Studio', 'Rule/Formula an toàn', 'Đang làm (thread Admin Studio)'], ['SLA & KPI Studio', 'Mốc, ngưỡng, chỉ tiêu', 'API có, UI chưa'],
              ['Automation Studio', 'WHEN–IF–THEN', 'Đang làm'], ['Dashboard & Reporting Studio', 'Builder dashboard/báo cáo', 'Có (chưa thử trình duyệt)'],
              ['Notification Studio', 'Quy tắc, người nhận, leo thang', 'API có, UI chưa'], ['Document Template Studio', 'Mẫu phiếu/biên bản', 'Chưa có'],
              ['AI Studio', 'Use case, assistant, prompt, quota', 'Một phần (nhánh AI)'], ['Integration Studio', 'Connector, mapping', 'Chưa có'],
              ['Security & Audit Studio', 'Audit, MFA, chính sách', 'Một phần (audit log UI, MFA)'], ['System Monitoring Studio', 'Job, health, log', 'Chưa có']]
    doc.table(['Studio', 'Chức năng', 'Hiện trạng'], studio, [4.5, 7, 5.5])
    doc.h('12. Configuration Governance Matrix')
    gov = [['Tạo/sửa bản nháp', 'Business Admin', '—', '—'], ['Validate + Test (sandbox)', 'Business Admin', 'System Admin', '—'],
           ['Phê duyệt', '—', 'Config Checker', 'Config Approver (khác người lập)'], ['Publish (hiệu lực theo ngày)', 'System Admin', '—', 'Sau phê duyệt'],
           ['Rollback', 'System Admin', 'Config Checker', 'Config Approver'], ['Export/Import, Environment Promotion', 'Technical Admin', 'Security Admin', 'Config Approver'],
           ['Thay đổi quyền / vai trò', 'Security Admin', 'Security Checker', 'Director / người được uỷ quyền']]
    doc.table(['Hoạt động', 'Maker', 'Checker', 'Approver'], gov, [5, 3.6, 3.6, 4.8])
    doc.p('Hiện trạng: chỉ Approval Matrix có đề xuất/duyệt Maker-Checker; nền tảng cấu hình chung đang làm (REQ-LC-018).', italic=True, size=9)
    doc.h('13. Architecture Decision Records')
    adr = [['ADR-001', 'Modular Monolith Fastify/TypeScript + PostgreSQL', 'Đã áp dụng'], ['ADR-002', 'Flutter một codebase cho 4 nền tảng', 'Đã áp dụng'],
           ['ADR-003', 'Audit chuỗi hash + trigger chặn sửa', 'Đã áp dụng'], ['ADR-004', 'Bản ghi ngoài phạm vi trả 404 (chống IDOR)', 'Đã áp dụng'],
           ['ADR-005', 'Stamp + phiếu ký tay thay chữ ký số cho phê duyệt (CR 28/11)', 'Đã áp dụng, chờ Pháp chế'],
           ['ADR-006', 'Chuyển Microservices theo giai đoạn (strangler), không big-bang', 'Đề xuất (Q-03)'],
           ['ADR-007', 'Config repository có phiên bản + Maker-Checker cho mọi cấu hình', 'Đề xuất / đang làm'],
           ['ADR-008', 'Outbox trong PostgreSQL trước, message queue khi cần', 'Đề xuất'], ['ADR-009', 'AI qua Gateway, chỉ đọc, tắt mặc định', 'Đã áp dụng ở nhánh AI'],
           ['ADR-010', 'Một nguồn dữ liệu PMO (pmo/data/*.csv) sinh mọi báo cáo', 'Đã áp dụng (rà soát này)']]
    doc.table(['ADR', 'Quyết định', 'Trạng thái'], adr, [2, 10.5, 4.5])
    doc.p('Xem thêm DECISION_LOG.md; ADR chi tiết cho kiến trúc mục tiêu do thread Gap/Admin Studio bổ sung.', size=9)
    doc.h('14. Tiêu chí nghiệm thu và kết quả kiểm thử')
    doc.table(['Run', 'Ngày', 'Bộ test', 'Kết quả', 'Đạt/Tổng', 'Người chạy'], [[x['Run ID'], x['Date'], x['Suite'], x['Result'], '%s/%s' % (x['Passed'], x['Total']), x['Run by']] for x in RUNS],
              [1.3, 2, 6, 1.8, 1.8, 4.1], status_col=3, size=7.5)
    doc.img(os.path.join(IMG, 'tests.png'), 13, 'Hình 10. Test case trong Test Coverage Matrix')
    doc.h('15. Cross-platform & triển khai')
    doc.table(['Nền tảng', 'Build', 'Cài đặt', 'Blocker', 'Sẵn sàng'], [[p['Platform'], p['Build Status'], p['Installation Status'], p['Blocker'], p['Release Readiness']] for p in PLAT],
              [2.2, 4, 4.2, 4.2, 2.4], status_col=4)
    doc.h('16. Vấn đề mở')
    doc.table(['ID', 'Loại', 'Mức', 'Tiêu đề', 'Trạng thái'], [[k['ID'], k['Type'], k['Severity'], k['Title'], k['Status']] for k in RISKS if k['Status'] == 'Open'],
              [1.6, 1.6, 1.6, 10, 2.2], status_col=[2, 4], size=7.5)
    doc.version_control()
    doc.p(CREDIT, bold=True, italic=True)
    return doc.save('Vietbank_Procurement_360_Master_Software_Description_and_System_Specification.docx')

# ================================================================ Markdown (generated)
def md_table(hdr, rows):
    out = ['| ' + ' | '.join(hdr) + ' |', '|' + '|'.join(['---'] * len(hdr)) + '|']
    for r in rows: out.append('| ' + ' | '.join(str(x).replace('|', '/').replace('\n', ' ') for x in r) + ' |')
    return '\n'.join(out)

GEN = '> Tệp sinh tự động bởi `pmo/generate.py` từ `pmo/data/*.csv` (v%s, %s). Không sửa tay: sửa CSV rồi chạy lại.\n' % (VERSION, REPORT_DATE)
def write(path, txt):
    with open(os.path.join(ROOT, path), 'w', encoding='utf-8') as f: f.write(txt)

def md_files():
    t = TOT
    plan = ['# MASTER EXECUTION PLAN – VIETBANK PROCUREMENT 360', '', GEN, 'Designed by Calvin Tran.', '',
            '## Tóm tắt', '',
            '- Effort còn lại: **%d–%d ngày công** (%d task). Tuần tương đối tính với giả định 2 FTE/phase; không phải deadline.' % (EFF_MIN, EFF_MAX, len(TASKS)),
            '- Critical Path: Register duyệt → DEF-002 + PR Closed → E2E luồng ghi → hồi quy sau merge PR #1–#5 → backup/pentest/tải → máy chủ UAT HTTPS → bộ cài ký số → UAT → bàn giao.', '',
            '## Phase', '', md_table(['Phase', 'Tên', 'Tasks', 'Effort (ngày công)', 'Phụ thuộc', 'Tuần min', 'Tuần max', 'Điều kiện ra'],
                                     [['Phase %d' % i, PHASES[i - 1]['Name'], SCHED[i]['n'], '%d–%d' % (SCHED[i]['lo'], SCHED[i]['hi']),
                                       ', '.join('P%d' % d for d in SCHED[i]['deps']) or '—', '%d–%d' % (SCHED[i]['smin'], SCHED[i]['emin']),
                                       '%d–%d' % (SCHED[i]['smax'], SCHED[i]['emax']), PHASES[i - 1]['Exit criteria']] for i in range(1, 11)]), '',
            '## Critical Path', '', md_table(['Seq', 'Task', 'REQ', 'Mô tả', 'Trạng thái', 'Effort'],
                                             [[x['Implementation Sequence'], x['Task ID'], x['Related Requirement ID'], x['Task Description'][:120], x['Current Status'],
                                               '%s–%s' % (x['Effort Min (ngày công)'], x['Effort Max (ngày công)'])] for x in TASKS if x['Critical Path'] == 'Yes']), '',
            '## WBS đầy đủ', '', 'Xem `pmo/data/tasks.csv` hoặc `pmo/output/%sDevelopment_Roadmap.xlsx` (sheet WBS Tasks).' % PREFIX, '']
    write('MASTER_EXECUTION_PLAN.md', '\n'.join(plan))
    rk = ['# RISK REGISTER – VIETBANK PROCUREMENT 360', '', GEN, '',
          md_table(['ID', 'Loại', 'Mức', 'Tiêu đề', 'Trạng thái', 'Chủ trì', 'Hành động', 'Chặn phát hành'],
                   [[k['ID'], k['Type'], k['Severity'], k['Title'], k['Status'], k['Owner'], k['Action / Mitigation'], k['Release Blocker']] for k in RISKS]), '',
          '## Quyết định cần Calvin', '', md_table(['ID', 'Câu hỏi', 'Đề xuất'], [[d['ID'], d['Question'], d['Recommendation']] for d in DEC]), '']
    write('RISK_REGISTER.md', '\n'.join(rk))
    pc = ['# PLATFORM COMPATIBILITY – VIETBANK PROCUREMENT 360', '', GEN, '',
          'Không tuyên bố nền tảng hoạt động khi chưa build và kiểm thử thực tế.', '',
          md_table(list(PLAT[0].keys()), [[p[c] for c in PLAT[0].keys()] for p in PLAT]), '',
          '## Điều kiện còn thiếu', '', '- Windows: chứng thư ký mã (BLK-002), cài thử bản build mới nhất, máy sạch, gỡ cài, auto-update.',
          '- Android: keystore phát hành (BLK-003), thiết bị thật, API truy cập được từ điện thoại, AAB.',
          '- iOS: macOS/Xcode + Apple Developer Account (BLK-004).', '- Web: máy chủ, tên miền nội bộ, chứng chỉ TLS (BLK-001), thử Edge/Firefox/Safari.', '']
    write('PLATFORM_COMPATIBILITY.md', '\n'.join(pc))
    snap = ['# PMO STATUS SNAPSHOT', '', GEN, '',
            md_table(['Chỉ số', 'Giá trị'], [['Yêu cầu (tổng / hiện hành)', '%d / %d' % (len(REQ), len(ACTIVE))],
                                             ['Implemented (Dev)', '%d (%.1f%%)' % (t['impl'], pct(t['impl'], t['total']))],
                                             ['Partially Implemented', t['partial']], ['Integrated', '%d (%.1f%%)' % (t['integ'], pct(t['integ'], t['total']))],
                                             ['Có test chạy đạt (Testing + Verified)', '%d (%.1f%%)' % (t['tested'], pct(t['tested'], t['total']))],
                                             ['Verified', '%d (%.1f%%)' % (t['verified'], pct(t['verified'], t['total']))], ['Completed (DoD)', t['completed']],
                                             ['Blocked', t['blocked']], ['Not Started', OVERALL.get('Not Started', 0)],
                                             ['Defect mở (High+)', '%d (%d)' % (len(open_def), len(ch_def))],
                                             ['Test case Passed / Not Run / Blocked', '%d / %d / %d' % (len(tc_pass), sum(1 for x in TESTS if x[7] == 'Not Run'), sum(1 for x in TESTS if x[7] == 'Blocked'))],
                                             ['Release checklist Must đạt', '%d/%d' % (sum(1 for x in MUST if x['Status'] == 'Passed'), len(MUST))],
                                             ['Effort còn lại (ngày công)', '%d–%d' % (EFF_MIN, EFF_MAX)]]), '',
            '## Module Status Summary', '',
            md_table(['ID', 'Module', 'Total', 'Implemented', 'Partial', 'Integrated', 'Tested', 'Verified', 'Remaining', 'Blocked', 'Verified %'],
                     [[m, n, c['total'], c['impl'], c['partial'], c['integ'], c['tested'], c['verified'], c['remaining'], c['blocked'], '%.0f%%' % pct(c['verified'], c['total'])] for m, n, c in MODROWS]), '']
    write('pmo/STATUS_SNAPSHOT.md', '\n'.join(snap))
    # Bản xem phẳng của Register. KHÔNG ghi đè REQUIREMENTS_MATRIX.csv (các nhánh khác đang nối thêm R-0xx vào file đó)
    with open(os.path.join(OUT, 'Master_Requirements_Register_flat.csv'), 'w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f)
        w.writerow(['ID', 'Legacy ID', 'Module', 'Requirement', 'Source', 'Priority', 'Mandatory/Optional', 'Dependencies', 'Acceptance', 'Dev', 'Integration', 'Test',
                    'Overall', 'Evidence', 'Remaining', 'Target Milestone'])
        for r in REQ:
            w.writerow([r['Requirement ID'], r['Legacy RTM ID'], r['Module ID'] + ' ' + MOD_NAME[r['Module ID']], r['Requirement'], r['Source'], r['Priority'],
                        r['Mandatory/Optional'], r['Dependency'], r['Acceptance Criteria'], r['Development Status'], r['Integration Status'], r['Test Status'],
                        r['Overall Status'], r['Evidence'], r['Gap'], r['Target Milestone']])

if __name__ == '__main__':
    logo_png(os.path.join(IMG, 'logo.png'))
    chart_status(os.path.join(IMG, 'status.png')); chart_modules(os.path.join(IMG, 'modules.png'))
    chart_defects(os.path.join(IMG, 'defects.png')); chart_tests(os.path.join(IMG, 'tests.png')); chart_gantt(os.path.join(IMG, 'gantt.png'))
    diagrams()
    outs = [wb_register(), wb_tracker(), wb_rtm(), wb_roadmap(), wb_qa(), wb_risk(), wb_release(), docx_status(), docx_spec()]
    md_files()
    for o in outs: print(os.path.relpath(o, ROOT))
    print('requirements=%d active=%d tasks=%d tests=%d effort=%d-%d' % (len(REQ), len(ACTIVE), len(TASKS), len(TESTS), EFF_MIN, EFF_MAX))
