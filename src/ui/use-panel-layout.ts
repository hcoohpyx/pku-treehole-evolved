import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';

export interface LauncherPosition {
  x: number;
  y: number;
}
const SIZE = 64;
const MARGIN = 12;
const clamp = (value: number, max = 1) => Math.max(0, Math.min(max, value));

/** Separate dragging from activation. Store viewport-relative positions so a
 * resized window or another display cannot strand the launcher off-screen. */
export function usePanelLayout(
  isOpen: Ref<boolean>,
  savedPosition: () => LauncherPosition | undefined,
  save: (position: LauncherPosition) => void,
) {
  const viewport = ref({ width: window.innerWidth, height: window.innerHeight });
  const position = ref<LauncherPosition>({ x: 1, y: 1 });
  const dragging = ref(false);
  const launcher = ref<HTMLButtonElement>();
  let gesture:
    { id: number; x: number; y: number; left: number; top: number } | undefined;
  let suppressClick = false;
  let suppressTimer: ReturnType<typeof setTimeout> | undefined;
  const travel = computed(() => ({
    x: Math.max(0, viewport.value.width - SIZE - 2 * MARGIN),
    y: Math.max(0, viewport.value.height - SIZE - 2 * MARGIN),
  }));
  const launcherStyle = computed(() => ({
    left: `${MARGIN + position.value.x * travel.value.x}px`,
    top: `${MARGIN + position.value.y * travel.value.y}px`,
  }));
  watch(
    savedPosition,
    (value) => {
      if (value && Number.isFinite(value.x) && Number.isFinite(value.y) && !gesture)
        position.value = { x: clamp(value.x), y: clamp(value.y) };
    },
    { immediate: true },
  );

  function syncDock() {
    const root = document.documentElement;
    const narrow = viewport.value.width <= 760;
    root.classList.toggle('pte-panel-open', isOpen.value);
    root.style.setProperty(
      '--pte-dock-width',
      `${isOpen.value && !narrow ? 390 : 0}px`,
    );
    root.style.setProperty(
      '--pte-dock-height',
      `${isOpen.value && narrow ? Math.min(400, Math.round(viewport.value.height * 0.5)) : 0}px`,
    );
  }
  function resize() {
    viewport.value = { width: window.innerWidth, height: window.innerHeight };
    syncDock();
  }
  watch(isOpen, syncDock, { flush: 'sync' });
  function pointerDown(event: PointerEvent) {
    if (event.button !== 0 || event.isPrimary === false || gesture) return;
    suppressClick = false;
    clearTimeout(suppressTimer);
    gesture = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: position.value.x * travel.value.x,
      top: position.value.y * travel.value.y,
    };
    launcher.value?.setPointerCapture(event.pointerId);
  }
  function pointerMove(event: PointerEvent) {
    if (!gesture || gesture.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x,
      dy = event.clientY - gesture.y;
    if (!dragging.value && Math.hypot(dx, dy) < 6) return;
    dragging.value = true;
    position.value = {
      x: travel.value.x ? clamp(gesture.left + dx, travel.value.x) / travel.value.x : 0,
      y: travel.value.y ? clamp(gesture.top + dy, travel.value.y) / travel.value.y : 0,
    };
  }
  function pointerEnd(event: PointerEvent) {
    if (!gesture || gesture.id !== event.pointerId) return;
    const moved = dragging.value;
    gesture = undefined;
    dragging.value = false;
    if (launcher.value?.hasPointerCapture(event.pointerId))
      launcher.value.releasePointerCapture(event.pointerId);
    if (moved) {
      save({ ...position.value });
      suppressClick = true;
      suppressTimer = setTimeout(() => {
        suppressClick = false;
      }, 400);
    }
  }
  function activate(event: MouseEvent) {
    // Keyboard activation (detail=0) must still work after a pointer drag.
    if (suppressClick && event.detail !== 0) {
      event.preventDefault();
      suppressClick = false;
      return;
    }
    isOpen.value = true;
  }
  function keydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && isOpen.value) {
      isOpen.value = false;
      // Launcher is recreated by v-if; focus after Vue's DOM update.
      queueMicrotask(() => launcher.value?.focus());
    }
  }
  onMounted(() => {
    document.documentElement.classList.add('pte-enhanced');
    resize();
    window.addEventListener('resize', resize);
    document.addEventListener('keydown', keydown);
  });
  onBeforeUnmount(() => {
    clearTimeout(suppressTimer);
    window.removeEventListener('resize', resize);
    document.removeEventListener('keydown', keydown);
    document.documentElement.classList.remove('pte-enhanced', 'pte-panel-open');
    document.documentElement.style.removeProperty('--pte-dock-width');
    document.documentElement.style.removeProperty('--pte-dock-height');
  });
  return {
    launcher,
    launcherStyle,
    dragging,
    pointerDown,
    pointerMove,
    pointerEnd,
    activate,
  };
}
