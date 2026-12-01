# Sinh lại pmo/data/tasks.csv từ requirements.csv (task cho mọi yêu cầu chưa Verified + task điều phối). Chạy: python3 pmo/tools/build_tasks.py pmo/data
import csv, sys, os
D=sys.argv[1]
req=list(csv.DictReader(open(os.path.join(D,'requirements.csv'),encoding='utf-8-sig')))
OV={'REQ-LC-001':(10,20),'REQ-LC-002':(25,40),'REQ-LC-003':(5,10),'REQ-LC-004':(10,20),'REQ-LC-005':(15,25),'REQ-LC-018':(10,15),
    'REQ-LC-007':(10,15),'REQ-AU-002':(10,15),'REQ-EA-002':(5,8),'REQ-EA-004':(10,15),'REQ-IN-001':(15,25),'REQ-XP-006':(3,5),
    'REQ-XP-005':(2,4),'REQ-XP-001':(2,3),'REQ-SE-026':(3,5),'REQ-SE-029':(5,10),'REQ-EA-007':(5,8),'REQ-PM-005':(10,20),
    'REQ-AI-013':(15,25),'REQ-CP-026':(5,8),'REQ-CP-028':(4,6),'REQ-CP-013':(4,6),'REQ-CP-032':(1,2),'REQ-CP-022':(3,5),
    'REQ-CP-033':(2,3),'REQ-SE-019':(3,5),'REQ-XP-015':(3,5),'REQ-XP-003':(2,3),'REQ-SE-017':(1,2),'REQ-MP-020':(3,5),
    'REQ-LC-010':(8,12),'REQ-LC-012':(8,12),'REQ-SE-003':(5,8),'REQ-IN-006':(2,3),'REQ-AI-014':(3,5),'REQ-XP-002':(5,8),
    'REQ-XP-007':(5,8),'REQ-SE-027':(5,10),'REQ-XP-011':(3,5),'REQ-XP-012':(3,5),
    'REQ-MN-002':(5,8),'REQ-MN-003':(15,25),'REQ-MN-005':(5,8),'REQ-MN-009':(15,25),'REQ-MN-012':(5,8),'REQ-MN-013':(5,8),
    'REQ-MN-024':(5,10),'REQ-MN-029':(3,5),'REQ-MN-031':(3,5),'REQ-MN-032':(5,8),'REQ-MN-034':(3,5),'REQ-MN-036':(5,8),
    'REQ-MN-048':(5,10),'REQ-MN-050':(5,10),'REQ-MN-051':(3,5),'REQ-MN-054':(2,3),'REQ-MN-055':(5,8),'REQ-MN-001':(1,2)}
CRIT={'REQ-PM-002','REQ-CP-032','REQ-CP-022','REQ-CP-033','REQ-SE-019','REQ-SE-026','REQ-SE-029','REQ-EA-007','REQ-SE-017',
      'REQ-XP-003','REQ-XP-001','REQ-XP-005','REQ-XP-006','REQ-PM-005','REQ-XP-015','REQ-LC-018','REQ-EA-015','REQ-XP-010',
      'REQ-MN-002','REQ-MN-013','REQ-MN-023','REQ-MN-024','REQ-MN-029','REQ-MN-050','REQ-MN-051','REQ-MN-054','REQ-MN-055'}
WS={'A':'Core','B':'Core','C':'Low-code Platform','D':'Automation','E':'AI','F':'Architecture & Infra','G':'Integration',
    'H':'Security','I':'Delivery','J':'UX','K':'PMO/QA','L':'Menu Restructuring'}
out=[]
def eff(r):
    if r['Requirement ID'] in OV: return OV[r['Requirement ID']]
    d,p=r['Development Status'],r['Priority']
    if d=='Not Started': return (5,15) if p=='P2' else (5,10)
    if d=='In Progress': return (5,15)
    if d=='Partially Implemented': return (3,6)
    return (1,3)
for r in req:
    if r['Test Status']=='Verified' or r['Development Status']=='Superseded': continue
    rid=r['Requirement ID']; n=rid.split('-',1)[1]
    d=r['Development Status']
    if d in('Not Started','In Progress','Partially Implemented'):
        desc=('Phát triển: ' if d=='Not Started' else 'Hoàn thiện: ')+r['Requirement']
        if r['Gap'] not in('—',''): desc+=' — còn: '+r['Gap']
        testreq='Unit + API test; widget test; E2E trình duyệt cho luồng chính'
        deliv='Mã nguồn + migration (nếu có) + test + cập nhật tài liệu'
    else:
        desc='Kiểm thử & đóng: '+r['Requirement']+(' — còn: '+r['Gap'] if r['Gap'] not in('—','') else '')
        testreq='E2E trình duyệt luồng ghi, vai trò khác, tối/hẹp; hồi quy'
        deliv='Bằng chứng kiểm thử (ảnh/log) + cập nhật Register'
    blk=r['Blocker']
    status='Blocked' if blk not in('—','') else ('In Progress' if d=='In Progress' else ('Not Started' if d=='Not Started' else 'Not Started'))
    lo,hi=eff(r)
    out.append(dict(tid='T-'+n,rid=rid,mod=r['Module ID'],desc=desc,status=status,prio=r['Priority'],dep=r['Dependency'],
        lo=lo,hi=hi,phase=r['Target Milestone'],acc=r['Acceptance Criteria'],test=testreq,deliv=deliv,blk=blk,nxt=r['Next Action'],
        ws=WS[r['Requirement Group'][0]],crit='Yes' if rid in CRIT else 'No'))
extra=[
 ('T-PMO-001','REQ-PM-002','M27','Calvin xác nhận Master Requirements Register và các quyết định Q-01…Q-15','In Progress','P0','—',1,2,'Phase 1','Register được xác nhận','Rà soát chéo ID giữa các tài liệu','Register v2.1 đã duyệt','Chờ Calvin','Gửi Register + danh sách quyết định','PMO/QA','Yes'),
 ('T-PMO-002','REQ-PM-002','M27','Đồng bộ ID R-045+ với thread Gap/Admin Studio sau khi có bảng Gap 20 mục','Not Started','P1','T-PMO-001',1,1,'Phase 1','Không trùng ID; RTM khớp','Kiểm tra trùng ID tự động trong generate.py','requirements.csv cập nhật','—','Chờ bảng Gap từ thread Admin Studio','PMO/QA','No'),
 ('T-INT-001','REQ-XP-001','M26','Cài thử bộ cài Windows mới nhất, rồi merge PR #1 vào main','Done','P1','—',1,2,'Phase 2','Cài/đăng nhập/gỡ cài OK; CI xanh','Cài trên máy Calvin + máy sạch','PR #1 merged','Calvin duyệt merge (Q-13)','Xong: PR #1 merged (main 1c171ab)','Delivery','Yes'),
 ('T-INT-002','REQ-AI-001','M21','Review và merge PR #2 (AI tắt mặc định) vào main','Done','P2','T-INT-001',1,2,'Phase 6','Core test vẫn đạt; AI tắt mặc định','Hồi quy BE + Flutter + E2E AI','PR #2 merged','Calvin duyệt merge (Q-13)','Review mã AI gateway','AI','No'),
 ('T-INT-003','REQ-LC-001','M20','Review và merge PR #3 (feature/admin-studio) khi đạt hồi quy','Done','P1','REQ-LC-018',1,3,'Phase 3','Không phá vỡ test hiện có; BE 263/263 đã đạt 28/11; đã merge main 024d4e0, main ef860d2 BE 294/294','Hồi quy toàn bộ + Flutter','PR #3 merged','Calvin duyệt merge (Q-13)','Hoàn thiện UI Studio rồi chuyển PR #3 sang ready','Low-code Platform','No'),
 ('T-INT-004','REQ-MN-054','M25','Review và merge PR #5 (feature/menu-restructure, migration 050–069) khi đạt hồi quy và AT-MN','Done','P0','REQ-MN-002; T-INT-003',1,3,'Phase 2','Dữ liệu hiện hữu giữ nguyên sau migration; hồi quy đạt','Hồi quy BE + Flutter + E2E; kiểm tra migration trên bản sao dữ liệu','PR Menu merged','Calvin duyệt merge (Q-13)','PR #5 đã mở (MN-1 xong); chờ MN-2…MN-8','Menu Restructuring','Yes'),
 ('T-QA-001','REQ-PM-004','M27','Bộ E2E Playwright cho luồng ghi chính: Kế hoạch → PR → Tiếp nhận → RFQ → TTMS → duyệt 2 cấp → HĐ → Nghiệm thu → Thanh toán → Closed','Not Started','P0','REQ-CP-032; REQ-CP-033',5,8,'Phase 2','Toàn bộ luồng chạy trên trình duyệt, không lỗi HTTP/trang','Playwright trên Docker stack','e2e/core-flow.mjs + báo cáo','—','Viết kịch bản trên Docker stack','PMO/QA','Yes'),
 ('T-QA-002','REQ-PM-004','M27','Hồi quy toàn hệ thống sau khi merge PR #1, #2, Admin Studio','Not Started','P0','T-INT-001; T-INT-002; T-INT-003; T-INT-004',3,5,'Phase 7','Toàn bộ BE/Flutter/E2E đạt trên main','BE + Flutter + E2E + Docker','Báo cáo hồi quy','—','Sau merge','PMO/QA','Yes'),
 ('T-OPS-001','REQ-EA-010','M24','Cấp máy chủ UAT on-prem (VM Linux), tên miền nội bộ, chứng chỉ TLS','Blocked','P0','Q-05',2,5,'Phase 9','Truy cập HTTPS nội bộ','Kiểm tra TLS, health','Môi trường UAT','Chưa có hạ tầng (BLK-001)','Calvin/CNTT cấp hạ tầng','Architecture & Infra','Yes'),
]
for e in extra:
    k=['tid','rid','mod','desc','status','prio','dep','lo','hi','phase','acc','test','deliv','blk','nxt','ws','crit']
    out.append(dict(zip(k,e)))
po={f'Phase {i}':i for i in range(1,11)}
pr={'P0':0,'P1':1,'P2':2,'P3':3}
out.sort(key=lambda t:(po.get(t['phase'],99),0 if t['crit']=='Yes' else 1,pr.get(t['prio'],9),t['tid']))
cols=['Task ID','Related Requirement ID','Module ID','Task Description','Current Status','Priority','Dependency','Effort Min (ngày công)',
      'Effort Max (ngày công)','Implementation Sequence','Target Milestone','Acceptance Criteria','Test Requirement','Expected Deliverable',
      'Blocker','Next Action','Workstream','Critical Path']
with open(os.path.join(D,'tasks.csv'),'w',newline='',encoding='utf-8-sig') as f:
    w=csv.writer(f); w.writerow(cols)
    for i,t in enumerate(out,1):
        w.writerow([t['tid'],t['rid'],t['mod'],t['desc'],t['status'],t['prio'],t['dep'],t['lo'],t['hi'],i,t['phase'],t['acc'],t['test'],t['deliv'],t['blk'],t['nxt'],t['ws'],t['crit']])
print(len(out), sum(t['lo'] for t in out), sum(t['hi'] for t in out))
