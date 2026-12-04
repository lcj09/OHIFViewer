import React, { useEffect, useState, useCallback } from 'react';
import { SidePanel } from '@ohif/ui-next';
import { Types } from '@ohif/core';

export type SidePanelWithServicesProps = {
  servicesManager: AppTypes.ServicesManager;
  side: 'left' | 'right';
  className?: string;
  activeTabIndex: number;
  tabs?: any;
  expandedWidth?: number;
  onClose: () => void;
  onOpen: () => void;
  isExpanded: boolean;
  collapsedWidth?: number;
  expandedInsideBorderSize?: number;
  collapsedOutsideBorderSize?: number;
  // [2026-09-04 新增] 屏蔽面板顶部 tab 切换按钮（仅隐藏渲染，不删除功能）
  hideTabs?: boolean;
};

const SidePanelWithServices = ({
  servicesManager,
  side,
  activeTabIndex: activeTabIndexProp,
  isExpanded,
  tabs: tabsProp,
  onOpen,
  onClose,
  ...props
}: SidePanelWithServicesProps) => {
  const { panelService, toolbarService, viewportGridService, customizationService } =
    servicesManager.services;

  // Tracks whether this SidePanel has been opened at least once since this SidePanel was inserted into the DOM.
  // Thus going to the Study List page and back to the viewer resets this flag for a SidePanel.
  const [sidePanelExpanded, setSidePanelExpanded] = useState(isExpanded);
  const [activeTabIndex, setActiveTabIndex] = useState(activeTabIndexProp ?? 0);
  const [closedManually, setClosedManually] = useState(false);
  const [tabs, setTabs] = useState(tabsProp ?? panelService.getPanels(side));

  // 2026-12-04 功能说明：左侧面板标题定制（Mode 作用域，基础查看器在 longitudinal 的
  // onModeEnter 注册，切换模式自动清除）。'sidePanel.leftPanelTitle' 覆盖首个面板标题
  // （"检查"→"缩略图"），'sidePanel.leftPanelTitleAlignLeft' 控制标题左对齐；
  // tmtv 未注册这两项，标题与居中样式保持原样。空值检查：tabs 为空或未注册定制时
  // 直接使用原始 tabs，不做覆盖。
  const leftPanelTitle =
    side === 'left'
      ? customizationService.getCustomization('sidePanel.leftPanelTitle')
      : undefined;
  const leftPanelTitleAlignLeft =
    side === 'left' &&
    customizationService.getCustomization('sidePanel.leftPanelTitleAlignLeft') === true;

  const displayTabs =
    leftPanelTitle && tabs.length
      ? tabs.map((tab, index) => (index === 0 ? { ...tab, label: leftPanelTitle } : tab))
      : tabs;

  // 2026-12-04 功能说明：面板收起按钮图标定制（Mode 作用域）。基础查看器仅左侧、
  // TMTV 左右两侧在各自 onModeEnter 注册 'sidePanel.leftCloseIconName' /
  // 'sidePanel.rightCloseIconName' 为 'IconCollapsePanel'（桌面 收起面板.svg）；
  // 未注册的面板/模式保持原 SidePanelCloseLeft / SidePanelCloseRight 图标。
  const closeIconNameOverride =
    side === 'left'
      ? customizationService.getCustomization('sidePanel.leftCloseIconName')
      : customizationService.getCustomization('sidePanel.rightCloseIconName');

  // 2026-12-04 功能说明：屏蔽折叠态竖条的面板 tab 图标（仅左侧面板生效，即屏蔽缩略图
  // 面板图标；右侧面板不受影响）。基础查看器与 TMTV 均在 onModeEnter 注册
  // 'sidePanel.hideCollapsedTabIcons'，移除注册即可恢复图标。
  const hideCollapsedTabIcons =
    side === 'left' &&
    customizationService.getCustomization('sidePanel.hideCollapsedTabIcons') === true;

  const handleActiveTabIndexChange = useCallback(
    ({ activeTabIndex }) => {
      const { activeViewportId: viewportId } = viewportGridService.getState();
      toolbarService.refreshToolbarState({ viewportId });

      setActiveTabIndex(activeTabIndex);
    },
    [toolbarService, viewportGridService]
  );

  const handleOpen = useCallback(() => {
    setSidePanelExpanded(true);
    onOpen?.();
  }, [onOpen]);

  const handleClose = useCallback(() => {
    setSidePanelExpanded(false);
    setClosedManually(true);
    onClose?.();
  }, [onClose]);

  useEffect(() => {
    setSidePanelExpanded(isExpanded);
  }, [isExpanded]);

  /** update the active tab index from outside */
  useEffect(() => {
    setActiveTabIndex(activeTabIndexProp ?? 0);
  }, [activeTabIndexProp]);

  useEffect(() => {
    const { unsubscribe } = panelService.subscribe(
      panelService.EVENTS.PANELS_CHANGED,
      panelChangedEvent => {
        if (panelChangedEvent.position !== side) {
          return;
        }

        setTabs(panelService.getPanels(side));
      }
    );

    return () => {
      unsubscribe();
    };
  }, [panelService, side]);

  useEffect(() => {
    const activatePanelSubscription = panelService.subscribe(
      panelService.EVENTS.ACTIVATE_PANEL,
      (activatePanelEvent: Types.ActivatePanelEvent) => {
        if (sidePanelExpanded || activatePanelEvent.forceActive) {
          const tabIndex = tabs.findIndex(tab => tab.id === activatePanelEvent.panelId);
          if (tabIndex !== -1) {
            if (!closedManually) {
              setSidePanelExpanded(true);
            }
            setActiveTabIndex(tabIndex);
          }
        }
      }
    );

    return () => {
      activatePanelSubscription.unsubscribe();
    };
  }, [tabs, sidePanelExpanded, panelService, closedManually]);

  return (
    <SidePanel
      {...props}
      side={side}
      tabs={displayTabs}
      oneTabLabelAlign={leftPanelTitleAlignLeft ? 'left' : 'center'}
      closeIconName={closeIconNameOverride}
      hideCollapsedTabIcons={hideCollapsedTabIcons}
      activeTabIndex={activeTabIndex}
      isExpanded={sidePanelExpanded}
      onOpen={handleOpen}
      onClose={handleClose}
      onActiveTabIndexChange={handleActiveTabIndexChange}
    />
  );
};

export default SidePanelWithServices;
