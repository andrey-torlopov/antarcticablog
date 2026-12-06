import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {dataDir,digest,loadAccepted,readJSON,validateCatalog,anniversary,reviewStatus} from './validate.mjs';
import {accept,prepare,validateRaw} from './refresh.mjs';
import {releaseViews} from './export.mjs';

const lock=readJSON(join(dataDir,'data-lock.json'));
const accepted=loadAccepted();
function isolated(t) {
  const tmp=mkdtempSync(join(tmpdir(),'atlas-editor-')); t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const dataRoot=join(tmp,'data'); const live=join(dataRoot,'revisions',accepted.release_id);
  mkdirSync(live,{recursive:true});
  cpSync(realpathSync(join(dataDir,'current')),live,{recursive:true});
  symlinkSync('revisions/'+accepted.release_id,join(dataRoot,'current'));
  return {tmp,dataRoot,work:join(tmp,'work'),offline:true};
}

test('AT-01: all input identifiers come from the versioned archive, all control stations have HTML paths and locations',()=>{
  validateRaw(accepted,lock,dataDir);
  const views=releaseViews(accepted);
  const count=accepted.stations.filter(s=>s.coordinates).length;
  assert.equal(views['stations.geojson'].features.length,count);
  assert.equal(views['stations-index.json'].length,accepted.stations.length);
  assert.equal(views['stations-index.json'].filter(s=>s.has_point).length,count);
  assert(!views['stations.geojson'].features.some(f=>f.id==='geographic-south-pole'));
  for(const station of accepted.stations.filter(s=>s.featured)){
    assert(accepted.seasons.some(e=>e.station_id===station.id && e.anchor==='season-2026-27' && e.years.includes(2027)));
    assert(accepted.media.some(m=>m.station_id===station.id && m.file));
    assert(accepted.datasets.some(d=>d.station_id===station.id && d.doi));
  }
});
test('AT-06: only approved geometry, fields and files are emitted',()=>{
  const c=structuredClone(accepted);
  const p=c.stations.find(s=>s.id==='amundsen-scott');
  p.open_fields=['name_ru','url'];
  const m=c.media[0];
  const src={...c.sources.find(s=>s.id===m.source_id),id:'external-document',rights:{fact:true,link:true,derivative:false,local_copy:false,export:false}};
  c.sources.push(src);
  c.media.push({...m,id:'link-only',file:null,source_id:src.id});
  validateCatalog(c,lock);
  const open=releaseViews(c)['stations-open.geojson'];
  assert.deepEqual(Object.keys(open.features.find(f=>f.id===p.id).properties),p.open_fields);
  c.sources.find(s=>s.id===p.location.source_id).rights.export=false;
  assert(!releaseViews(c)['stations-open.geojson'].features.some(f=>f.id===p.id));
  const last=c.media.at(-1);
  for(const local of ['vostok-2017.jpg','https://example.org/hotlinked.jpg','../media/file.jpg']){
    last.file=local;assert.throws(()=>validateCatalog(c,lock),/local copy forbidden/);
  }
  last.file=null;last.thumbnail='https://example.org/hotlinked.jpg';
  assert.throws(()=>validateCatalog(c,lock),/additionalProperties/);
});
test('AT-10: review uses the earliest field, whole calendar years and UTC date boundaries',()=>{
  assert.equal(anniversary('2024-02-29'),'2025-02-28');
  assert.deepEqual(['2025-02-27','2025-02-28','2025-03-01'].map(d=>reviewStatus('2025-02-28',d)),['current','current','overdue']);
  assert.equal(reviewStatus(null,'2026-11-28'),'unconfirmed'); assert.equal(anniversary(null),null);
  const c=structuredClone(accepted), s=c.stations[0];
  s.reviews.point_role='2024-02-29';
  assert.throws(()=>validateCatalog(c,lock),/reviewed_at/);
  s.reviewed_at=s.reviews.point_role;s.review_due_on='2025-02-28';
  c.claims.find(x=>x.id===s.id+'-point_role').reviewed_at=s.reviewed_at;
  validateCatalog(c,lock);
});
test('AT-09: identical downloads preserve dates, broken input fails, disappearance and coordinate change remain staged',async t=>{
  const opts=isolated(t);
  const first=await prepare(opts), second=await prepare(opts);
  assert.equal(first.path,second.path);
  assert.equal(first.report.natural_earth.length,0);
  assert.deepEqual(readJSON(join(first.path,'revision/catalog.json')),accepted);
  const bad=join(opts.tmp,'corrupt.zip');writeFileSync(bad,'invalid');
  await assert.rejects(prepare({...opts,archive:bad}),/Unexpected archive/);
  const archive=join(opts.tmp,'changed.zip');
  // Changing one SHP point's latitude past -60 removes that record from the selection.
  // Changing the next point's longitude must be seen as an edit under the same NE_ID.
  const transform=`
import struct,sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as source, zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED) as target:
    for name in source.namelist():
        data=source.read(name)
        if name.endswith('.shp'):
            data=bytearray(data)
            for old,new,axis in [(-62.1738867,-59.5,'latitude'),(-59.6833185,-59.6800,'longitude')]:
                found=False
                for i in range(100,len(data),28):
                    off=i+(20 if axis=='latitude' else 12)
                    val=struct.unpack_from('<d',data,off)[0]
                    if abs(val-old)<0.0000001 and struct.unpack_from('<d',data,i+20)[0]<=-60:
                        struct.pack_into('<d',data,off,new);found=True;break
                assert found
        target.writestr(name,data)
`;
  const source=lock.files.find(f=>f.source_id==='natural-earth');
  execFileSync('python3',['-c',transform,join(dataDir,source.path),archive]);
  const update=await prepare({...opts,archive,sha256:digest(readFileSync(archive)),count:String(source.selected_count-1),version:'test-version',url:source.url});
  assert.deepEqual(update.report.natural_earth.map(c=>[c.id,c.change]),[['1159132379','missing'],['1159146075','modified']]);
  assert(readJSON(join(update.path,'revision/catalog.json')).stations.some(s=>s.id==='artigas'));
  assert.equal(readJSON(join(opts.dataRoot,'current/catalog.json')).release_id,accepted.release_id);
});
test('AT-09: simultaneous editorial decisions cannot overwrite each other and prior release stays available',async t=>{
  const opts=isolated(t);
  const c=structuredClone(accepted), s=c.stations.find(x=>x.id==='vostok');
  s.aliases.push('Станция «Восток»');
  const candidate=join(opts.tmp,'editor.json');writeFileSync(candidate,JSON.stringify(c));
  const result=await prepare({...opts,propose:candidate});
  assert.equal(result.report.editorial.stations.length,1);
  const code=`import {accept} from '${new URL('refresh.mjs',import.meta.url)}'; accept(process.argv[1],{dataRoot:process.argv[2],release:process.argv[3],reviewer:'Тест',reason:'Проверка конкурирующего принятия'});`;
  const attempt=release=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',code,result.path,opts.dataRoot,release],{stdio:'ignore'});
    child.on('error',reject);child.on('close',resolve);
  });
  const codes=await Promise.all([attempt('test-1'),attempt('test-2')]);
  assert.deepEqual(codes.sort(),[0,1]);
  assert(existsSync(join(opts.dataRoot,'revisions',accepted.release_id,'catalog.json')));
  const active=readJSON(join(opts.dataRoot,'current/catalog.json'));
  assert(active.stations.find(s=>s.id==='vostok').aliases.includes('Станция «Восток»'));
  assert.throws(()=>accept(result.path,{dataRoot:opts.dataRoot,release:'test-3',reviewer:'Тест',reason:'Устаревший кандидат'}),/Base release changed/);
});
