import type {Position} from './publication-location';

type Kind = 'note' | 'photo' | 'route' | 'event';
type Published = {id:string, kind:Kind, title:string};
const endpoint = '/api/account/publications';
const names: Record<Kind, string> = {note:'Заметка', photo:'Фото', route:'Маршрут', event:'Событие'};

function readPoints(value:string): Position[] {
  const cleaned = value.trim().replaceAll('−','-');
  if (!cleaned) return [];
  return cleaned.split(/\r?\n/).map((line, index) => {
    const pair = line.trim().split(/\s+/);
    const [lat,lon] = pair.map(Number);
    if (pair.length !== 2 || !pair.every(n => /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(n)) ||
        lat < -90 || lat > -60 || lon < -180 || lon > 180) {
      throw new Error('Проверьте строку ' + (index + 1) + '. Нужны широта от −90 до −60 и долгота от −180 до 180 через пробел.');
    }
    return [lon,lat];
  });
}
function checkPhoto(file:File) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || !file.size || file.size > 5 * 1024 * 1024) {
    throw new Error('«' + file.name + '»: выберите JPEG, PNG или WebP размером до 5 МиБ.');
  }
}
function photoPayload(file:File): Promise<{type:string,data:string}> {
  checkPhoto(file);
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve({type:file.type, data:String(reader.result).split(',')[1]}));
    reader.addEventListener('error', () => reject(new Error('Не удалось прочитать фотографию. Выберите файл ещё раз.')));
    reader.readAsDataURL(file);
  });
}
function openEditor(root:HTMLElement) {
  const el = <T extends HTMLElement = HTMLElement>(id:string) => root.querySelector<T>('#' + id)!;
  const form = el<HTMLFormElement>('publication-form');
  const field = <T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(name:string) => form.elements.namedItem(name) as T;
  const title = field<HTMLInputElement>('title'), text = field<HTMLTextAreaElement>('text'), photo = field<HTMLInputElement>('photo');
  const station = field<HTMLSelectElement>('station'), points = field<HTMLTextAreaElement>('points');
  const kind = () => (form.elements.namedItem('kind') as RadioNodeList).value as Kind;
  const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
  const access = el('editor-access'), publishStatus = el('publish-status'), listStatus = el('list-status');
  const list = el('published-list');
  const gallery = el<HTMLOListElement>('draft-gallery');
  const draftPhotos: {file:File, url:string, caption:HTMLInputElement}[] = [];
  const routeFields = el<HTMLFieldSetElement>('event-routes'), routeChoices = el('route-choices');
  const checkedRoutes = () => [...routeChoices.querySelectorAll<HTMLInputElement>('input:checked')].map(input => input.value);
  let picker: {show(points:Position[]):void} | undefined;
  let initialized = false;
  function selectedPoint(): Position | null {
    const {longitude,latitude} = station.selectedOptions[0].dataset;
    return longitude && latitude ? [Number(longitude), Number(latitude)] : null;
  }
  function preview() {
    if (!picker) return;
    let coords: Position[];
    try { coords = readPoints(points.value); }
    catch { picker.show([]); return; }
    const at = selectedPoint();
    picker.show(coords.length || kind() === 'route' || !at ? coords : [at]);
  }
  function setKind() {
    const type = kind(), route = type === 'route', image = type === 'photo', isEvent = type === 'event';
    const textLabels:Record<Kind,string> = {note:'Текст заметки',photo:'Подпись к фото (необязательно)',route:'Описание маршрута (необязательно)',event:'Описание события (необязательно)'};
    el('text-label').textContent = textLabels[type];
    text.required = kind() === 'note';
    if (photo.multiple !== isEvent) photo.value = '';
    photo.multiple = isEvent; photo.required = image; photo.disabled = !image && !isEvent; el('photo-field').hidden = photo.disabled;
    el('photo-label').textContent = isEvent ? 'Добавить фотографии события' : 'Фотография';
    el('photo-limits').textContent = isEvent ? 'До 6 фотографий JPEG, PNG или WebP. До 5 МиБ на файл, суммарно до 12 МиБ.' : 'JPEG, PNG или WebP до 5 МиБ.';
    el('event-gallery').hidden = !isEvent;
    routeFields.hidden = routeFields.disabled = !isEvent;
    points.rows = route ? 4 : 2;
    el('points-label').textContent = route ? 'Точки маршрута по порядку' : 'Координаты точки';
    el('point-instructions').textContent = route
      ? 'Отметьте точки по ходу маршрута или введите по одной паре в строке. Можно добавить выбранную станцию. Нужно от 2 до 500 точек.'
      : 'Выберите станцию или отметьте место на карте. Если заданы и станция, и точка, публикация появится в указанных координатах.';
    el('append-station').hidden = !route || !selectedPoint();
    preview();
  }
  function addGalleryPhotos() {
    if (kind() !== 'event') return;
    const files = Array.from(photo.files || []);
    photo.value = '';
    const message = el('gallery-message');
    message.textContent = '';
    try {
      if (files.length + draftPhotos.length > 6) throw new Error('В галерее может быть до 6 фотографий.');
      const all = [...draftPhotos.map(item => item.file), ...files];
      files.forEach(checkPhoto);
      if (all.reduce((total,file) => total + file.size, 0) > 12 * 1024 * 1024) throw new Error('Общий размер фотографий должен быть не больше 12 МиБ.');
    } catch (error) {
      message.textContent = (error as Error).message + ' Последний выбор не добавлен.';
      return;
    }
    for (const file of files) {
      const template = el<HTMLTemplateElement>('draft-photo');
      const item = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
      const url = URL.createObjectURL(file), caption = item.querySelector('input')!;
      const draft = {file,url,caption};
      draftPhotos.push(draft);
      item.querySelector('img')!.src = url;
      item.querySelector('[data-file-name]')!.textContent = file.name;
      caption.setAttribute('aria-label','Подпись к фото «' + file.name + '»');
      const remove = item.querySelector('button')!;
      remove.setAttribute('aria-label','Убрать фото «' + file.name + '»');
      remove.addEventListener('click',() => {
        draftPhotos.splice(draftPhotos.indexOf(draft),1);
        URL.revokeObjectURL(url);
        item.remove();
        message.textContent = '';
        photo.focus();
      });
      gallery.append(item);
    }
  }
  function updateRouteLimit() {
    const atLimit = checkedRoutes().length >= 8;
    routeChoices.querySelectorAll<HTMLInputElement>('input').forEach(input => {input.disabled = atLimit && !input.checked;});
  }
  function showRoutes(publications:Published[]) {
    const previous = new Set(checkedRoutes());
    const routes = publications.filter(pub => pub.kind === 'route');
    routeChoices.replaceChildren(...routes.map(route => {
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox'; input.value = route.id; input.checked = previous.has(route.id);
      label.append(input,document.createTextNode(route.title));
      return label;
    }));
    el('route-status').textContent = routes.length ? '' : 'Здесь появятся опубликованные маршруты.';
    updateRouteLimit();
  }
  function place(p:Position) {
    const line = p[1] + ' ' + p[0];
    points.value = kind() === 'route' && points.value.trim() ? points.value.trimEnd() + '\n' + line : line;
    preview();
  }
  function mapLink(pub:Published) {
    const link = document.createElement('a');
    link.href = '/map/?publication=' + encodeURIComponent(pub.id);
    link.textContent = pub.title;
    return link;
  }
  function denied(status:number) {
    if (status !== 401 && status !== 403) return false;
    el('editor-body').hidden = true;
    el('retry-access').hidden = false;
    access.textContent = status === 401 ? 'Войдите в профиль администратора.' : 'Публикации доступны для редактирования только администраторам.';
    return true;
  }
  function row(pub:Published) {
    const li = document.createElement('li'), label = document.createElement('span'), remove = document.createElement('button');
    label.textContent = names[pub.kind];
    remove.type = 'button'; remove.className = 'link-btn'; remove.textContent = 'Удалить';
    remove.setAttribute('aria-label', 'Удалить «' + pub.title + '»');
    remove.addEventListener('click', async () => {
      if (!confirm('Удалить публикацию «' + pub.title + '» с карты?')) return;
      remove.disabled = true;
      try {
        const response = await fetch(endpoint + '/' + encodeURIComponent(pub.id), {method:'DELETE'});
        if (denied(response.status)) return;
        if (!response.ok && response.status !== 404) throw new Error('Не удалось удалить публикацию.');
        await loadList();
      } catch (error) {listStatus.textContent = error instanceof Error ? error.message : 'Нет связи с сервером.';}
      finally {remove.disabled = false;}
    });
    li.append(label,mapLink(pub),remove);
    return li;
  }
  let loadId = 0;
  async function loadList() {
    const id = ++loadId;
    el('retry-list').hidden = true;
    try {
      const response = await fetch(endpoint,{cache:'no-store'});
      if (!response.ok) throw new Error();
      const {publications} = await response.json() as {publications:Published[]};
      if (id !== loadId) return;
      list.replaceChildren(...publications.map(row));
      showRoutes(publications);
      listStatus.textContent = publications.length ? '' : 'Пока нет публикаций.';
    } catch {if (id === loadId) {listStatus.textContent = 'Не удалось обновить список публикаций.'; el('retry-list').hidden = false; el('route-status').textContent = 'Не удалось обновить список маршрутов.';}}
  }
  async function authorize() {
    el('retry-access').hidden = true;
    try {
      const response = await fetch('/api/account/me',{cache:'no-store'});
      if (!response.ok) throw new Error();
      const {user} = await response.json();
      if (!user || !user.isAdmin) {denied(user ? 403 : 401); return;}
      access.textContent = ''; el('editor-body').hidden = false;
      void loadList();
      if (!initialized) {
        initialized = true;
        try {
          const {mountLocationPicker} = await import('./publication-location');
          picker = mountLocationPicker(el('location-picker'), root.dataset.base!, place, msg => el('picker-message').textContent = msg);
          preview();
        } catch { el('picker-message').textContent = 'Карта недоступна. Выберите станцию или введите координаты вручную.'; }
      }
    } catch {access.textContent = 'Не удалось проверить сеанс.'; el('editor-body').hidden = true; el('retry-access').hidden = false;}
  }
  form.addEventListener('submit',async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    publishStatus.textContent = 'Публикуем…';
    try {
      const coords = readPoints(points.value), type = kind();
      if (type === 'route' && (coords.length < 2 || coords.length > 500)) throw new Error('Добавьте от 2 до 500 точек маршрута.');
      if (type !== 'route' && (coords.length > 1 || (!coords.length && !selectedPoint()))) throw new Error('Укажите одну точку на карте или выберите станцию с координатами.');
      const body = {kind:type, title:title.value, text:text.value, stationId:station.value || null, coordinates:coords,
        photo: type === 'photo' && photo.files?.[0] ? await photoPayload(photo.files[0]) : undefined,
        routeIds: type === 'event' ? checkedRoutes() : undefined,
        photos: type === 'event' ? await Promise.all(draftPhotos.map(async ({file,caption}) => {
          const value = caption.value.trim();
          return {...await photoPayload(file), caption:value};
        })) : undefined};
      const response = await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      if (denied(response.status)) return;
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Не удалось опубликовать материал.');
      const link = mapLink(result.publication); link.textContent = 'Открыть на карте';
      publishStatus.replaceChildren('Опубликовано. ',link);
      draftPhotos.splice(0).forEach(item => URL.revokeObjectURL(item.url));
      gallery.replaceChildren(); el('gallery-message').textContent = '';
      form.reset(); setKind(); await loadList();
    } catch (error) {publishStatus.textContent = error instanceof Error ? error.message : 'Не удалось связаться с сервером.';}
    finally {submit.disabled = false;}
  });
  form.querySelectorAll('[name=kind]').forEach(button => button.addEventListener('change',setKind));
  station.addEventListener('change',setKind);
  photo.addEventListener('change',addGalleryPhotos);
  routeChoices.addEventListener('change',updateRouteLimit);
  points.addEventListener('input',preview);
  el('append-station').addEventListener('click',() => {const p = selectedPoint(); if (p) place(p);});
  el('retry-list').addEventListener('click',loadList);
  el('retry-access').addEventListener('click',authorize);
  setKind(); void authorize();
}
const root = document.querySelector<HTMLElement>('[data-publication-editor="on"]');
if (root) openEditor(root);
