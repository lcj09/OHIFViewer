import React from 'react';
import { ToggleGroup, ToggleGroupItem } from '@ohif/ui-next';
import { Icons } from '@ohif/ui-next';
import { actionIcon, viewPreset } from './types';

function PanelStudyBrowserHeader({
  viewPresets,
  updateViewPresetValue,
  actionIcons,
  updateActionIconValue,
  showViewPresets = true,
  showActionIcons = true,
  viewOptionsDropdown,
}: {
  viewPresets: viewPreset[];
  updateViewPresetValue: (viewPreset: viewPreset) => void;
  actionIcons: actionIcon[];
  updateActionIconValue: (actionIcon: actionIcon) => void;
  // 2026-12-04 功能说明：false 时不渲染视图切换按钮（列表/缩略图 ToggleGroup）。
  // 屏蔽入口（基础查看器与 tmtv 全局生效）在 PanelStudyBrowser 中通过 customization
  // 'studyBrowser.hideViewPresets' 传入，默认 true 保持原有行为。
  showViewPresets?: boolean;
  // 2026-12-04 功能说明：false 时隐藏 settings 滑条图标（actionIcons），原渲染实现保留，
  // 通过 PanelStudyBrowser 的 mode 作用域 customization 'studyBrowser.hideSettingsIcon'
  // 控制（仅基础查看器注册，tmtv 的 settings 图标行为不受影响），默认 true 保持原有行为。
  showActionIcons?: boolean;
  // 2026-12-04 功能说明：settings 图标隐藏时在其原位置渲染的替换节点（基础查看器传入
  // “全部”检查下拉框 StudyBrowserViewOptions）。为空且 showActionIcons 为 true 时保持原样。
  viewOptionsDropdown?: React.ReactNode;
}) {
  // Button order: Settings button then List view mode (thumbnails vs. list)
  return (
    <>
      <div className="bg-muted flex h-[40px] select-none rounded-t p-2">
        <div className={'flex h-[24px] w-full select-none justify-center self-center text-[14px]'}>
          <div className="flex w-full items-center gap-[10px]">
            {showActionIcons ? (
              <div className="flex items-center justify-center">
                <div className="text-primary flex items-center space-x-1">
                  {actionIcons.map((icon: actionIcon, index) =>
                    React.createElement(Icons[icon.iconName] || Icons.MissingIcon, {
                      key: index,
                      onClick: () => updateActionIconValue(icon),
                      className: `cursor-pointer`,
                    })
                  )}
                </div>
              </div>
            ) : (
              viewOptionsDropdown
            )}
            {showViewPresets && (
              <div className="ml-auto flex h-full items-center justify-center">
                <ToggleGroup
                  type="single"
                  value={viewPresets.filter(preset => preset.selected)[0].id}
                  onValueChange={value => {
                    const selectedViewPreset = viewPresets.find(preset => preset.id === value);
                    updateViewPresetValue(selectedViewPreset);
                  }}
                >
                  {viewPresets.map((viewPreset: viewPreset, index) => (
                    <ToggleGroupItem
                      key={index}
                      aria-label={viewPreset.id}
                      value={viewPreset.id}
                      className="text-primary"
                    >
                      {React.createElement(Icons[viewPreset.iconName] || Icons.MissingIcon)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

export { PanelStudyBrowserHeader };
