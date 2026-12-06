const card=document.querySelector<HTMLElement>('[data-account="on"]');
if(card) {
 const one=<T extends HTMLElement=HTMLElement>(s:string)=>card.querySelector<T>(s)!;
 const status=one('.account-status'), retry=one('#account-retry');
 type User={name:string;email:string;isAdmin:boolean};
 function view(user:User|null) {
   one('#auth-panels').hidden=!!user;one('#account-panels').hidden=!user;retry.hidden=true;
   one('[data-admin-tools]').hidden = !user?.isAdmin;
   if(user){one('[data-user-email]').textContent=user.email;one<HTMLInputElement>('[data-request="name"] input').value=user.name;}
 }
 function tab(name:string) {
   card!.querySelectorAll<HTMLElement>('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tab===name)));
   ['login','register'].forEach(id=>one('[data-request="'+id+'"]').hidden=id!==name);
 }
 card.querySelectorAll<HTMLElement>('[data-tab]').forEach(b=>b.addEventListener('click',()=>{tab(b.dataset.tab!);status.textContent='';}));
 async function session() {
   try {
     const r=await fetch('/api/account/me',{cache:'no-store'});if(!r.ok)throw new Error();
     view((await r.json()).user);status.textContent='';
   } catch { status.textContent='Сервис профилей временно недоступен.';retry.hidden=false; }
 }
 retry.addEventListener('click',session);session();
 card.querySelectorAll<HTMLFormElement>('form').forEach(form=>form.addEventListener('submit',async e=>{
   e.preventDefault();const op=form.dataset.request!, btn=form.querySelector('button')!;
   btn.disabled=true;
   try {
     const r=await fetch('/api/account/'+op,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});
     const body=await r.json();
     if(!r.ok){if(r.status===401 && op==='name')view(null);status.textContent=body.error;return;}
     form.reset();view(body.user);status.textContent=({login:'Вход выполнен.',register:'Профиль создан.',logout:'Вы вышли из профиля.',name:'Имя сохранено.',password:'Пароль изменён.'})[op]||'';
     if(op==='logout')tab('login');
   } catch {status.textContent='Нет связи с сервисом. Попробуйте ещё раз.';}
   finally {btn.disabled=false;}
 }));
}
