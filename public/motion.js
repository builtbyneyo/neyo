const timers = new WeakMap();

export function motionReduced() {
  if (document.documentElement.dataset.reduceMotion === "true") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function showMotion(el) {
  if (!el) return;
  const pending = timers.get(el);
  if (pending) {
    clearTimeout(pending);
    timers.delete(el);
  }
  el.hidden = false;
  el.classList.remove("motion-leave");
  if (motionReduced()) {
    el.classList.remove("motion-enter");
    return;
  }
  el.classList.add("motion-enter");
  requestAnimationFrame(() => {
    requestAnimationFrame(() => el.classList.remove("motion-enter"));
  });
}

export function hideMotion(el, ms) {
  if (!el || el.hidden) return;
  const pending = timers.get(el);
  if (pending) clearTimeout(pending);
  if (motionReduced()) {
    el.classList.remove("motion-enter", "motion-leave");
    el.hidden = true;
    timers.delete(el);
    return;
  }
  el.classList.remove("motion-enter");
  el.classList.add("motion-leave");
  const timer = setTimeout(() => {
    el.hidden = true;
    el.classList.remove("motion-leave");
    timers.delete(el);
  }, ms);
  timers.set(el, timer);
}

export function isMotionOpen(el) {
  return Boolean(el) && !el.hidden && !el.classList.contains("motion-leave");
}
