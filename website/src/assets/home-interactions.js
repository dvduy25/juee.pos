const masthead = document.querySelector('.masthead');
const gallery = document.querySelector('.hero-visual');
let lastScroll = Math.max(0, window.scrollY);
let directionStart = lastScroll;
let direction = 0;
let scrollFrame = 0;

function updateHeader() {
  scrollFrame = 0;
  const position = Math.max(0, window.scrollY);
  const movement = Math.sign(position - lastScroll);
  if (movement && movement !== direction) {
    direction = movement;
    directionStart = lastScroll;
  }
  const headerHeight = masthead.offsetHeight;
  const posterBounds = gallery.getBoundingClientRect();
  const coversPoster = posterBounds.top < headerHeight && posterBounds.bottom > 0;
  masthead.classList.toggle('masthead-raised', position > 12);
  masthead.classList.toggle('masthead-over-poster', coversPoster);
  if (position <= headerHeight || (direction < 0 && directionStart - position >= 8)) {
    masthead.classList.remove('masthead-away');
  } else if (direction > 0 && position - directionStart >= 14) {
    masthead.classList.add('masthead-away');
  }
  lastScroll = position;
}

function scheduleHeader() {
  if (!scrollFrame) scrollFrame = requestAnimationFrame(updateHeader);
}

window.addEventListener('scroll', scheduleHeader, { passive: true });
window.addEventListener('resize', scheduleHeader);
updateHeader();

const posters = Array.from(gallery.querySelectorAll('.hero-poster'));
const dots = Array.from(gallery.querySelectorAll('.poster-dot'));
const controls = gallery.querySelector('.poster-controls');
const playback = gallery.querySelector('.poster-playback');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const english = document.documentElement.lang === 'en';
let current = 0;
let paused = reducedMotion.matches;
let hovering = false;
let inView = true;
let timer;

function schedulePoster() {
  clearTimeout(timer);
  if (paused || hovering || !inView || document.hidden || gallery.matches(':focus-within')) return;
  timer = setTimeout(() => showPoster((current + 1) % posters.length), 5400);
}

function showPoster(index) {
  posters[current].classList.remove('is-active');
  posters[current].setAttribute('aria-hidden', 'true');
  dots[current].setAttribute('aria-current', 'false');
  current = index;
  posters[current].classList.add('is-active');
  posters[current].removeAttribute('aria-hidden');
  dots[current].setAttribute('aria-current', 'true');
  schedulePoster();
}

function updatePlayback() {
  const label = paused ? (english ? 'Play slideshow' : 'Phát ảnh tự động') :
    (english ? 'Pause slideshow' : 'Tạm dừng chuyển ảnh');
  playback.setAttribute('aria-label', label);
  playback.title = label;
  playback.classList.toggle('poster-paused', paused);
  schedulePoster();
}

dots.forEach((button, index) => button.addEventListener('click', () => showPoster(index)));
playback.addEventListener('click', () => { paused = !paused; updatePlayback(); });
gallery.addEventListener('pointerenter', event => { hovering = event.pointerType === 'mouse'; schedulePoster(); });
gallery.addEventListener('pointerleave', () => { hovering = false; schedulePoster(); });
gallery.addEventListener('focusin', schedulePoster);
gallery.addEventListener('focusout', () => requestAnimationFrame(schedulePoster));
document.addEventListener('visibilitychange', schedulePoster);
reducedMotion.addEventListener('change', event => { paused = event.matches; updatePlayback(); });
if ('IntersectionObserver' in window) {
  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    schedulePoster();
  }, { threshold: .15 }).observe(gallery);
}
controls.hidden = false;
updatePlayback();
