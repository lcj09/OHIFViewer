import { cache } from '@cornerstonejs/core';
import comparison from '../services/TMTVComparisonService';
import { getDefaultPetSuvVoiRange } from './defaultPetVoiRange';
import getDefaultFusionColormap, { HOT_METAL_STYLE_NAME } from './getDefaultFusionColormap';

const petToolGroups = new Set(['ptToolGroup', 'fusionToolGroup', 'mipToolGroup']);

/** 2026-12-24 功能说明：首次绑定应用 PET 预设，对比布局恢复时保留已保存的窗位。 */
export default function installPetDisplayDefaultsOnLoad(
  { cornerstoneViewportService, displaySetService },
  metadataProvider
) {
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  let disposed = false;

  const applyDefaults = (viewportId: string, viewportInfo, lutPresentation) => {
    pending.delete(viewportId);
    if (disposed || cornerstoneViewportService.getViewportInfo(viewportId) !== viewportInfo) return;
    const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
    const ptVolumeId = viewport?.getAllVolumeIds?.()?.find(
      id => cache.getVolume(id)?.metadata?.Modality === 'PT'
    );
    if (!ptVolumeId) return;

    const data = viewportInfo.getViewportData()?.data;
    const petData = Array.isArray(data) && data.find(entry => entry.volume?.volumeId === ptVolumeId);
    const displaySet = petData && displaySetService.getDisplaySetByUID(petData.displaySetInstanceUID);
    const imageId = cache.getVolume(ptVolumeId)?.imageIds?.[0];
    const instance = !displaySet && imageId ? metadataProvider.get('instance', imageId) : undefined;
    const series = displaySet || instance;
    const properties = viewport.getProperties(ptVolumeId);
    let changed = false;

    if (viewportInfo.getToolGroupId() === 'fusionToolGroup') {
      const currentName = properties?.colormap?.name;
      const colormap = getDefaultFusionColormap(series);
      const hasFusionPalette = currentName === 'red_hot' || currentName === HOT_METAL_STYLE_NAME;
      if (
        currentName !== colormap.name &&
        (!currentName || currentName === 'Grayscale' || hasFusionPalette)
      ) {
        // 已有融合色表时，仅替换 RGB 曲线，保留现存透明度。
        viewport.setProperties(
          { colormap: hasFusionPalette ? { name: colormap.name } : colormap },
          ptVolumeId,
          true
        );
        changed = true;
      }
    }

    const suvbw = imageId && metadataProvider.get('scalingModule', imageId)?.suvbw;
    const savedProperties = lutPresentation?.properties;
    const savedRange = savedProperties instanceof Map && savedProperties.get(ptVolumeId)?.voiRange;
    const range = savedRange || getDefaultPetSuvVoiRange(series, suvbw);
    const currentRange = properties?.voiRange;
    if (range && (currentRange?.lower !== range.lower || currentRange?.upper !== range.upper)) {
      if (viewportInfo.getViewportOptions?.()?.customViewportProps?.tmtvComparisonSide) {
        viewport.setProperties({ voiRange: range }, ptVolumeId, true);
        if (viewport.getVolumeId?.() === ptVolumeId) {
          viewport.element?.dispatchEvent(
            new CustomEvent('TMTV_ONE_UP_VOI_RESTORED', { detail: { range } })
          );
        }
      } else {
        viewport.setProperties({ voiRange: range }, ptVolumeId);
      }
      changed = true;
    }
    if (changed) viewport.render();
  };

  const { unsubscribe } = cornerstoneViewportService.subscribe(
    cornerstoneViewportService.EVENTS.VIEWPORT_VOLUMES_CHANGED,
    ({ viewportInfo, lutPresentation }) => {
      if (disposed || !petToolGroups.has(viewportInfo?.getToolGroupId())) return;
      const viewportId = viewportInfo.getViewportId();
      const previous = pending.get(viewportId);
      if (previous !== undefined) clearTimeout(previous);

      // Cornerstone 先安排初始窗值和色表，随后才发布图层绑定事件。
      comparison.setInitialPetVoiPending(viewportId, true);
      const timer = setTimeout(() => {
        try {
          applyDefaults(viewportId, viewportInfo, lutPresentation);
        } catch (error) {
          console.warn('[TMTV] 无法应用 PET 首屏显示预设', error);
        } finally {
          comparison.setInitialPetVoiPending(viewportId, false);
        }
      }, 0);
      pending.set(viewportId, timer);
    }
  );

  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    pending.forEach((timer, viewportId) => {
      clearTimeout(timer);
      comparison.setInitialPetVoiPending(viewportId, false);
    });
    pending.clear();
  };
}
