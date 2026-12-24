import { Enums, eventTarget } from '@cornerstonejs/core';
import { annotation } from '@cornerstonejs/tools';

/** 2026-12-24 功能说明：椭圆绘制或编辑被中断时释放 Cornerstone 的全局交互锁。 */
export default function installTmtvEllipseInteraction(tool) {
  let activeElement: HTMLDivElement | undefined;
  const original = {
    _activateDraw: tool._activateDraw,
    _activateModify: tool._activateModify,
    _deactivateDraw: tool._deactivateDraw,
    _deactivateModify: tool._deactivateModify,
    onSetToolPassive: tool.onSetToolPassive,
    onSetToolDisabled: tool.onSetToolDisabled,
  };

  function detach() {
    if (!activeElement) return;
    activeElement.removeEventListener('pointercancel', cancel);
    activeElement = undefined;
    document.removeEventListener('pointerdown', onOtherViewportPressed, true);
    window.removeEventListener('blur', cancel);
    eventTarget.removeEventListener(Enums.Events.ELEMENT_DISABLED, onElementDisabled);
  }

  function cancel() {
    const element = activeElement;
    const edit = tool.editData;
    detach();
    if (!element) return;
    if (!edit) {
      tool._deactivateDraw(element);
      tool._deactivateModify(element);
      tool.isDrawing = false;
      return;
    }

    const draft = edit.newAnnotation;
    // 原生 cancel 会为新标注发出完成事件，被中断的草稿不进入测量列表。
    edit.newAnnotation = false;
    // 选中已有椭圆会锁定交互，等首次拖动才设置 isDrawing；取消也要处理尚未拖动的情况。
    tool.isDrawing = true;
    try {
      tool.cancel(element);
    } finally {
      tool.editData = null;
      if (draft) {
        tool.memo = null;
        tool._throttledCalculateCachedStats?.cancel?.();
        annotation.state.removeAnnotation(edit.annotation.annotationUID);
      } else {
        tool.doneEditMemo?.();
      }
    }
  }

  function onElementDisabled(event: Event) {
    if ((event as CustomEvent)?.detail?.element === activeElement) cancel();
  }

  function onOtherViewportPressed(event: PointerEvent) {
    const target = event.target;
    if (
      target instanceof Element &&
      !activeElement?.contains(target) &&
      target.closest('[data-viewportid]')
    ) {
      cancel();
    }
  }

  for (const key of ['_activateDraw', '_activateModify'] as const) {
    tool[key] = function (element: HTMLDivElement) {
      original[key].call(this, element);
      detach();
      activeElement = element;
      element.addEventListener('pointercancel', cancel);
      document.addEventListener('pointerdown', onOtherViewportPressed, true);
      window.addEventListener('blur', cancel);
      eventTarget.addEventListener(Enums.Events.ELEMENT_DISABLED, onElementDisabled);
    };
  }
  for (const key of ['_deactivateDraw', '_deactivateModify'] as const) {
    tool[key] = function (element: HTMLDivElement) {
      if (element === activeElement) detach();
      return original[key].call(this, element);
    };
  }
  for (const key of ['onSetToolPassive', 'onSetToolDisabled'] as const) {
    tool[key] = function (...args) {
      cancel();
      return original[key]?.apply(this, args);
    };
  }

  return () => {
    try {
      cancel();
    } finally {
      tool._throttledCalculateCachedStats?.cancel?.();
      for (const [key, method] of Object.entries(original)) {
        if (method) tool[key] = method;
        else delete tool[key];
      }
    }
  };
}
