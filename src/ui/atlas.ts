import catalog from '../../data/catalog.json';
export const data = catalog;
export const base = '/data/releases/' + data.release_id;
const regions = new Intl.DisplayNames('ru', {type:'region'});
export const countryName = (code:string) => regions.of(code) || code;
export const operatorName = (id:string) => data.operators.find(o => o.id===id)?.name || id;
export const seasonNames:Record<string,string> = {year_round:'Круглогодичная',seasonal:'Сезонная',unknown:'Сезонность неизвестна'};
export const statusNames:Record<string,string> = {open:'Открыта',temporarily_closed:'Временно закрыта',closed:'Закрыта',unknown:'Состояние неизвестно'};
export function dateRu(value?:string|null) {
  if (!value) return 'Дата не установлена';
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return value;
  return new Intl.DateTimeFormat('ru',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(value));
}
export function coordinate(c:number,lat:boolean) {
  return Math.abs(c).toLocaleString('ru',{maximumFractionDigits:4})+'° '+ (lat ? (c<0?'ю. ш.':'с. ш.') : (c<0?'з. д.':'в. д.'));
}
export const ordered = [...data.stations].sort((a,b)=> Number(b.featured)-Number(a.featured)||a.name_ru.localeCompare(b.name_ru,'ru'));
