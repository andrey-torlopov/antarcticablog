import Map from 'ol/Map.js';
import View from 'ol/View.js';
import Feature from 'ol/Feature.js';
import type Point from 'ol/geom/Point.js';
import GeoJSON from 'ol/format/GeoJSON.js';
import TopoJSON from 'ol/format/TopoJSON.js';
import { ScaleLine } from 'ol/control.js';
import { defaults, MouseWheelZoom } from 'ol/interaction.js';
import { polarCode, polarProjection, southPole } from './projection.mjs';
import { makeCartography } from './cartography';
import { eventGallery } from './event-gallery';
import { makePublicationLayer, publicationLabels, type Publication } from './publications';
import 'ol/ol.css';
import './map.css';

type Options = {
  coastUrl: string;
  stationsUrl: string;
  publicationsUrl?: string;
  getStationLink?: (id: string) => HTMLAnchorElement | undefined;
  wheelZoom?: boolean;
  onSelect?: (id: string | null) => void;
  onPublication?: (id: string) => void;
  onRestoreFocus?: (target: HTMLElement) => void;
};
type SelectOptions = {focus?: boolean; initiator?: HTMLElement};
const svgPaths = {
  layers: '<path d="m3 8 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5M3 17l9 5 9-5"/>',
  overview: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/><circle cx="12" cy="12" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>'
};
function svg(name: keyof typeof svgPaths) {
  return '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + svgPaths[name] + '</svg>';
}
function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, value = '') {
  const item = document.createElement(tag);
  item.className = className;
  item.textContent = value;
  return item;
}
function tool(label: string, icon: keyof typeof svgPaths, handler: () => void, showText = false) {
  const element = make('button','atlas-map-tool');
  element.type = 'button';
  element.setAttribute('aria-label', label);
  element.title = label;
  element.innerHTML = svg(icon);
  if (showText) element.append(document.createTextNode(label));
  element.addEventListener('click', handler);
  return element;
}
async function readJson(url: string, signal: AbortSignal) {
  const response = await fetch(url, {signal});
  if (!response.ok) throw new Error(response.status + ' ' + url);
  return response.json();
}

export function mountMap(container: HTMLElement, {coastUrl, stationsUrl, publicationsUrl, getStationLink, wheelZoom=false, onSelect, onPublication, onRestoreFocus}: Options) {
  container.classList.add('atlas-map');
  const viewport = make('div','atlas-map-viewport');
  viewport.tabIndex=0;
  viewport.setAttribute('aria-label', 'Карта Антарктиды. Стрелки перемещают карту, плюс и минус меняют масштаб.');
  viewport.setAttribute('role','region');
  const controls = make('div','atlas-map-tools');
  const stack = make('div','atlas-map-zoom');
  const layersPanel = make('div','atlas-map-layers');
  layersPanel.hidden = true;
  layersPanel.setAttribute('role','group');
  layersPanel.setAttribute('aria-label','Слои карты');
  const popup = make('div','atlas-map-popup');
  popup.hidden = true;
  popup.setAttribute('role','region');
  popup.setAttribute('aria-label','Выбранный объект');
  const busy = make('div','atlas-map-status','Загрузка карты…');
  busy.setAttribute('role','status');
  const footer = make('div','atlas-map-footer');
  const scale = make('div','atlas-map-scale');
  const sourceLink = make('a','atlas-map-credit','Data from the SCAR Antarctic Digital Database, 2026');
  sourceLink.href = '/sources/';
  footer.append(scale,sourceLink);
  const legend = make('div','atlas-map-legend');
  legend.setAttribute('aria-label','Легенда');
  for (const [variant,text] of [['year','Круглогодичная'],['season','Сезонная'],['unknown','Режим неизвестен']]) {
    const key = make('span','atlas-map-key');
    key.append(make('i','atlas-symbol-' + variant), document.createTextNode(text));
    legend.append(key);
  }
  container.replaceChildren(viewport,controls,stack,legend,footer,layersPanel,popup,busy);

  const atlas = makeCartography();
  const publications = publicationsUrl ? makePublicationLayer() : null;
  const view = new View({
    projection:polarProjection, center:[0,0], resolution:14500,
    minResolution:240,maxResolution:80000,enableRotation:false,
    extent:[-5100000,-5100000,5100000,5100000],constrainOnlyCenter:true,smoothExtentConstraint:false
  });
  const map = new Map({
    target: viewport, view, layers:atlas.layers,
    controls:[new ScaleLine({target:scale, units:'metric', minWidth:64, maxWidth:96})],
    interactions:defaults({altShiftDragRotate:false,pinchRotate:false,mouseWheelZoom:false}).extend([
      new MouseWheelZoom({condition: evt => wheelZoom || (evt.originalEvent as WheelEvent).ctrlKey || document.activeElement === viewport})
    ])
  });
  if (publications) map.addLayer(publications.layer);
  const scaleUnits = new MutationObserver(() => {
    const caption = scale.querySelector('.ol-scale-line-inner');
    const original = caption?.textContent || '';
    const translated = original.replace(/km$/, 'км').replace(/(^|\s)m$/, '$1м');
    if (caption && translated !== original) caption.textContent = translated;
  });
  scaleUnits.observe(scale, {childList:true,subtree:true});
  let selected: string | null = null;
  let publicationId: string | null = null;
  let publicationState: 'loading' | 'ready' | 'error' = 'loading';
  const publicationRequest = new AbortController();
  const publicationMenu = make('div','atlas-publication-menu');
  const publicationToggle = make('input','');
  const publicationList = make('select','');
  const publicationStatus = make('span','atlas-publication-status');
  const publicationRetry = make('button','atlas-map-retry','Повторить загрузку публикаций');
  let visible: Set<string> | null = null;
  let pendingFocus = false;
  let pendingCardFocus = false;
  let loaded = false;
  let overview = true;
  let initiator: HTMLElement | null = null;
  let abort: AbortController | null = null;
  const byId = (id:string) => id===southPole.id ? atlas.poleFeature : atlas.stationsSource.getFeatureById(id) as Feature<Point> | null;

  function fitOverview() {
    overview = true;
    const size = map.getSize();
    if (!size || !size[0] || !size[1]) return;
    // Symmetric distances from the pole keep [0,0] at the exact centre.
    // The north/south and east/west distances include the extremities of the ADD.
    const narrow = size[0] < 500;
    const usedWidth = Math.max(140, size[0] - (narrow ? 26 : 80));
    const usedHeight = Math.max(150, size[1] - (narrow ? 98 : 78));
    view.cancelAnimations();
    view.setResolution(Math.max(5630000 / usedWidth, 5130000 / usedHeight));
    view.setCenter([0,0]);
  }
  function resize() {
    map.updateSize();
    if (overview) fitOverview();
  }
  function closeLayers() { layersPanel.hidden = true; layersButton.setAttribute('aria-expanded','false'); }
  function closePopup(restoreFocus: boolean, notify: boolean) {
    const hadPopup = !popup.hidden;
    const hadSelection = selected !== null || publicationId !== null;
    popup.hidden = true;
    popup.replaceChildren();
    selected = null;
    publicationId = null;
    publications?.select(null);
    publicationList.value = '';
    pendingFocus=false;
    atlas.setSelected(null);
    if (notify && (hadPopup || hadSelection)) onSelect?.(null);
    if (restoreFocus && hadPopup) {
      const target = initiator?.isConnected ? initiator : viewport;
      if (onRestoreFocus) onRestoreFocus(target);
      else target.focus({preventScroll:true});
    }
    pendingCardFocus = false;
  }
  function openPanel(title: string, focus: boolean) {
    closeLayers();
    popup.classList.remove('atlas-map-event');
    const header = make('div','atlas-map-popup-head');
    header.append(make('strong','atlas-map-popup-title',title),tool('Закрыть карточку','close',()=>closePopup(true,true)));
    popup.setAttribute('aria-label', title);
    popup.replaceChildren(header);
    popup.hidden=false;
    popup.scrollTop=0;
    if (focus) header.querySelector('button')?.focus({preventScroll:true});
  }
  function showCard(feature: Feature<Point>, keyboardFocus:boolean) {
    const id = String(feature.getId());
    openPanel(feature.get('name_ru'),keyboardFocus);
    if (id === southPole.id) {
      popup.append(make('p','','Географический полюс · 90° ю. ш.'),make('p','atlas-map-detail','Долгота в этой точке условна.'));
    } else {
      const modes: Record<string,string> = {year_round:'Круглогодичная', seasonal:'Сезонная'};
      const modesText = modes[feature.get('seasonality')];
      const accuracy = feature.get('accuracy_m');
      if (modesText) popup.append(make('p','',modesText));
      const coordinates = feature.get('coordinate_label');
      if (coordinates) popup.append(make('p','atlas-map-detail', coordinates));
      const pointLabel = accuracy == null ? 'Обзорная точка' : 'Обзорная точка · погрешность ' + Number(accuracy).toLocaleString('ru') + ' м';
      popup.append(make('p','atlas-map-detail',pointLabel));
      const a = make('a','atlas-map-station-link','Карточка станции →');
      a.href = feature.get('url');
      popup.append(a);
    }
  }
  function applySelection(id: string, pan:boolean, keyboardFocus:boolean) {
    if (!loaded) return;
    const feature = byId(id);
    if (!feature || (id !== southPole.id && visible && !visible.has(id))) { closePopup(false,false); return; }
    const targetLayer = id===southPole.id ? atlas.pole : atlas.stations;
    if (!targetLayer.getVisible()) {
      targetLayer.setVisible(true);
      const group = atlas.layerGroups.find(g=>g.layers.some(layer => layer === targetLayer));
      const index = atlas.layerGroups.indexOf(group!);
      const check = layersPanel.querySelectorAll('input')[index];
      if (check) check.checked = true;
    }
    atlas.setSelected(id);
    if (pan) {
      overview = false;
      view.cancelAnimations();
      const resolution = view.getResolution()!;
      view.setResolution(Math.min(resolution,3600));
      view.setCenter(feature.getGeometry()!.getCoordinates());
    }
    showCard(feature,keyboardFocus);
  }
  function select(id: string | null, options:SelectOptions = {}) {
    if (!id) {closePopup(false,false);return;}
    if (id === selected && !popup.hidden && !options.focus) return;
    initiator = options.initiator || viewport;
    publicationId = null;
    publications?.select(null);
    publicationList.value = '';
    selected = id;
    pendingFocus = !!options.focus;
    pendingCardFocus = !!options.initiator;
    applySelection(id,pendingFocus,pendingCardFocus);
  }
  function choose(id:string) {
    if (id.startsWith('publication:')) {
      const key = id.slice('publication:'.length);
      selectPublication(key, {initiator:viewport});
      onPublication?.(key);
      return;
    }
    publicationId = null;
    publications?.select(null);
    publicationList.value = '';
    selected=id;
    pendingFocus=false;
    applySelection(id,false,true);
    onSelect?.(id);
  }
  function showPublication(pan:boolean, focus:boolean) {
    if (!publicationId || !publications || publicationState === 'loading') return;
    const feature = publications.get(publicationId);
    if (!feature) {
      openPanel('Публикация недоступна', focus);
      if (publicationState === 'error') {
        const retry = make('button','atlas-map-retry','Повторить загрузку');
        retry.type = 'button';
        retry.addEventListener('click',loadPublications);
        popup.append(retry);
      } else popup.append(make('p','','В открытом слое такой записи нет.'));
      return;
    }
    const p:Publication = feature.get('publication');
    const geom = feature.getGeometry()!;
    publicationList.value = p.id;
    if (pan) {
      overview = false;
      view.cancelAnimations();
      if (geom.getType() === 'LineString') {
        view.fit(geom.getExtent(), {padding:[48,45,65,45],minResolution:480});
      } else {
        view.setCenter((geom as Point).getCoordinates());
        view.setResolution(Math.min(view.getResolution()!,3600));
      }
    }
    openPanel(p.title, focus);
    popup.append(make('p','atlas-map-detail',publicationLabels[p.kind]));
    if (p.kind === 'photo' && p.photoUrl) {
      const link = make('a','atlas-map-photo');
      link.href = '/api/account/publications/' + encodeURIComponent(p.id) + '/photo';
      link.target = '_blank';
      link.rel = 'noopener';
      link.setAttribute('aria-label','Открыть фотографию в новой вкладке: ' + p.title);
      const image = make('img','');
      image.alt = p.title;
      image.src = link.href;
      link.append(image);
      popup.append(link);
    }
    if (p.text) popup.append(make('p','atlas-publication-text',p.text));
    if (p.kind === 'event') {
      popup.classList.add('atlas-map-event');
      if (p.photos.length) popup.append(eventGallery(p.title, p.photos));
    }
    if (p.kind === 'route') popup.append(make('p','atlas-map-detail','Точек маршрута: ' + p.coordinates.length));
    const related = publications.related(p);
    if (related.length) {
      const group = make('nav', 'atlas-related');
      const heading = p.kind === 'event' ? 'Маршруты' : 'События на маршруте';
      group.setAttribute('aria-label', heading);
      group.append(make('strong', '', heading));
      for (const other of related) {
        const link = make('a', '', other.title);
        link.href = '/map/?publication=' + encodeURIComponent(other.id);
        link.addEventListener('click', event => {
          if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          selectPublication(other.id, {focus:true, initiator:viewport});
          onPublication?.(other.id);
        });
        group.append(link);
      }
      popup.append(group);
    }
    if (p.stationId) {
      const station = getStationLink?.(p.stationId);
      if (station) {
        const link = make('a','atlas-map-station-link',station.textContent + ' →');
        link.href = station.href;
        popup.append(link);
      }
    }
  }
  function selectPublication(id:string, options:SelectOptions = {}) {
    if (!publications) return;
    if (id === publicationId && !popup.hidden && !options.focus) return;
    selected = null;
    atlas.setSelected(null);
    publicationId = id;
    publications.select(id);
    publicationToggle.checked = true;
    publicationMenu.hidden = false;
    publications.layer.setVisible(true);
    initiator = options.initiator || viewport;
    pendingFocus = !!options.focus;
    pendingCardFocus = !!options.initiator;
    showPublication(pendingFocus, pendingCardFocus);
  }
  async function loadPublications() {
    if (!publications || !publicationsUrl) return;
    publicationState = 'loading';
    publicationRetry.hidden = true;
    publicationList.hidden = true;
    publicationStatus.textContent = 'Загрузка публикаций…';
    try {
      const {publications: entries} = await readJson(publicationsUrl,publicationRequest.signal) as {publications:Publication[]};
      if (publicationRequest.signal.aborted) return;
      publications.replace(entries);
      publicationList.replaceChildren(new Option('Открыть публикацию…',''));
      for (const p of entries) publicationList.add(new Option(publicationLabels[p.kind] + ' · ' + p.title,p.id));
      publicationList.hidden = !entries.length;
      publicationStatus.textContent = entries.length ? '' : 'Публикаций пока нет.';
      publicationState = 'ready';
    } catch {
      if (publicationRequest.signal.aborted) return;
      publicationState = 'error';
      publicationStatus.textContent = 'Не удалось загрузить публикации.';
      publicationRetry.hidden = false;
    }
    showPublication(pendingFocus,pendingCardFocus);
  }
  const layersButton = tool('Слои','layers',()=>{
    const opened = layersPanel.hidden;
    layersPanel.hidden=!opened;
    layersButton.setAttribute('aria-expanded',String(opened));
  },true);
  layersButton.setAttribute('aria-expanded','false');
  for (const group of atlas.layerGroups) {
    const label = make('label','');
    const input = make('input','');
    input.type = 'checkbox'; input.checked = true;
    input.addEventListener('change',()=>{
      group.layers.forEach(layer=>layer.setVisible(input.checked));
      if (!input.checked && ((selected === southPole.id && group.layers.some(layer => layer === atlas.pole)) ||
          (selected && selected !== southPole.id && group.layers.some(layer => layer === atlas.stations)))) closePopup(false,true);
    });
    label.append(input, document.createTextNode(group.label));
    layersPanel.append(label);
  }
  if (publications) {
    publicationToggle.type = 'checkbox';
    publicationToggle.checked = true;
    const label = make('label','');
    label.append(publicationToggle,'Маршруты, фото и заметки');
    publicationStatus.setAttribute('role','status');
    publicationList.setAttribute('aria-label','Выбрать публикацию на карте');
    publicationRetry.type = 'button';
    publicationRetry.addEventListener('click',loadPublications);
    publicationToggle.addEventListener('change',()=>{
      publications.layer.setVisible(publicationToggle.checked);
      publicationMenu.hidden = !publicationToggle.checked;
      if (!publicationToggle.checked && publicationId) closePopup(false,true);
    });
    publicationList.addEventListener('change',()=>{
      const id = publicationList.value;
      if (id) {
        selectPublication(id,{focus:true,initiator:layersButton});
        onPublication?.(id);
      }
    });
    publicationMenu.append(publicationStatus,publicationList,publicationRetry);
    layersPanel.append(label,publicationMenu);
    void loadPublications();
  }
  sourcesAndHandlers();
  function sourcesAndHandlers() {
    controls.append(layersButton);
    const zoom = (factor:number) => {
      overview=false;
      view.cancelAnimations();
      view.setResolution(Math.min(view.getMaxResolution(),Math.max(view.getMinResolution(),view.getResolution()! * factor)));
    };
    stack.append(tool('Приблизить','plus',()=>zoom(.5)),tool('Отдалить','minus',()=>zoom(2)),tool('Весь континент','overview',()=>{
      closePopup(false,true); fitOverview();
    }));
    map.on('pointerdrag',()=>{overview=false;});
    viewport.addEventListener('wheel',event=>{if(wheelZoom || event.ctrlKey || document.activeElement === viewport) overview=false;},{passive:true});
    viewport.addEventListener('keydown',e=>{if(['+','-','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) overview=false;});
    map.on('pointermove',event=>{
      if(event.dragging) return;
      viewport.style.cursor=markerHits(event.pixel).length ? 'pointer' : '';
    });
    map.on('singleclick',event=>{
      initiator=viewport;
      closeLayers();
      const hits = markerHits(event.pixel);
      if (hits.length === 1) {choose(String(hits[0].getId())); return;}
      if (!hits.length) {closePopup(false,true); return;}
      const points = hits.filter(hit => hit.get('publication')?.kind !== 'route');
      if (points.length === 1 && points[0].get('publication')?.kind === 'event') {
        choose(String(points[0].getId()));
        return;
      }
      closePopup(false,true);
      openPanel('Объекты в этой точке',true);
      for (const hit of hits) {
        const p:Publication | undefined = hit.get('publication');
        const button = make('button','atlas-map-choice',p ? publicationLabels[p.kind] + ' · ' + p.title : hit.get('name_ru'));
        button.type='button';
        button.addEventListener('click',()=>choose(String(hit.getId())));
        popup.append(button);
      }
    });
    container.addEventListener('keydown',onEscape);
  }
  function onEscape(event:KeyboardEvent) {
    if(event.key !== 'Escape') return;
    if(!layersPanel.hidden) {closeLayers(); layersButton.focus();event.stopPropagation();}
    else if (!popup.hidden) {closePopup(true,true);event.stopPropagation();}
  }
  function markerHits(pixel:number[]) {
    return map.getFeaturesAtPixel(pixel,{hitTolerance:7,layerFilter:layer=>layer===atlas.pole || layer===atlas.stations || layer===publications?.layer})
      .filter((feature,index,list)=>list.findIndex(other=>other.getId()===feature.getId())===index);
  }
  async function load() {
    abort?.abort();
    const request = new AbortController();
    abort=request;
    busy.replaceChildren(document.createTextNode('Загрузка карты…')); busy.hidden=false;
    try {
      const [topology,stations] = await Promise.all([readJson(coastUrl,request.signal),readJson(stationsUrl,request.signal)]);
      if (topology.type !== 'Topology' || !topology.objects.coast || stations.type !== 'FeatureCollection') throw new Error('Неизвестная структура карты');
      const coastFeatures = new TopoJSON().readFeatures(topology,{dataProjection:polarCode,featureProjection:polarCode});
      const stationFeatures = new GeoJSON().readFeatures(stations,{dataProjection:'EPSG:4326',featureProjection:polarCode}) as Feature<Point>[];
      if (request.signal.aborted) return;
      atlas.coastSource.clear(true); atlas.coastSource.addFeatures(coastFeatures);
      atlas.stationsSource.clear(true); atlas.stationsSource.addFeatures(stationFeatures);
      busy.hidden=true; loaded=true;
      container.dataset.mapState='ready';
      if (selected) applySelection(selected,pendingFocus,pendingCardFocus);
    } catch (error) {
      if (request.signal.aborted) return;
      loaded=false;
      container.dataset.mapState='error';
      const retry = make('button','atlas-map-retry','Повторить');
      retry.type='button';retry.addEventListener('click',load);
      const catalog = make('a','','Открыть каталог'); catalog.href='/stations/';
      const reload = make('button','atlas-map-retry','Обновить страницу');
      reload.type='button';reload.addEventListener('click',()=>location.reload());
      busy.replaceChildren(make('strong','','Карта не загрузилась'),retry,catalog,reload);
    }
  }

  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  void load();
  return {
    select, selectPublication, resize,
    setVisible(ids:string[] | null) {
      visible = ids === null ? null : new Set(ids);
      atlas.setVisible(ids);
      if (selected && selected!==southPole.id && visible && !visible.has(selected)) closePopup(false,false);
    },
    destroy() {
      abort?.abort(); publicationRequest.abort(); observer.disconnect(); scaleUnits.disconnect();
      container.removeEventListener('keydown',onEscape);
      map.setTarget(undefined); map.dispose();
      container.replaceChildren(); delete container.dataset.mapState;
    }
  };
}
