// 2026-12-09 功能说明：通过预设或自定义上限设置 PET 灰阶显示范围。

import React, { useState, useEffect, useCallback, useRef } from 'react';
import PropTypes from 'prop-types';
import { Popover, PopoverTrigger, PopoverContent, Button, Icons } from '@ohif/ui-next';
import { cache, BaseVolumeViewport, utilities } from '@cornerstonejs/core';
import { DEFAULT_PET_SUV_VOI_RANGE, HEAD_SUV_UPPER } from '../utils/defaultPetVoiRange';
import comparison from '../services/TMTVComparisonService';

type SuvPreset = { id: string; label: string; upper: number };
const RED_HOT = 'red_hot';
const HEAD_RED_HOT = 'tmtv_head_red_hot';
const SUV_PRESETS: SuvPreset[] = [
  { id: 'body', label: 'Body', upper: DEFAULT_PET_SUV_VOI_RANGE.upper },
  { id: 'head', label: 'Head', upper: HEAD_SUV_UPPER },
];

/** 2026-12-09 功能说明：将旧 Head 色表中 SUV 0–10 对应的颜色映射到新窗值，保留橙红高值端。 */
function getHeadRedHot() {
  const { getColormap, registerColormap } = utilities.colormap;
  if (getColormap(HEAD_RED_HOT)) return HEAD_RED_HOT;

  const source = getColormap(RED_HOT);
  const points: number[] | undefined = source?.RGBPoints;
  // 旧 Head 的 W=20、L=10 经 LINEAR 换算后的显示上限为 19。
  const cutoff = HEAD_SUV_UPPER / 19;
  if (!points) return;
  const index = points.findIndex((value, i) => i % 4 === 0 && value >= cutoff);
  if (index < 4) return;

  const rgbPoints = points.slice(0, index).map((value, i) => (i % 4 === 0 ? value / cutoff : value));
  const fraction = (cutoff - points[index - 4]) / (points[index] - points[index - 4]);
  const lastColor = points.slice(index + 1, index + 4).map((value, channel) => {
    const previous = points[index - 3 + channel];
    return previous + (value - previous) * fraction;
  });
  rgbPoints.push(1, ...lastColor);
  registerColormap({ ...source, Name: HEAD_RED_HOT, name: HEAD_RED_HOT, RGBPoints: rgbPoints });
  return HEAD_RED_HOT;
}

/** 2026-12-09 功能说明：将 0 和所选 SUV 上限直接用作各 PET 图层的灰阶端点。 */
function applySuvThresholdToAll(preset: SuvPreset, cornerstoneViewportService, toolGroupService) {
  const isHead = preset.id === 'head';
  const toolGroupNames = ['ctToolGroup', 'ptToolGroup', 'fusionToolGroup', 'mipToolGroup'];

  for (const toolGroupName of toolGroupNames) {
    try {
      const toolGroup = toolGroupService.getToolGroup(toolGroupName);
      if (!toolGroup) continue;

      const viewportIds = toolGroup.getViewportIds();

      for (const viewportId of viewportIds) {
        try {
          const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
          if (!(viewport instanceof BaseVolumeViewport)) continue;

          const ptVolumeId = getPTVolumeId(viewport);
          if (!ptVolumeId) continue;

          if (toolGroupName === 'fusionToolGroup') {
            const currentColormap = viewport.getProperties(ptVolumeId)?.colormap?.name;
            let nextColormap: string | undefined;
            if (isHead && currentColormap === RED_HOT) {
              nextColormap = getHeadRedHot();
            } else if (!isHead && currentColormap === HEAD_RED_HOT) {
              nextColormap = RED_HOT;
            }
            if (nextColormap) {
              // 只替换色表，保留融合图层当前的透明度曲线和强度阈值。
              viewport.setProperties({ colormap: { name: nextColormap } }, ptVolumeId, true);
            }
          }

          viewport.setProperties({ voiRange: { lower: 0, upper: preset.upper } }, ptVolumeId);
          viewport.render();
        } catch (e) {
          // 忽略无效视口
        }
      }
    } catch (e) {
      // 忽略无效 toolGroup
    }
  }
}

/** 2026-12-09 功能说明：在融合视口中定位 PET 图层，避免将 SUV 范围应用到 CT。 */
function getPTVolumeId(viewport: BaseVolumeViewport) {
  return viewport
    .getAllVolumeIds()
    ?.find(volumeId => cache.getVolume(volumeId)?.metadata?.Modality === 'PT');
}

function SuvThresholdMenu({ commandsManager, servicesManager, ...props }) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [currentPreset, setCurrentPreset] = useState<SuvPreset | null>(null);
  const [customSuvValue, setCustomSuvValue] = useState('');
  const [showCustomInput, setShowCustomInput] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const { cornerstoneViewportService, viewportGridService, toolGroupService } =
    servicesManager.services;

  /** 2026-12-10 功能说明：从活动视口或同侧 PET 读取实际端点，让 CT 活动时也能显示首屏预设。 */
  const refreshCurrentPreset = useCallback(() => {
    let preset: SuvPreset | null = null;
    try {
      const { activeViewportId, viewports } = viewportGridService.getState();
      const side = comparison.getSideForViewportId(activeViewportId);
      const otherIds = Array.from(viewports?.keys() ?? []).filter(
        (id: string) => id !== activeViewportId && comparison.getSideForViewportId(id) === side
      );
      for (const id of [activeViewportId, ...otherIds]) {
        const viewport = id && cornerstoneViewportService.getCornerstoneViewport(id);
        if (!(viewport instanceof BaseVolumeViewport)) continue;
        const ptVolumeId = getPTVolumeId(viewport);
        const range = ptVolumeId && viewport.getProperties(ptVolumeId)?.voiRange;
        if (!range) continue;
        if (
          Math.abs(range.lower) < 1e-6 &&
          Number.isFinite(range.upper) &&
          range.upper > 0
        ) {
          preset = SUV_PRESETS.find(({ upper }) => Math.abs(upper - range.upper) < 1e-6) ?? {
            id: 'custom',
            label: 'Custom',
            upper: range.upper,
          };
        }
        break;
      }
    } catch {
      // 切换布局时活动视口可能已销毁。
    }
    setCurrentPreset(preset);
  }, [cornerstoneViewportService, viewportGridService]);

  useEffect(() => {
    refreshCurrentPreset();
  }, [refreshCurrentPreset]);

  // 2026-08-31 功能说明：对比模式切换 active viewport 后刷新 SUV 阈值菜单状态。
  useEffect(() => {
    const eventName = viewportGridService?.EVENTS?.ACTIVE_VIEWPORT_ID_CHANGED;
    if (!eventName || !viewportGridService?.subscribe) {
      return;
    }

    const subscription = viewportGridService.subscribe(eventName, refreshCurrentPreset);
    return () => {
      try {
        subscription?.unsubscribe?.();
      } catch {
        // ignore cleanup errors
      }
    };
  }, [refreshCurrentPreset, viewportGridService]);

  useEffect(() => {
    if (showCustomInput) inputRef.current?.focus();
  }, [showCustomInput]);

  const handleCustomClick = () => {
    setShowCustomInput(true);
    setCustomSuvValue('');
  };

  /** 2026-12-09 功能说明：自定义数值直接作为灰阶上限，支持小数并拒绝非正的输入。 */
  const handleCustomConfirm = () => {
    const upper = Number(customSuvValue);
    if (!Number.isFinite(upper) || upper <= 0) {
      return;
    }

    handleSelectPreset({ id: 'custom', label: 'Custom', upper });
  };

  /** 2026-12-09 功能说明：用同一入口应用预设与自定义范围。 */
  const handleSelectPreset = (preset: SuvPreset) => {
    setShowCustomInput(false);
    applySuvThresholdToAll(preset, cornerstoneViewportService, toolGroupService);
    setCurrentPreset(preset);
    setIsMenuOpen(false);
  };

  // 关闭菜单时重置自定义输入状态
  const handleOpenChange = open => {
    setIsMenuOpen(open);
    if (open) {
      refreshCurrentPreset();
    } else {
      setShowCustomInput(false);
      setCustomSuvValue('');
    }
  };

  return (
    <div
      id="SuvThresholdMenu"
      data-cy="SuvThresholdMenu"
    >
      <Popover
        open={isMenuOpen}
        onOpenChange={handleOpenChange}
      >
        <PopoverTrigger asChild>
          <div className="flex h-[56px] flex-col items-center justify-between gap-0 py-1">
            <Button
              variant="ghost"
              size="icon"
              className={`text-foreground/80 hover:bg-background hover:text-highlight inline-flex h-10 w-10 items-center justify-center rounded-lg`}
              aria-label="SUV Threshold"
            >
              <Icons.ByName
                name="Threshold"
                className="h-7 w-7"
              />
            </Button>
            <span className="whitespace-nowrap text-[12px] leading-tight text-white">SUV阈值</span>
          </div>
        </PopoverTrigger>
        <PopoverContent
          className="w-48 rounded-lg border-none p-1 shadow-lg"
          align="center"
          sideOffset={8}
          onPointerDown={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
        >
          <div className="flex flex-col gap-0.5">
            {SUV_PRESETS.map(preset => (
              <Button
                key={preset.id}
                variant="ghost"
                className={`hover:bg-primary-dark flex h-9 w-full items-center justify-between px-3 py-1.5 text-sm ${
                  currentPreset?.id === preset.id
                    ? 'text-common-bright bg-primary/20'
                    : 'text-gray-400'
                }`}
                onClick={() => handleSelectPreset(preset)}
                onPointerDown={e => e.stopPropagation()}
              >
                <span>{preset.label}</span>
                <span className="text-xs text-gray-500">SUV 0–{preset.upper}</span>
              </Button>
            ))}
            {/* 自定义选项 */}
            {!showCustomInput ? (
              <Button
                variant="ghost"
                className={`hover:bg-primary-dark flex h-9 w-full items-center justify-between px-3 py-1.5 text-sm ${
                  currentPreset?.id === 'custom'
                    ? 'text-common-bright bg-primary/20'
                    : 'text-gray-400'
                }`}
                onClick={handleCustomClick}
                onPointerDown={e => e.stopPropagation()}
              >
                <span>Custom</span>
                <span className="text-xs text-gray-500">
                  {currentPreset?.id === 'custom' ? `SUV 0–${currentPreset.upper}` : ''}
                </span>
              </Button>
            ) : (
              <div className="flex items-center gap-1 px-2 py-1.5">
                <span className="whitespace-nowrap text-xs text-gray-400">SUV上限</span>
                <input
                  ref={inputRef}
                  type="number"
                  aria-label="SUV显示上限"
                  min="0"
                  step="any"
                  value={customSuvValue}
                  onChange={e => setCustomSuvValue(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleCustomConfirm();
                    } else if (e.key === 'Escape') {
                      setShowCustomInput(false);
                      setCustomSuvValue('');
                    }
                  }}
                  className="focus:border-highlight h-7 w-16 rounded border border-white/20 bg-black/30 px-1.5 text-xs text-white outline-none"
                  placeholder="0.0"
                />
                <button
                  type="button"
                  className="text-highlight hover:bg-primary-dark h-7 min-w-[44px] shrink-0 rounded px-2 text-xs"
                  onClick={e => {
                    e.stopPropagation();
                    e.preventDefault();
                    handleCustomConfirm();
                  }}
                  onPointerDown={e => e.stopPropagation()}
                  onMouseDown={e => e.stopPropagation()}
                >
                  确定
                </button>
              </div>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

SuvThresholdMenu.propTypes = {
  commandsManager: PropTypes.object,
  servicesManager: PropTypes.object,
};

export default SuvThresholdMenu;
