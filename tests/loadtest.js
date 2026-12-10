const path=require('path'),fs=require('fs');
const {initDb}=require('../src/db'),{ObjectValidator}=require('../src/validator'),{Processor}=require('../src/processor');
const seconds=Math.max(1,Number(process.argv[2])||10),count=Math.max(10,Number(process.argv[3])||1000),file=path.join(__dirname,'..','data','loadtest.db');
for(const s of ['','-wal','-shm'])try{fs.unlinkSync(file+s)}catch{}
const db=initDb(file),ins=db.prepare('INSERT INTO object_metadata(source_id,object_name,data_type,business_rule,is_trend) VALUES(?,?,?,?,?)');
const tx=db.transaction(()=>{for(let sid=1;sid<=4;sid++)for(let i=1;i<=count;i++)ins.run(sid,`src${sid}_obj${String(i).padStart(4,'0')}`,'number',null, sid===1&&i<=20?1:0)});
tx();const p=new Processor(db,new ObjectValidator(db)),times=[];let tick=0;
const timer=setInterval(()=>{const batch={};for(let sid=1;sid<=4;sid++){batch[sid]={};for(let i=0;i<Math.min(600,count);i++)batch[sid][`src${sid}_obj${String(Math.floor(Math.random()*count)+1).padStart(4,'0')}`]=Math.floor(Math.random()*10000)}
const t=Date.now();p.handleCycle(batch);times.push(Date.now()-t);tick++;console.log(`Цикл ${tick}: ${times.at(-1)} мс`);if(tick>=seconds){clearInterval(timer);const avg=times.reduce((a,b)=>a+b,0)/times.length;console.log(`Среднее: ${avg.toFixed(1)} мс; максимум: ${Math.max(...times)} мс`);db.close();for(const s of ['','-wal','-shm'])try{fs.unlinkSync(file+s)}catch{};process.exit(Math.max(...times)<1000?0:1)}},1000);
