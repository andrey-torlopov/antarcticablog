const root=document.querySelector<HTMLElement>('.explorer');
if(root) initialize(root);
type Entry = {id:string;slug:string;name_ru:string;name_original:string;aliases:string[];country_codes:string[];operator_ids:string[];seasonality:string;status:string;has_point:boolean};
const norm=(s:string)=>s.normalize('NFKC').toLowerCase().replaceAll('ё','е').replace(/[\s\p{Dash_Punctuation}ʼ’'.]+/gu,' ').trim();
async function initialize(root:HTMLElement) {
  const one=<T extends HTMLElement=HTMLElement>(q:string)=>root.querySelector<T>(q)!;
  const all=<T extends HTMLElement=HTMLElement>(q:string)=>Array.from(root.querySelectorAll<T>(q));
  const form=one<HTMLFormElement>('.finder'), fields=one('#filter-fields');
  const home=root.dataset.home==='true', base=root.dataset.base!;
  const publicationsEnabled = home && import.meta.env.PUBLIC_ACCOUNTS === '1';
  const directoryToggle=root.querySelector<HTMLButtonElement>('[data-directory-toggle]');
  const directory=one('.directory');
  const expandLink=document.querySelector<HTMLAnchorElement>('[data-expand-map]');
  const returnLink=root.querySelector<HTMLAnchorElement>('[data-return-to-atlas]');
  const params=['q','country','operator','seasonality','status'];
  const field=(k:string)=>form.elements.namedItem(k) as HTMLInputElement|HTMLSelectElement;
  const region=new Intl.DisplayNames('ru',{type:'region'});
  const operators:Record<string,string>=JSON.parse(root.dataset.operators!);
  const rows = new Map(all('[data-station-row]').map(r=>[r.dataset.stationRow!,r]));
  const frame=home?one('.map-frame'):null;
  let map:ReturnType<typeof import('../map/map').mountMap>|null=null;
  let entries:Entry[]=[], loaded=false, selection:string|null=null, visible:string[]=[];
  let publication:string|null=null;
  const error=one('.network-error'), conflict=one('.conflict'), resetGroup=one('.filtered');
  let indexRequest:Promise<void>;
  function showPane(key:string) {
    root.dataset.pane=key;
    all<HTMLButtonElement>('[data-pane]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.pane===key)));
    if(directoryToggle) {
      directory.hidden=key!=='list';
      directoryToggle.setAttribute('aria-expanded',String(!directory.hidden));
    }
    if(key==='map') requestAnimationFrame(()=>map?.resize());
  }
  function read() {
    const query=new URLSearchParams(location.search);
    params.forEach(k=>{field(k).value=query.get(k)||'';});
    publication=publicationsEnabled ? query.get('publication') : null;
    selection=publication ? null : query.get('station');
    if(home && (selection || publication)) showPane('map');
  }
  function write(replace=false) {
    const u=new URL(location.href);
    for(const key of params) {const v=field(key).value.trim();if(v)u.searchParams.set(key,v);else u.searchParams.delete(key);}
    if(selection && home) u.searchParams.set('station',selection);else u.searchParams.delete('station');
    if(publication) u.searchParams.set('publication',publication);else u.searchParams.delete('publication');
    if(u.href!==location.href) history[replace?'replaceState':'pushState'](null,'',u);
  }
  function mark() {
    rows.forEach((row,id)=>row.classList.toggle('selected',id===selection));
    const state=new URLSearchParams();
    params.forEach(key=>{if(field(key).value.trim()) state.set(key,field(key).value.trim());});
    if(selection) state.set('station',selection);
    if(publication) state.set('publication',publication);
    const query=state.size?'?'+state.toString():'';
    if(expandLink) expandLink.href='/map/'+query;
    if(returnLink) returnLink.href='/'+query;
    const valid=selection==='geographic-south-pole' || (selection && visible.includes(selection));
    conflict.hidden=!home || !selection || !!valid || !loaded;
    if(!conflict.hidden) one('.conflict span').textContent=entries.some(e=>e.id===selection)?'Выбранная станция скрыта фильтрами.':'Станция с таким адресом отсутствует в выпуске.';
  }
  function syncMap(focus:boolean) {
    map?.setVisible(loaded?visible:null);
    if(publication) map?.selectPublication(publication,{focus});
    else if(selection==='geographic-south-pole' || (selection && visible.includes(selection))) map?.select(selection,{focus});
    else map?.select(null);
  }
  function apply(focus=false) {
    const needle=norm(field('q').value);
    const filtered=entries.filter(e=>{
      const words=[e.name_ru,e.name_original,...e.aliases,...e.country_codes.flatMap(k=>[k,region.of(k)||k]),...e.operator_ids.flatMap(id=>[id,operators[id]||id])].map(norm);
      return (!needle || words.some(w=>w.includes(needle))) && (!field('country').value||e.country_codes.includes(field('country').value)) &&
        (!field('operator').value||e.operator_ids.includes(field('operator').value)) &&
        (!field('seasonality').value||e.seasonality===field('seasonality').value) && (!field('status').value||e.status===field('status').value);
    });
    visible=filtered.map(e=>e.id);
    const ids=new Set(visible);
    if(loaded) {
      rows.forEach((row,id)=>row.hidden=!ids.has(id));
      one('[data-counter]').textContent=String(filtered.length);
      one('.empty').hidden=filtered.length!==0;
      one('[data-nohits]').textContent=needle?'По запросу «'+field('q').value+'» станций не найдено.':'Станций с такими параметрами не найдено.';
      const without=filtered.filter(e=>!e.has_point).length;
      one('[data-found]').textContent='Найдено: '+filtered.length+(without?' · Без точки: '+without:'');
    }
    const active=params.some(k=>!!field(k).value);
    resetGroup.hidden=!loaded || !active || !filtered.length;
    all('[data-season]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.season===field('seasonality').value)));
    one('.filter-btn').classList.toggle('applied',params.slice(1).some(k=>!!field(k).value));
    document.querySelectorAll<HTMLAnchorElement>('.all-stations, .primary a[href^="/stations/"], .primary a[data-map-nav], .primary a[href="/"]').forEach(a=>{
      if(a.pathname==='/')a.dataset.mapNav='true';
      const u=new URL(a.pathname,location.origin);
      params.forEach(k=>{if(field(k).value)u.searchParams.set(k,field(k).value);});a.href=u.pathname+u.search;
    });
    mark();syncMap(focus);
  }
  function pick(id:string|null,fromMap=false,initiator?:HTMLElement) {
    publication=null;
    selection=id;write();mark();
    if(!fromMap){showPane('map');map?.select(id,{focus:true,initiator});}
    if(fromMap && id){
      const row=rows.get(id), list=one('.directory-list');
      if(row && list.scrollHeight>list.clientHeight) list.scrollTop+=row.getBoundingClientRect().top-list.getBoundingClientRect().top-list.clientHeight/2+row.clientHeight/2;
    }
  }
  function reset(resolve=false){params.forEach(k=>field(k).value=''); if(resolve&&!entries.some(e=>e.id===selection))selection=null; write();apply(resolve);}
  all('[data-reset]').forEach(b=>b.addEventListener('click',()=>reset()));
  one('[data-resolve]').addEventListener('click',()=>reset(true));
  one('.filter-btn').addEventListener('click',()=>{fields.hidden=!fields.hidden;one('.filter-btn').setAttribute('aria-expanded',String(!fields.hidden));});
  all('[data-season]').forEach(b=>b.addEventListener('click',()=>{field('seasonality').value=b.dataset.season!;write();apply();}));
  let typing=false;
  field('q').addEventListener('input',()=>{write(typing);typing=true;apply();});
  field('q').addEventListener('blur',()=>typing=false);
  form.addEventListener('submit',e=>{e.preventDefault();write();apply();});
  form.addEventListener('change',()=>{write();apply();});
  all('[data-pane]').forEach(b=>b.addEventListener('click',()=>showPane(b.dataset.pane!)));
  directoryToggle?.addEventListener('click',()=>{
    const opening=directory.hidden;
    showPane(opening?'list':'map');
    if(opening) field('q').focus();
  });
  directory.addEventListener('keydown',event=>{
    if(event.key==='Escape' && directoryToggle){
      showPane('map');
      directoryToggle.focus();
    }
  });
  all('[data-on-map]').forEach(b=>b.addEventListener('click',()=>pick(b.dataset.onMap!,false,b)));
  all<HTMLAnchorElement>('[data-station-name]').forEach(a=>a.addEventListener('click',e=>{
    if(home && map && entries.find(s=>s.id===a.dataset.stationName)?.has_point && !e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey){e.preventDefault();pick(a.dataset.stationName!,false,a);}
  }));
  window.addEventListener('popstate',()=>{typing=false;read();apply(true);});
  const loadIndex=async()=> {
    try {
      const response=await fetch(base+'/stations-index.json');
      if(!response.ok)throw new Error();
      entries=await response.json();loaded=true;apply(true);
    } catch {
      error.hidden=false;error.textContent='Не удалось загрузить индекс поиска. Карточки доступны по ссылкам. ';
      const btn=document.createElement('button');btn.textContent='Повторить';btn.onclick=()=>{error.hidden=true;loadIndex();};error.append(btn);
    }
  };
  root.classList.add('interactive');showPane('map');read();indexRequest=loadIndex();
  if(home && frame) {
    try {
      const {mountMap}=await import('../map/map');
      const host=one('#atlas-map');host.replaceChildren();
      map=mountMap(host,{coastUrl:base+'/coast.topo.json',stationsUrl:base+'/stations.geojson',wheelZoom:!!directoryToggle,onSelect:(id:string|null)=>pick(id,true),
        publicationsUrl:publicationsEnabled ? '/api/account/publications' : undefined,
        getStationLink:id=>rows.get(id)?.querySelector<HTMLAnchorElement>('[data-station-name]') ?? undefined,
        onPublication:id=>{ publication=id; selection=null; write(); mark(); },
        onRestoreFocus:(target:HTMLElement)=>{
          if (target.closest('.directory') && !target.getClientRects().length) showPane('list');
          target.focus({preventScroll:true});
        }
      });
      if(publication) map.selectPublication(publication,{focus:true});
      await indexRequest;apply(true);
      if(directoryToggle && !conflict.hidden) showPane('list');
    } catch {
      const host=one('#atlas-map');host.textContent='Карта не загрузилась. ';
      const retry=document.createElement('button');retry.textContent='Повторить';retry.onclick=()=>location.reload();
      const link=document.createElement('a');link.href='/stations/';link.textContent='Текстовый каталог';
      host.append(retry,' ',link);
    }
    if((selection || publication) && !directoryToggle) requestAnimationFrame(()=>root.scrollIntoView({block:'start'}));
  }
}
