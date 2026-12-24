import { Enums, eventTarget } from '@cornerstonejs/core';
import { annotation } from '@cornerstonejs/tools';
import installTmtvEllipseInteraction from './installTmtvEllipseInteraction';

jest.mock('@cornerstonejs/core', () => ({
  Enums: { Events: { ELEMENT_DISABLED: 'viewport-disabled' } },
  eventTarget: new EventTarget(),
}));
jest.mock('@cornerstonejs/tools', () => ({
  annotation: { state: { removeAnnotation: jest.fn() } },
}));

// 2026-12-24 模拟 Cornerstone 椭圆的激活、完成与取消入口。
function startEdit(newAnnotation: boolean) {
  const element = document.createElement('div');
  let locked = false;
  const release = () => {
    locked = false;
  };
  const lock = () => {
    locked = true;
  };
  const tool = {
    isDrawing: newAnnotation,
    editData: { newAnnotation, annotation: { annotationUID: 'ellipse' } },
    _activateDraw: jest.fn(lock),
    _activateModify: jest.fn(lock),
    _deactivateDraw: jest.fn(release),
    _deactivateModify: jest.fn(release),
    onSetToolPassive: jest.fn(),
    onSetToolDisabled: jest.fn(),
    cancel: jest.fn(function () {
      if (!this.isDrawing) return;
      this.isDrawing = false;
      expect(this.editData.newAnnotation).toBe(false);
      this._deactivateDraw(element);
      this._deactivateModify(element);
    }),
  };
  const dispose = installTmtvEllipseInteraction(tool);
  Reflect.apply(newAnnotation ? tool._activateDraw : tool._activateModify, tool, [element]);
  expect(locked).toBe(true);
  return { element, tool, dispose, isLocked: () => locked };
}

beforeEach(() => jest.clearAllMocks());

it.each(['blur', 'pointercancel', 'tool switch', 'other viewport', 'viewport removal', 'mode exit'])(
  'releases the viewport and removes the draft after %s',
  reason => {
    const { element, tool, dispose, isLocked } = startEdit(true);
    try {
      const removeViewport = (removed: HTMLDivElement) =>
        eventTarget.dispatchEvent(
          new CustomEvent(Enums.Events.ELEMENT_DISABLED, { detail: { element: removed } })
        );
      removeViewport(document.createElement('div'));
      expect(isLocked()).toBe(true);

      if (reason === 'blur') window.dispatchEvent(new Event('blur'));
      if (reason === 'pointercancel') element.dispatchEvent(new Event('pointercancel'));
      if (reason === 'tool switch') tool.onSetToolPassive();
      if (reason === 'other viewport') {
        const otherViewport = document.createElement('div');
        otherViewport.dataset.viewportid = 'baselinePTAxial';
        document.body.appendChild(otherViewport);
        try {
          otherViewport.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        } finally {
          otherViewport.remove();
        }
      }
      if (reason === 'viewport removal') removeViewport(element);
      if (reason === 'mode exit') dispose();

      expect(isLocked()).toBe(false);
      expect(tool.editData).toBeNull();
      expect(annotation.state.removeAnnotation).toHaveBeenCalledWith('ellipse');
      window.dispatchEvent(new Event('blur'));
      removeViewport(element);
      expect(tool.cancel).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  }
);

it('releases an existing ellipse selected but not yet dragged without deleting it', () => {
  const { tool, dispose, isLocked } = startEdit(false);
  try {
    tool.onSetToolDisabled();
    expect(isLocked()).toBe(false);
    expect(annotation.state.removeAnnotation).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it('drops interruption listeners after normal completion', () => {
  const { element, tool, dispose } = startEdit(true);
  try {
    Reflect.apply(tool._deactivateDraw, tool, [element]);
    window.dispatchEvent(new Event('blur'));
    expect(tool.cancel).not.toHaveBeenCalled();
    expect(annotation.state.removeAnnotation).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});
