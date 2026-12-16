import React, { useEffect, useState } from 'react';
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  Button,
  Icons,
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from '@ohif/ui-next';
import { useToolbar } from '@ohif/core/src';

interface ToolButtonListWrapperProps {
  buttonSection: string;
  closeOnViewportPointerDown?: boolean;
  onInteraction?: (details: { itemId: string; commands?: Record<string, unknown> }) => void;
  id: string;
}

/**
 * 2026-12-07 功能说明：测量下拉按钮改为与 TMTV 覆盖层菜单（OverlayMenu）一致的样式——
 * 触发按钮：图标（当前激活工具的图标，高亮态 bg-highlight）+ 下方"测量"文字；
 * 弹出列表：Popover 内 h-8 行式按钮，激活项前显示 ✓（text-highlight），未激活 text-gray-400。
 * 基础查看器与 TMTV 的 MeasurementTools 分区均走本组件（ohif.toolButtonList），同时生效。
 * 原拆分按钮（ToolButtonListDefault/Divider/DropDown 下拉）实现见 git 历史，
 * 需要恢复时还原本文件即可。选中工具的交互逻辑（onInteraction/onToolbar）保持不变。
 */
export default function ToolButtonListWrapper({
  buttonSection,
  closeOnViewportPointerDown = false,
  id,
}: ToolButtonListWrapperProps) {
  const { onInteraction, toolbarButtons } = useToolbar({
    buttonSection,
  });
  const [open, setOpen] = useState(false);
  const hasButtons = Boolean(toolbarButtons?.length);

  useEffect(() => {
    if (!closeOnViewportPointerDown || !open || !hasButtons) {
      return;
    }

    // 2026-12-16 功能说明：在捕获阶段按下视口即收起菜单，保留视口对同一次操作的处理。
    const handleViewportPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-cy="viewport-pane"]')) {
        setOpen(false);
      }
    };

    document.addEventListener('pointerdown', handleViewportPointerDown, true);
    return () => document.removeEventListener('pointerdown', handleViewportPointerDown, true);
  }, [closeOnViewportPointerDown, hasButtons, open]);

  if (!toolbarButtons?.length) {
    return null;
  }

  // 激活的测量工具作为触发按钮图标；无激活工具时取第一个工具图标、不高亮。
  const activeComponentProps =
    toolbarButtons.find(button => button.componentProps.isActive)?.componentProps;
  const primary = activeComponentProps || toolbarButtons[0].componentProps;
  const items = toolbarButtons.map(button => button.componentProps);

  return (
    <div data-cy={id}>
      <Popover
        open={closeOnViewportPointerDown ? open : undefined}
        onOpenChange={closeOnViewportPointerDown ? setOpen : undefined}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <div className="flex h-[56px] flex-col items-center justify-between gap-0 py-1">
                <Button
                  variant="ghost"
                  size="icon"
                  className={`inline-flex h-10 w-10 items-center justify-center rounded-lg ${
                    activeComponentProps
                      ? 'bg-highlight text-background hover:!bg-highlight/80'
                      : 'bg-transparent text-foreground/80 hover:bg-background hover:text-highlight'
                  }`}
                  aria-label="测量"
                >
                  <Icons.ByName name={primary.icon} className="h-7 w-7" />
                </Button>
                <span className="text-[12px] leading-tight text-white whitespace-nowrap">测量</span>
              </div>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <div>测量</div>
          </TooltipContent>
        </Tooltip>
        <PopoverContent
          className="w-48 rounded-lg border-none p-1 shadow-lg"
          align="center"
          sideOffset={8}
          onPointerDown={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
        >
          <div className="flex flex-col gap-0.5">
            {items.map(item => {
              const itemLabel = item.label || item.tooltip || item.id;

              return (
                <Button
                  key={item.id}
                  variant="ghost"
                  className={`flex h-8 w-full items-center justify-start px-2 py-1 text-sm hover:bg-primary-dark ${
                    item.isActive ? 'text-highlight' : 'text-gray-400'
                  }`}
                  onClick={() =>
                    onInteraction?.({ id, itemId: item.id, commands: item.commands })
                  }
                  onPointerDown={e => e.stopPropagation()}
                >
                  <span className="mr-2 inline-block w-4 text-center">
                    {item.isActive ? '✓' : ''}
                  </span>
                  {itemLabel}
                </Button>
              );
            })}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
