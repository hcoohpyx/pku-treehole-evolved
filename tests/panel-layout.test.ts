import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import { usePanelLayout } from '../src/ui/use-panel-layout';

let app: ReturnType<typeof createApp> | undefined;
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function setup(position = { x: 1, y: 1 }) {
  const save = vi.fn();
  let layout!: ReturnType<typeof usePanelLayout>;
  const isOpen = ref(false);
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    setup() {
      layout = usePanelLayout(isOpen, () => position, save);
      return () =>
        h('button', { ref: layout.launcher, style: layout.launcherStyle.value });
    },
  });
  app.mount(host);
  const button = host.querySelector('button')!;
  button.setPointerCapture = vi.fn();
  button.hasPointerCapture = () => true;
  button.releasePointerCapture = vi.fn();
  return { layout, isOpen, save, button };
}
const pointer = (x: number, y: number, type = 'pointermove') =>
  ({
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: x,
    clientY: y,
    type,
  }) as PointerEvent;

describe('launcher and dock', () => {
  it('separates dragging from clicks and persists bounded relative coordinates', () => {
    const { layout, isOpen, save } = setup();
    layout.pointerDown(pointer(900, 600, 'pointerdown'));
    layout.pointerMove(pointer(10, 20));
    layout.pointerEnd(pointer(10, 20, 'pointerup'));
    expect(save).toHaveBeenCalledTimes(1);
    const saved = save.mock.calls[0]![0];
    expect(saved.x).toBeGreaterThanOrEqual(0);
    expect(saved.x).toBeLessThanOrEqual(1);
    layout.activate(new MouseEvent('click', { detail: 1 }));
    expect(isOpen.value).toBe(false);
    layout.activate(new MouseEvent('click', { detail: 1 }));
    expect(isOpen.value).toBe(true);
  });
  it('keeps tiny pointer movement clickable without saving a drag', () => {
    const { layout, isOpen, save } = setup();
    layout.pointerDown(pointer(500, 500));
    layout.pointerMove(pointer(502, 503));
    layout.pointerEnd(pointer(502, 503));
    layout.activate(new MouseEvent('click', { detail: 1 }));
    expect(isOpen.value).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });
  it('supports keyboard activation and Escape, and cleans up page reservation', async () => {
    const { layout, isOpen } = setup();
    layout.activate(new MouseEvent('click', { detail: 0 }));
    expect(document.documentElement.style.getPropertyValue('--pte-dock-width')).toBe(
      '390px',
    );
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    expect(isOpen.value).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--pte-dock-width')).toBe(
      '0px',
    );
    app?.unmount();
    app = undefined;
    expect(document.documentElement.classList.contains('pte-enhanced')).toBe(false);
  });
  it('switches to a bottom dock on narrow screens and re-bounds the launcher on resize', () => {
    const { isOpen, layout } = setup({ x: 1, y: 1 });
    isOpen.value = true;
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 700);
    window.dispatchEvent(new Event('resize'));
    expect(document.documentElement.style.getPropertyValue('--pte-dock-height')).toBe(
      '350px',
    );
    expect(document.documentElement.style.getPropertyValue('--pte-dock-width')).toBe(
      '0px',
    );
    expect(parseFloat(layout.launcherStyle.value.left)).toBeLessThan(400 - 64);
    expect(parseFloat(layout.launcherStyle.value.top)).toBeLessThan(700 - 64);
  });
});
