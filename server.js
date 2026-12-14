require('dotenv').config();
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const Database = require('better-sqlite3');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';
const adminPassword = process.env.ADMIN_PASSWORD;
const sessionSecret = process.env.SESSION_SECRET;
if (!adminPassword || adminPassword.length < 12) throw new Error('Set ADMIN_PASSWORD to a unique password of at least 12 characters in .env');
if (!sessionSecret || sessionSecret.length < 32) throw new Error('Set SESSION_SECRET to a random value of at least 32 characters in .env');

const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, 'lucky-draw.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS prizes (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 sort_order INTEGER NOT NULL,
 rank_name TEXT NOT NULL,
 gift_name TEXT NOT NULL,
 total INTEGER NOT NULL CHECK(total >= 0),
 remaining INTEGER NOT NULL CHECK(remaining >= 0 AND remaining <= total)
);
CREATE TABLE IF NOT EXISTS draws (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 batch_id TEXT NOT NULL,
 paper_no INTEGER NOT NULL,
 rank_name TEXT NOT NULL,
 gift_name TEXT NOT NULL,
 revealed INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS batches (
 id TEXT PRIMARY KEY,
 quantity INTEGER NOT NULL,
 revealed_count INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL CHECK(status IN ('active','completed')),
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
if (db.prepare('SELECT COUNT(*) AS n FROM prizes').get().n === 0) {
 const seed = db.prepare('INSERT INTO prizes(sort_order,rank_name,gift_name,total,remaining) VALUES(?,?,?,?,?)');
 db.transaction(() => [
  ['1등','SPECIAL GIFT',1],['2등','PREMIUM GIFT',5],['3등','LUCKY GIFT',10],
  ['4등','SPECIAL ITEM',20],['5등','GIFT',50],['6등','BONUS',100],['7등','THANK YOU',200]
 ].forEach((p,i)=>seed.run(i+1,p[0],p[1],p[2],p[2])))();
}

app.set('trust proxy', isProd ? 1 : false);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '100kb' }));
app.use(session({
 store: new SQLiteStore({ db: 'sessions.sqlite', dir: dataDir }),
 name: 'lucky.sid', secret: sessionSecret, resave: false, saveUninitialized: false,
 cookie: { httpOnly: true, sameSite: 'strict', secure: isProd, maxAge: 8 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public')));
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: 'draft-7', legacyHeaders: false });
const requireAdmin = (req,res,next) => req.session && req.session.isAdmin ? next() : res.status(401).json({error:'관리자 로그인이 필요합니다.'});
const getActiveBatch = () => db.prepare("SELECT * FROM batches WHERE status='active' ORDER BY created_at DESC LIMIT 1").get();

app.get('/', (req,res)=>res.redirect('/draw'));
app.get('/draw', (req,res)=>res.sendFile(path.join(__dirname,'public','draw.html')));
app.get('/admin', (req,res)=>res.sendFile(path.join(__dirname,'public','admin.html')));

app.post('/api/admin/login', loginLimiter, (req,res)=>{
 const supplied = String(req.body.password || '');
 const a = Buffer.from(supplied), b = Buffer.from(adminPassword);
 if (a.length !== b.length || !require('crypto').timingSafeEqual(a,b)) return res.status(401).json({error:'비밀번호가 올바르지 않습니다.'});
 req.session.regenerate(err=>{ if(err) return res.status(500).json({error:'로그인 처리에 실패했습니다.'}); req.session.isAdmin=true; res.json({ok:true}); });
});
app.post('/api/admin/logout', requireAdmin, (req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get('/api/admin/me', (req,res)=>res.json({authenticated:!!(req.session && req.session.isAdmin)}));

app.get('/api/public/status', (req,res)=>{
 const active = getActiveBatch();
 const revealed = active ? db.prepare('SELECT paper_no,rank_name,gift_name FROM draws WHERE batch_id=? AND revealed=1 ORDER BY paper_no').all(active.id) : [];
  res.json({ canDraw: !active, activeDraw: !!active, batch: active ? { id: active.id, quantity: active.quantity, revealedCount: active.revealed_count, revealed } : null });
});
app.post('/api/public/draw', (req,res)=>{
 try {
  const quantity = Number(req.body.quantity);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) return res.status(400).json({error:'추첨 수량은 1~10,000 사이의 정수여야 합니다.'});
  const create = db.transaction(()=>{
   if (getActiveBatch()) throw new Error('이전 추첨의 종이를 모두 공개한 뒤 다음 추첨을 시작할 수 있습니다.');
   const prizes = db.prepare('SELECT * FROM prizes ORDER BY sort_order,id').all();
   const available = prizes.reduce((s,p)=>s+p.remaining,0);
   if (quantity > available) throw new Error(`남은 종이는 ${available}장입니다.`);
   if (available === 0) throw new Error('추첨 가능한 종이가 없습니다.');
   const batchId = require('crypto').randomUUID();
   const insertBatch = db.prepare("INSERT INTO batches(id,quantity,status) VALUES(?,?,'active')");
   const insertDraw = db.prepare('INSERT INTO draws(batch_id,paper_no,rank_name,gift_name) VALUES(?,?,?,?)');
   const update = db.prepare('UPDATE prizes SET remaining=remaining-1 WHERE id=? AND remaining>0');
   insertBatch.run(batchId,quantity);
   const results=[];
   for(let i=1;i<=quantity;i++){
    let currentAvailable = prizes.reduce((sum,p)=>sum+p.remaining,0);
    let pick = Math.floor(Math.random()*currentAvailable);
    let selected=null;
    for(const p of prizes){ if(pick<p.remaining){selected=p;break;} pick-=p.remaining; }
    if(!selected) throw new Error('추첨 처리 중 오류가 발생했습니다.');
    update.run(selected.id); selected.remaining--;
    insertDraw.run(batchId,i,selected.rank_name,selected.gift_name);
    results.push({paperNo:i});
   }
   return {batchId,quantity,results};
  });
  res.json(create());
 } catch(e){res.status(409).json({error:e.message || '추첨에 실패했습니다.'});}
});
app.post('/api/public/reveal', (req,res)=>{
 try {
  const batchId=String(req.body.batchId||'');
  const reveal=db.transaction(()=>{
   const batch=db.prepare("SELECT * FROM batches WHERE id=? AND status='active'").get(batchId);
   if(!batch) throw new Error('진행 중인 추첨을 찾을 수 없습니다.');
   const next=db.prepare('SELECT * FROM draws WHERE batch_id=? AND revealed=0 ORDER BY paper_no LIMIT 1').get(batchId);
   if(!next) throw new Error('공개할 종이가 없습니다.');
   db.prepare('UPDATE draws SET revealed=1 WHERE id=?').run(next.id);
   const newCount=batch.revealed_count+1;
   const completed=newCount>=batch.quantity;
   db.prepare('UPDATE batches SET revealed_count=?,status=? WHERE id=?').run(newCount,completed?'completed':'active',batchId);
   return {paperNo:next.paper_no,rank:next.rank_name,gift:next.gift_name,revealedCount:newCount,total:batch.quantity,completed};
  });
  res.json(reveal());
 }catch(e){res.status(409).json({error:e.message||'종이 공개에 실패했습니다.'});}
});

app.get('/api/admin/dashboard', requireAdmin, (req,res)=>{
 const prizes=db.prepare('SELECT * FROM prizes ORDER BY sort_order,id').all();
 const totals=db.prepare('SELECT COALESCE(SUM(total),0) total,COALESCE(SUM(remaining),0) remaining FROM prizes').get();
 const drawCount=db.prepare('SELECT COUNT(*) count FROM draws').get().count;
 const active=getActiveBatch();
 const records=db.prepare('SELECT id,batch_id,paper_no,rank_name,gift_name,revealed,created_at FROM draws ORDER BY id DESC LIMIT 2000').all();
 const batches=db.prepare('SELECT * FROM batches ORDER BY created_at DESC LIMIT 50').all();
 res.json({prizes,totals,drawCount,active,records,batches});
});
app.put('/api/admin/prizes', requireAdmin, (req,res)=>{
 try{
  const input=req.body.prizes;
  if(!Array.isArray(input)||input.length<1||input.length>100) return res.status(400).json({error:'등수는 1~100개까지 설정할 수 있습니다.'});
  const clean=input.map((p,i)=>{
   const rank=String(p.rankName||'').trim(), gift=String(p.giftName||'').trim(), count=Number(p.total);
   if(!rank||!gift||rank.length>60||gift.length>100||!Number.isSafeInteger(count)||count<0||count>1000000) throw new Error('등수명, 경품명과 0~1,000,000 사이의 수량을 확인해 주세요.');
   return {rank,gift,count,order:i+1};
  });
  const save=db.transaction(()=>{
   if(getActiveBatch()) throw new Error('진행 중인 추첨이 끝난 뒤 설정을 변경할 수 있습니다.');
   db.prepare('DELETE FROM prizes').run();
   const stmt=db.prepare('INSERT INTO prizes(sort_order,rank_name,gift_name,total,remaining) VALUES(?,?,?,?,?)');
   clean.forEach(p=>stmt.run(p.order,p.rank,p.gift,p.count,p.count));
  }); save(); res.json({ok:true});
 }catch(e){res.status(400).json({error:e.message||'설정을 저장하지 못했습니다.'});}
});
app.get('/api/admin/export.csv', requireAdmin, (req,res)=>{
 const rows=db.prepare('SELECT paper_no,rank_name,gift_name,revealed,created_at,batch_id FROM draws ORDER BY id').all();
 const esc=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
 const csv='\uFEFF'+[['번호','등수','경품','공개 여부','추첨 시각','회차 ID'],...rows.map(r=>[r.paper_no,r.rank_name,r.gift_name,r.revealed?'공개':'미공개',r.created_at,r.batch_id])].map(row=>row.map(esc).join(',')).join('\r\n');
 res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition','attachment; filename="lucky-draw-records.csv"');res.send(csv);
});
app.post('/api/admin/reset', requireAdmin, (req,res)=>{
 try{const reset=db.transaction(()=>{if(getActiveBatch()) throw new Error('진행 중인 추첨이 끝난 뒤 초기화할 수 있습니다.');db.prepare('UPDATE prizes SET remaining=total').run();db.prepare('DELETE FROM draws').run();db.prepare('DELETE FROM batches').run();});reset();res.json({ok:true});}
 catch(e){res.status(409).json({error:e.message});}
});
app.listen(PORT,()=>console.log(`Lucky Draw running at http://localhost:${PORT}`));
