document.querySelectorAll<HTMLButtonElement>('.copy-address').forEach(button=>{
 button.addEventListener('click',async()=>{
  try { await navigator.clipboard.writeText(location.href);button.textContent='Адрес скопирован'; }
  catch {const input=document.createElement('input');input.readOnly=true;input.value=location.href;input.setAttribute('aria-label','Адрес для копирования');button.after(input);input.select();button.hidden=true;}
 });
});
