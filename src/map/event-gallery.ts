import type {EventPhoto} from './publications';

export function eventGallery(title: string, photos: EventPhoto[]) {
  const section = document.createElement('section');
  section.className = 'event-gallery';
  section.setAttribute('aria-label', 'Фотографии события');
  const grid = document.createElement('div');
  grid.className = 'event-gallery-grid';

  const dialog = document.createElement('dialog');
  dialog.className = 'event-viewer';
  dialog.setAttribute('aria-label', 'Фотографии события «' + title + '»');
  const bar = document.createElement('header');
  const heading = document.createElement('strong');
  heading.textContent = title;
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Закрыть';
  close.addEventListener('click', () => dialog.close());
  bar.append(heading, close);

  const figure = document.createElement('figure');
  const image = document.createElement('img');
  const caption = document.createElement('figcaption');
  figure.append(image, caption);
  const controls = document.createElement('div');
  controls.className = 'event-viewer-controls';
  const position = document.createElement('span');
  position.setAttribute('aria-live', 'polite');
  position.setAttribute('aria-atomic', 'true');
  let current = 0;
  let trigger: HTMLButtonElement;
  function show(index: number) {
    current = (index + photos.length) % photos.length;
    const photo = photos[current];
    image.alt = photo.caption || 'Событие «' + title + '», фотография ' + (current + 1);
    image.src = photo.url;
    caption.textContent = photo.caption;
    position.textContent = (current + 1) + ' из ' + photos.length;
  }
  function navigation(step: number, label: string) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.textContent = step < 0 ? '←' : '→';
    button.addEventListener('click', () => show(current + step));
    return button;
  }
  controls.append(navigation(-1, 'Предыдущая фотография'), position, navigation(1, 'Следующая фотография'));
  controls.hidden = photos.length < 2;
  dialog.append(bar, figure, controls);
  dialog.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      show(current + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  });
  dialog.addEventListener('close', () => {
    if (trigger?.isConnected) trigger.focus({preventScroll: true});
  });
  for (const [index, photo] of photos.entries()) {
    const card = document.createElement('figure');
    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.setAttribute('aria-label', 'Открыть фотографию ' + (index + 1) + (photo.caption ? ' — ' + photo.caption : ''));
    const preview = document.createElement('img');
    preview.src = photo.url;
    preview.alt = '';
    preview.loading = 'lazy';
    thumb.append(preview);
    card.append(thumb);
    if (photo.caption) {
      const label = document.createElement('figcaption');
      label.textContent = photo.caption;
      card.append(label);
    }
    thumb.addEventListener('click', () => {
      trigger = thumb;
      show(index);
      dialog.showModal();
      close.focus({preventScroll: true});
    });
    grid.append(card);
  }
  section.append(grid, dialog);
  return section;
}
