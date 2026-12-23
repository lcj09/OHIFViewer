import { Types, DicomMetadataStore, utils } from '@ohif/core';
import {
  cache as cornerstoneCache,
  Enums as CornerstoneEnums,
  utilities as cornerstoneUtils,
} from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import dcmjs from 'dcmjs';

const { downloadBlob } = utils;

import { ContextMenuController } from './CustomizableContextMenu';
import DicomTagBrowser from './DicomTagBrowser/DicomTagBrowser';
import reuseCachedLayouts from './utils/reuseCachedLayouts';
import {
  configureViewportForLayerAddition,
  configureViewportForLayerRemoval,
  canAddDisplaySetToViewport,
  DERIVED_OVERLAY_MODALITIES,
} from './utils/layerConfigurationUtils';
import findViewportsByPosition, {
  findOrCreateViewport as layoutFindOrCreate,
} from './findViewportsByPosition';

import { ContextMenuProps } from './CustomizableContextMenu/types';
import { NavigateHistory } from './types/commandModuleTypes';
import { history } from '@ohif/app';
import { useViewportGridStore } from './stores/useViewportGridStore';
import { useDisplaySetSelectorStore } from './stores/useDisplaySetSelectorStore';
import { useHangingProtocolStageIndexStore } from './stores/useHangingProtocolStageIndexStore';
import { useToggleHangingProtocolStore } from './stores/useToggleHangingProtocolStore';
import { useViewportsByPositionStore } from './stores/useViewportsByPositionStore';
import { useToggleOneUpViewportGridStore } from './stores/useToggleOneUpViewportGridStore';
import { useCompareToggleStore } from './stores/useCompareToggleStore';
import requestDisplaySetCreationForStudy from './Panels/requestDisplaySetCreationForStudy';
import promptSaveReport from './utils/promptSaveReport';

export type HangingProtocolParams = {
  protocolId?: string;
  stageIndex?: number;
  activeStudyUID?: string;
  stageId?: string;
  reset?: false;
  restoreCachedLayout?: boolean;
};

export type UpdateViewportDisplaySetParams = {
  direction: number;
  excludeNonImageModalities?: boolean;
};

const commandsModule = ({
  servicesManager,
  commandsManager,
  extensionManager,
}: Types.Extensions.ExtensionParams): Types.Extensions.CommandsModule => {
  const {
    customizationService,
    measurementService,
    hangingProtocolService,
    uiNotificationService,
    viewportGridService,
    displaySetService,
    multiMonitorService,
  } = servicesManager.services;

  // Define a context menu controller for use with any context menus
  const contextMenuController = new ContextMenuController(servicesManager, commandsManager);

  // 2026-10-14 功能说明：记录单视口切换前的主 volume 窗宽窗位，仅用于双击放大/还原。
  const oneUpViewportVoiStates = new Map();
  const oneUpViewportVoiTimers = new Map();
  const oneUpViewportPresentationStates = new Map();

  /**
   * 2026-10-14 功能说明：保存指定视口当前显示 volume 的 VOI；Fusion 优先保存 CT，避免误取 PET。
   */
  function _captureOneUpViewportVOI(viewportId) {
    const { cornerstoneViewportService } = servicesManager.services;
    const viewportState = viewportGridService.getState()?.viewports?.get(viewportId);
    const displaySetUIDs = viewportState?.displaySetInstanceUIDs || [];
    if (!displaySetUIDs.length) return;
    const primaryDisplaySetUID =
      displaySetUIDs.find(
        uid => displaySetService.getDisplaySetByUID(uid)?.Modality === 'CT'
      ) || displaySetUIDs[0];
    const viewport = cornerstoneViewportService?.getCornerstoneViewport?.(viewportId);
    const primaryDisplaySet = displaySetService.getDisplaySetByUID(primaryDisplaySetUID);
    const primaryModality = String(primaryDisplaySet?.Modality || '').trim().toUpperCase();
    const volumeIds = viewport?.getAllVolumeIds?.() || [];
    const volumeId =
      volumeIds.find(id => id.includes(primaryDisplaySetUID)) ||
      volumeIds.find(id => {
        const volume = cornerstoneCache.getVolume(id);
        return String(volume?.metadata?.Modality || '').trim().toUpperCase() === primaryModality;
      });
    const voiRange = volumeId ? viewport?.getProperties?.(volumeId)?.voiRange : undefined;
    if (!voiRange || !Number.isFinite(voiRange.lower) || !Number.isFinite(voiRange.upper)) return;
    oneUpViewportVoiStates.set(viewportId, {
      displaySetUID: primaryDisplaySetUID,
      modality: primaryModality,
      voiRange: { lower: voiRange.lower, upper: voiRange.upper },
    });
  }

  /**
   * 2026-10-15 功能说明：布局切换前保存所有视口的 VOI，避免还原其它视口时 PET/MIP 回到默认值。
   */
  function _captureAllOneUpViewportVOIs() {
    viewportGridService.getState()?.viewports?.forEach((_viewportState, viewportId) => {
      _captureOneUpViewportVOI(viewportId);
    });
  }

  /**
   * 2026-10-14 功能说明：单视口还原后恢复已保存的 VOI，不改动 Fusion 的 CT/PT volume 组成。
   */
  function _restoreOneUpViewportVOI(viewportId) {
    const saved = oneUpViewportVoiStates.get(viewportId);
    if (!saved) return;
    const previousTimer = oneUpViewportVoiTimers.get(viewportId);
    if (previousTimer?.timer) clearTimeout(previousTimer.timer);
    previousTimer?.unsubscribe?.();
    let attempt = 0;
    let finished = false;
    let unsubscribeVolumesChanged;
    const finish = () => {
      if (finished) return;
      finished = true;
      const activeTimer = oneUpViewportVoiTimers.get(viewportId)?.timer;
      if (activeTimer) clearTimeout(activeTimer);
      unsubscribeVolumesChanged?.();
      oneUpViewportVoiTimers.delete(viewportId);
    };
    const restore = () => {
      if (finished) return;
      const { cornerstoneViewportService } = servicesManager.services;
      const viewport = cornerstoneViewportService?.getCornerstoneViewport?.(viewportId);
      const volumeIds = viewport?.getAllVolumeIds?.() || [];
      const volumeId =
        volumeIds.find(id => id.includes(saved.displaySetUID)) ||
        volumeIds.find(id => {
          const volume = cornerstoneCache.getVolume(id);
          return String(volume?.metadata?.Modality || '').trim().toUpperCase() === saved.modality;
        });
      if (!viewport || !volumeId) {
        if (attempt++ < 12) {
          const timer = setTimeout(restore, 100);
          oneUpViewportVoiTimers.set(viewportId, {
            timer,
            unsubscribe: unsubscribeVolumesChanged,
          });
        }
        return;
      }
      try {
        // 只设置保存的主 volume，避免把 Fusion 的 PET volume 替换或重置。
        viewport.setProperties(
          { voiRange: { ...saved.voiRange }, isComputedVOI: false },
          volumeId,
          true
        );
        viewport.element?.dispatchEvent?.(
          new CustomEvent(CornerstoneEnums.Events.VOI_MODIFIED, {
            detail: { volumeId, range: saved.voiRange },
          })
        );
        viewport.element?.dispatchEvent?.(
          new CustomEvent('TMTV_ONE_UP_VOI_RESTORED', { detail: { range: saved.voiRange } })
        );
        _synchronizeRestoredVOI(viewportId, saved.modality, saved.voiRange);
        viewport.render?.();
      } finally {
        finish();
      }
    };

    const { cornerstoneViewportService } = servicesManager.services;
    const volumeChangedEvent = cornerstoneViewportService?.EVENTS?.VIEWPORT_VOLUMES_CHANGED;
    if (volumeChangedEvent) {
      const subscription = cornerstoneViewportService.subscribe(volumeChangedEvent, event => {
        if (event?.viewportInfo?.viewportId !== viewportId || finished) return;
        // Cornerstone 在广播事件前会排入默认 VOI 的 0ms 回调，此处再排一个回调覆盖默认值。
        setTimeout(restore, 0);
      });
      unsubscribeVolumesChanged = subscription?.unsubscribe;
    }

    const timer = setTimeout(restore, 500);
    oneUpViewportVoiTimers.set(viewportId, {
      timer,
      unsubscribe: unsubscribeVolumesChanged,
    });
  }

  /**
   * 2026-10-15 功能说明：Fusion 还原后按 DICOM Modality 同步对应 CT/PT volume，避免依赖同步器绑定时序。
   */
  function _synchronizeRestoredVOI(sourceViewportId, modality, voiRange) {
    const { cornerstoneViewportService } = servicesManager.services;
    const viewports = viewportGridService.getState()?.viewports;
    viewports?.forEach((_viewportState, targetViewportId) => {
      if (targetViewportId === sourceViewportId) return;
      const targetViewport = cornerstoneViewportService?.getCornerstoneViewport?.(targetViewportId);
      const targetVolumeId = (targetViewport?.getAllVolumeIds?.() || []).find(volumeId => {
        const volume = cornerstoneCache.getVolume(volumeId);
        return String(volume?.metadata?.Modality || '').trim().toUpperCase() === modality;
      });
      if (!targetViewport || !targetVolumeId) return;
      targetViewport.setProperties({ voiRange: { ...voiRange }, isComputedVOI: false }, targetVolumeId, true);
      targetViewport.element?.dispatchEvent?.(
        new CustomEvent('TMTV_ONE_UP_VOI_RESTORED', { detail: { range: voiRange } })
      );
      targetViewport.render?.();
    });
  }

  function _restoreAllSavedOneUpVOIs() {
    oneUpViewportVoiStates.forEach((_state, viewportId) => _restoreOneUpViewportVOI(viewportId));
  }

  /**
   * 2026-10-15 功能说明：在双击布局切换前保存视口的切片/相机呈现，避免还原时回到默认层。
   */
  function _storeOneUpViewportPresentation(viewportId) {
    if (!viewportId) return;
    const { cornerstoneViewportService } = servicesManager.services;
    try {
      const viewport = cornerstoneViewportService?.getCornerstoneViewport?.(viewportId);
      const imageIndex = viewport?.getCurrentImageIdIndex?.();
      oneUpViewportPresentationStates.set(viewportId, {
        imageIndex: Number.isInteger(imageIndex) ? imageIndex : undefined,
      });
      cornerstoneViewportService?.storePresentation?.({ viewportId });
    } catch (error) {
      // 视口可能正在销毁；呈现保存失败不应阻断双击布局切换。
      console.warn('[toggleOneUp] 保存视口呈现失败', error);
    }
  }

  /**
   * 2026-10-15 功能说明：布局还原后重新触发测量标注渲染，保留已创建的矩形测量结果。
   */
  function _refreshOneUpViewportAnnotations(viewportId, attempt = 0) {
    if (!viewportId) return;
    const { cornerstoneViewportService } = servicesManager.services;
    const viewport = cornerstoneViewportService?.getCornerstoneViewport?.(viewportId);
    if (!viewport) {
      if (attempt < 5) {
        setTimeout(() => _refreshOneUpViewportAnnotations(viewportId, attempt + 1), 50);
      }
      return;
    }
    const imageIndex = oneUpViewportPresentationStates.get(viewportId)?.imageIndex;
    if (Number.isInteger(imageIndex) && viewport.element) {
      try {
        cornerstoneUtils.jumpToSlice(viewport.element, { imageIndex });
      } catch (error) {
        // 部分非堆栈视口不支持按 image index 跳层，保留其已有视图呈现。
        console.debug('[toggleOneUp] 恢复当前层失败', error);
      }
    }
    cornerstoneTools.triggerAnnotationRenderForViewportIds?.([viewportId]);
    viewport.render?.();
    // 布局重建是异步的，连续短暂复核可覆盖旧 viewport 尚未替换完成的竞态。
    if (attempt < 5) {
      setTimeout(() => _refreshOneUpViewportAnnotations(viewportId, attempt + 1), 50);
    }
  }

  /**
   * 2026-10-12 功能说明：根据折叠状态应用对比布局
   *
   * 根据左右侧折叠状态，从完整2x4网格状态中选取视口并构建 layoutOptions。
   * 四种布局状态：
   *   - 左折叠+右展开: 2行4列5视口，左侧1个占半幅，右侧4个原位
   *   - 左展开+右折叠: 2行4列5视口，左侧4个原位，右侧1个占半幅
   *   - 两侧都折叠:   1行2列2视口
   *   - 两侧都展开:   由 _restoreCompareLayout 处理
   */
  function _applyCompareLayout(
    viewportGridService,
    fullGridState,
    collapseState
  ) {
    const { leftCollapsed, rightCollapsed, leftOneUpViewportId, rightOneUpViewportId } =
      collapseState;
    const allViewports = Array.from(fullGridState.viewports.values());

    // 按侧别分类，保持原始插入顺序
    const leftViewports = allViewports.filter(
      v => v.viewportOptions?.customViewportProps?.tmtvComparisonSide === 'Baseline'
    );
    const rightViewports = allViewports.filter(
      v => v.viewportOptions?.customViewportProps?.tmtvComparisonSide === 'Follow-up'
    );

    let viewportList = [];
    let layoutOptions = [];

    if (leftCollapsed && rightCollapsed) {
      // 两侧都折叠：1行2列
      const leftVp =
        leftViewports.find(v => v.viewportId === leftOneUpViewportId) || leftViewports[0];
      const rightVp =
        rightViewports.find(v => v.viewportId === rightOneUpViewportId) || rightViewports[0];
      viewportList = [leftVp, rightVp];
      layoutOptions = [
        { x: 0, y: 0, width: 0.5, height: 1 },
        { x: 0.5, y: 0, width: 0.5, height: 1 },
      ];
    } else if (leftCollapsed && !rightCollapsed) {
      // 左折叠+右展开：2行4列5视口
      const leftVp =
        leftViewports.find(v => v.viewportId === leftOneUpViewportId) || leftViewports[0];
      viewportList = [leftVp, ...rightViewports];
      layoutOptions = [
        { x: 0, y: 0, width: 0.5, height: 1 },
        { x: 0.5, y: 0, width: 0.25, height: 0.5 },
        { x: 0.75, y: 0, width: 0.25, height: 0.5 },
        { x: 0.5, y: 0.5, width: 0.25, height: 0.5 },
        { x: 0.75, y: 0.5, width: 0.25, height: 0.5 },
      ];
    } else if (!leftCollapsed && rightCollapsed) {
      // 左展开+右折叠：2行4列5视口
      const rightVp =
        rightViewports.find(v => v.viewportId === rightOneUpViewportId) || rightViewports[0];
      viewportList = [...leftViewports, rightVp];
      layoutOptions = [
        { x: 0, y: 0, width: 0.25, height: 0.5 },
        { x: 0.25, y: 0, width: 0.25, height: 0.5 },
        { x: 0, y: 0.5, width: 0.25, height: 0.5 },
        { x: 0.25, y: 0.5, width: 0.25, height: 0.5 },
        { x: 0.5, y: 0, width: 0.5, height: 1 },
      ];
    } else {
      return;
    }

    const findOrCreateViewport = position => {
      const vp = viewportList[position];
      if (!vp) return null;
      return {
        viewportOptions: vp.viewportOptions,
        displaySetInstanceUIDs: vp.displaySetInstanceUIDs,
        displaySetOptions: vp.displaySetOptions,
      };
    };

    const numRows = leftCollapsed && rightCollapsed ? 1 : 2;
    const numCols = leftCollapsed && rightCollapsed ? 2 : 4;

    viewportGridService.setLayout({
      numRows,
      numCols,
      layoutOptions,
      findOrCreateViewport,
      isHangingProtocolLayout: true,
    });
    _restoreAllSavedOneUpVOIs();
  }

  /**
   * 2026-10-12 功能说明：从保存的完整2x4状态恢复布局
   */
  function _restoreCompareLayout(viewportGridService, savedGridState) {
    const layoutOptions = viewportGridService.getLayoutOptionsFromState(savedGridState);
    const savedViewports = Array.from(savedGridState.viewports.values());

    const findOrCreateViewport = position => {
      const vp = savedViewports[position];
      if (!vp) return null;
      return {
        viewportOptions: vp.viewportOptions,
        displaySetInstanceUIDs: vp.displaySetInstanceUIDs,
        displaySetOptions: vp.displaySetOptions,
      };
    };

    viewportGridService.setLayout({
      numRows: savedGridState.layout.numRows,
      numCols: savedGridState.layout.numCols,
      layoutOptions,
      findOrCreateViewport,
      isHangingProtocolLayout: true,
    });
    _restoreAllSavedOneUpVOIs();
  }

  const actions = {
    /**
     * Adds a display set as a layer to the specified viewport
     *
     * @param options.viewportId - The ID of the viewport to add the layer to
     * @param options.displaySetInstanceUID - The UID of the display set to add as a layer
     * @param options.removeFirst - Optional flag to remove the display set first if it's already added
     */
    addDisplaySetAsLayer: ({ viewportId, displaySetInstanceUID, removeFirst = false }) => {
      if (!viewportId) {
        const { activeViewportId } = servicesManager.services.viewportGridService.getState();
        viewportId = activeViewportId;
      }

      if (!viewportId || !displaySetInstanceUID) {
        console.warn('Missing required parameters for addDisplaySetAsLayer command');
        return;
      }

      const { displaySetService, viewportGridService, hangingProtocolService } =
        servicesManager.services;

      // Get the display set
      const displaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID);
      if (!displaySet) {
        return;
      }

      // Get current display sets for the viewport
      const currentDisplaySetUIDs = viewportGridService.getDisplaySetsUIDsForViewport(viewportId);

      // Check if we can add this display set to the viewport
      const canAdd = canAddDisplaySetToViewport({
        viewportId,
        displaySetInstanceUID,
        servicesManager,
      });

      if (!canAdd) {
        return;
      }

      // Add the display set to the viewport
      const updatedViewports = hangingProtocolService.getViewportsRequireUpdate(
        viewportId,
        displaySetInstanceUID
      );

      // Configure each viewport for layer addition
      updatedViewports.forEach(viewport => {
        configureViewportForLayerAddition({
          viewport,
          displaySetInstanceUID,
          currentDisplaySetUIDs,
          servicesManager,
        });
      });

      // Update position presentation
      commandsManager.runCommand('updateStoredPositionPresentation', {
        viewportId,
        displaySetInstanceUIDs: updatedViewports[0].displaySetInstanceUIDs,
      });

      // Run command to update viewports
      commandsManager.run('setDisplaySetsForViewports', {
        viewportsToUpdate: updatedViewports,
      });
    },

    /**
     * Removes a display set layer from the specified viewport
     *
     * @param options.viewportId - The ID of the viewport to remove the layer from
     * @param options.displaySetInstanceUID - The UID of the display set to remove
     */
    removeDisplaySetLayer: ({ viewportId, displaySetInstanceUID }) => {
      if (!viewportId || !displaySetInstanceUID) {
        console.warn('Missing required parameters for removeDisplaySetLayer command');
        return;
      }

      const {
        displaySetService,
        viewportGridService,
        hangingProtocolService,
        segmentationService,
      } = servicesManager.services;

      // Get the display set
      const displaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID);
      if (!displaySet) {
        return;
      }

      // Check if it's a segmentation and handle accordingly.
      // Note that for the sake of hydrated segmentations, we remove the
      // segmentation before checking if the display set is indeed in the viewport.
      // This is because hydrated segmentations are not in the viewport per se
      // {i.e. they are not layered) but are simply referenced by the display
      // set in the viewport.
      const isSegmentation = DERIVED_OVERLAY_MODALITIES.includes(displaySet.Modality);
      if (isSegmentation) {
        segmentationService.removeRepresentationsFromViewport(viewportId, {
          segmentationId: displaySetInstanceUID,
        });
      }

      // Get current display sets for the viewport
      const currentDisplaySetUIDs = viewportGridService.getDisplaySetsUIDsForViewport(viewportId);

      // If the display set is not in the viewport, no need to remove it
      if (!currentDisplaySetUIDs.includes(displaySetInstanceUID)) {
        return;
      }

      const updatedViewports = hangingProtocolService.getViewportsRequireUpdate(
        viewportId,
        displaySetInstanceUID
      );

      // Configure each viewport for layer removal
      updatedViewports.forEach(viewport => {
        configureViewportForLayerRemoval({
          viewport,
          displaySetInstanceUID,
          currentDisplaySetUIDs,
          servicesManager,
        });
      });

      // Update position presentation
      commandsManager.runCommand('updateStoredPositionPresentation', {
        viewportId,
        displaySetInstanceUIDs: updatedViewports[0].displaySetInstanceUIDs,
      });

      // Update the viewports
      commandsManager.run('setDisplaySetsForViewports', {
        viewportsToUpdate: updatedViewports,
      });
    },
    /**
     * Runs a command in multi-monitor mode.  No-op if not multi-monitor.
     */
    multimonitor: async options => {
      const { screenDelta, StudyInstanceUID, commands, hashParams } = options;
      if (multiMonitorService.numberOfScreens < 2) {
        return options.fallback?.(options);
      }

      const newWindow = await multiMonitorService.launchWindow(
        StudyInstanceUID,
        screenDelta,
        hashParams
      );

      // Only run commands if we successfully got a window with a commands manager
      if (newWindow && commands) {
        // Todo: fix this properly, but it takes time for the new window to load
        // and then the commandsManager is available for it
        setTimeout(() => {
          multiMonitorService.run(screenDelta, commands, options);
        }, 1000);
      }
    },

    /** Displays a prompt and then save the report if relevant */
    promptSaveReport: props => {
      const { StudyInstanceUID } = props;
      promptSaveReport({ servicesManager, commandsManager, extensionManager }, props, {
        data: { StudyInstanceUID },
      });
    },

    /**
     * Ensures that the specified study is available for display
     * Then, if commands is specified, runs the given commands list/instance
     */
    loadStudy: async options => {
      const { StudyInstanceUID } = options;
      const displaySets = displaySetService.getActiveDisplaySets();
      const isActive = displaySets.find(ds => ds.StudyInstanceUID === StudyInstanceUID);
      if (isActive) {
        return;
      }
      const [dataSource] = extensionManager.getActiveDataSource();
      await requestDisplaySetCreationForStudy(dataSource, displaySetService, StudyInstanceUID);

      const study = DicomMetadataStore.getStudy(StudyInstanceUID);
      hangingProtocolService.addStudy(study);
    },

    /**
     * Show the context menu.
     * @param options.menuId defines the menu name to lookup, from customizationService
     * @param options.defaultMenu contains the default menu set to use
     * @param options.element is the element to show the menu within
     * @param options.event is the event that caused the context menu
     * @param options.selectorProps is the set of selection properties to use
     */
    showContextMenu: (options: ContextMenuProps) => {
      const {
        menuCustomizationId,
        element,
        event,
        selectorProps,
        defaultPointsPosition = [],
      } = options;

      const optionsToUse = { ...options };

      if (menuCustomizationId) {
        Object.assign(optionsToUse, customizationService.getCustomization(menuCustomizationId));
      }

      // TODO - make the selectorProps richer by including the study metadata and display set.
      const { protocol, stage } = hangingProtocolService.getActiveProtocol();
      optionsToUse.selectorProps = {
        event,
        protocol,
        stage,
        ...selectorProps,
      };

      contextMenuController.showContextMenu(optionsToUse, element, defaultPointsPosition);
    },

    /** Close a context menu currently displayed */
    closeContextMenu: () => {
      contextMenuController.closeContextMenu();
    },

    displayNotification: ({ text, title, type }) => {
      uiNotificationService.show({
        title: title,
        message: text,
        type: type,
      });
    },

    clearMeasurements: options => {
      measurementService.clearMeasurements(options.measurementFilter);
    },

    /**
     *  Sets the specified protocol
     *    1. Records any existing state using the viewport grid service
     *    2. Finds the destination state - this can be one of:
     *       a. The specified protocol stage
     *       b. An alternate (toggled or restored) protocol stage
     *       c. A restored custom layout
     *    3. Finds the parameters for the specified state
     *       a. Gets the displaySetSelectorMap
     *       b. Gets the map by position
     *       c. Gets any toggle mapping to map position to/from current view
     *    4. If restore, then sets layout
     *       a. Maps viewport position by currently displayed viewport map id
     *       b. Uses toggle information to map display set id
     *    5. Else applies the hanging protocol
     *       a. HP Service is provided displaySetSelectorMap
     *       b. HP Service will throw an exception if it isn't applicable
     * @param options - contains information on the HP to apply
     * @param options.activeStudyUID - the updated study to apply the HP to
     * @param options.protocolId - the protocol ID to change to
     * @param options.stageId - the stageId to apply
     * @param options.stageIndex - the index of the stage to go to.
     * @param options.reset - flag to indicate if the HP should be reset to its original and not restored to a previous state
     * @param options.restoreCachedLayout - whether to restore a saved custom viewport grid for the stage
     *
     * commandsManager.run('setHangingProtocol', {
     *   activeStudyUID: '1.2.3',
     *   protocolId: 'myProtocol',
     *   stageId: 'myStage',
     *   stageIndex: 0,
     *   reset: false,
     * });
     */
    setHangingProtocol: ({
      activeStudyUID = '',
      StudyInstanceUID = '',
      protocolId,
      stageId,
      stageIndex,
      reset = false,
      restoreCachedLayout = true,
    }: HangingProtocolParams): boolean => {
      const toUseStudyInstanceUID = activeStudyUID || StudyInstanceUID;
      try {
        // Stores in the state the display set selector id to displaySetUID mapping
        // Pass in viewportId for the active viewport.  This item will get set as
        // the activeViewportId
        const state = viewportGridService.getState();
        const hpInfo = hangingProtocolService.getState();
        reuseCachedLayouts(state, hangingProtocolService);
        const { hangingProtocolStageIndexMap } = useHangingProtocolStageIndexStore.getState();
        const { displaySetSelectorMap } = useDisplaySetSelectorStore.getState();

        if (!protocolId) {
          // Reuse the previous protocol id, and optionally stage
          protocolId = hpInfo.protocolId;
          if (stageId === undefined && stageIndex === undefined) {
            stageIndex = hpInfo.stageIndex;
          }
        } else if (stageIndex === undefined && stageId === undefined) {
          // Re-set the same stage as was previously used
          const hangingId = `${toUseStudyInstanceUID || hpInfo.activeStudyUID}:${protocolId}`;
          stageIndex = hangingProtocolStageIndexMap[hangingId]?.stageIndex;
        }

        const useStageIdx =
          stageIndex ??
          hangingProtocolService.getStageIndex(protocolId, {
            stageId,
            stageIndex,
          });

        const activeStudyChanged = hangingProtocolService.setActiveStudyUID(toUseStudyInstanceUID);

        const storedHanging = `${toUseStudyInstanceUID || hangingProtocolService.getState().activeStudyUID}:${protocolId}:${
          useStageIdx || 0
        }`;

        const { viewportGridState } = useViewportGridStore.getState();
        // 2026-12-22 功能说明：允许布局预设应用完整网格，同时保留既有序列匹配。
        const restoreProtocol = !reset && restoreCachedLayout && viewportGridState[storedHanging];

        if (
          reset ||
          (activeStudyChanged &&
            !viewportGridState[storedHanging] &&
            stageIndex === undefined &&
            stageId === undefined)
        ) {
          // Run the hanging protocol fresh, re-using the existing study data
          // This is done on reset or when the study changes and we haven't yet
          // applied it, and don't specify exact stage to use.
          const displaySets = displaySetService.getActiveDisplaySets();
          const activeStudy = {
            StudyInstanceUID: toUseStudyInstanceUID,
            displaySets,
          };
          hangingProtocolService.run(activeStudy, protocolId);
        } else if (
          protocolId === hpInfo.protocolId &&
          useStageIdx === hpInfo.stageIndex &&
          !toUseStudyInstanceUID
        ) {
          // Clear the HP setting to reset them
          hangingProtocolService.setProtocol(protocolId, {
            stageId,
            stageIndex: useStageIdx,
            displaySetSelectorMap,
          });
        } else {
          hangingProtocolService.setProtocol(protocolId, {
            displaySetSelectorMap,
            stageId,
            stageIndex: useStageIdx,
            restoreProtocol,
          });
          if (restoreProtocol) {
            viewportGridService.set(viewportGridState[storedHanging]);
          }
        }
        // Do this after successfully applying the update
        const { setDisplaySetSelector } = useDisplaySetSelectorStore.getState();
        setDisplaySetSelector(
          `${toUseStudyInstanceUID || hpInfo.activeStudyUID}:activeDisplaySet:0`,
          null
        );
        return true;
      } catch (e) {
        console.error(e);
        uiNotificationService.show({
          title: 'Apply Hanging Protocol',
          message: 'The hanging protocol could not be applied.',
          type: 'error',
          duration: 3000,
        });
        return false;
      }
    },

    toggleHangingProtocol: ({ protocolId, stageIndex }: HangingProtocolParams): boolean => {
      const {
        protocol,
        stageIndex: desiredStageIndex,
        activeStudy,
      } = hangingProtocolService.getActiveProtocol();
      const { toggleHangingProtocol, setToggleHangingProtocol } =
        useToggleHangingProtocolStore.getState();
      const storedHanging = `${activeStudy.StudyInstanceUID}:${protocolId}:${stageIndex | 0}`;
      if (
        protocol.id === protocolId &&
        (stageIndex === undefined || stageIndex === desiredStageIndex)
      ) {
        // Toggling off - restore to previous state
        const previousState = toggleHangingProtocol[storedHanging] || {
          protocolId: 'default',
        };
        return actions.setHangingProtocol(previousState);
      } else {
        setToggleHangingProtocol(storedHanging, {
          protocolId: protocol.id,
          stageIndex: desiredStageIndex,
        });
        return actions.setHangingProtocol({
          protocolId,
          stageIndex,
          reset: true,
        });
      }
    },

    deltaStage: ({ direction }) => {
      const { protocolId, stageIndex: oldStageIndex } = hangingProtocolService.getState();
      const { protocol } = hangingProtocolService.getActiveProtocol();
      for (
        let stageIndex = oldStageIndex + direction;
        stageIndex >= 0 && stageIndex < protocol.stages.length;
        stageIndex += direction
      ) {
        if (protocol.stages[stageIndex].status !== 'disabled') {
          return actions.setHangingProtocol({
            protocolId,
            stageIndex,
          });
        }
      }
      uiNotificationService.show({
        title: 'Change Stage',
        message: 'The hanging protocol has no more applicable stages',
        type: 'info',
        duration: 3000,
      });
    },

    /**
     * Changes the viewport grid layout in terms of the MxN layout.
     */
    setViewportGridLayout: ({ numRows, numCols, isHangingProtocolLayout = false }) => {
      const { protocol } = hangingProtocolService.getActiveProtocol();
      const onLayoutChange = protocol.callbacks?.onLayoutChange;
      if (commandsManager.run(onLayoutChange, { numRows, numCols }) === false) {
        // Don't apply the layout if the run command returns false
        return;
      }

      const completeLayout = () => {
        const state = viewportGridService.getState();
        findViewportsByPosition(state, { numRows, numCols });

        const { viewportsByPosition, initialInDisplay } = useViewportsByPositionStore.getState();

        const findOrCreateViewport = layoutFindOrCreate.bind(
          null,
          hangingProtocolService,
          isHangingProtocolLayout,
          { ...viewportsByPosition, initialInDisplay }
        );

        viewportGridService.setLayout({
          numRows,
          numCols,
          findOrCreateViewport,
          isHangingProtocolLayout,
        });
      };
      // Need to finish any work in the callback
      window.setTimeout(completeLayout, 0);
    },

    toggleOneUp() {
      const viewportGridState = viewportGridService.getState();
      const { activeViewportId, viewports, layout, isHangingProtocolLayout } = viewportGridState;
      const activeViewport = viewports.get(activeViewportId);
      const { displaySetInstanceUIDs, displaySetOptions, viewportOptions } =
        activeViewport;
      _captureAllOneUpViewportVOIs();
      _storeOneUpViewportPresentation(activeViewportId);

      // 2026-10-12 功能说明：TMTV对比布局分侧折叠逻辑
      // 检测当前激活视口是否属于对比布局（有 tmtvComparisonSide 标记）
      const comparisonSide =
        viewportOptions?.customViewportProps?.tmtvComparisonSide;

      if (comparisonSide) {
        const compareStore = useCompareToggleStore.getState();
        let { leftCollapsed, rightCollapsed } = compareStore;

        // 健全性检查：如果当前视口数与折叠状态不匹配（如切换stage后store过期），重置
        const currentVpCount = viewports.size;
        if ((leftCollapsed || rightCollapsed) && currentVpCount >= 8) {
          compareStore.reset();
          leftCollapsed = false;
          rightCollapsed = false;
        }
        // gridStateForViewports: 始终使用保存的完整2x4状态（含全部8个视口）
        // 首次折叠时 savedGridState 为 null，使用当前 viewportGridState
        const gridStateForViewports = compareStore.savedGridState || viewportGridState;
        const isLeftClick = comparisonSide === 'Baseline';

        // 判断当前是否已处于折叠状态
        if (!leftCollapsed && !rightCollapsed) {
          // 状态1：完整2x4 → 折叠点击侧
          compareStore.setSavedGridState(viewportGridState);
          compareStore.setOneUpViewportIds(
            isLeftClick ? activeViewportId : null,
            !isLeftClick ? activeViewportId : null
          );
          compareStore.setCollapsed(isLeftClick, !isLeftClick);
          _applyCompareLayout(viewportGridService, viewportGridState, {
            leftCollapsed: isLeftClick,
            rightCollapsed: !isLeftClick,
            leftOneUpViewportId: isLeftClick ? activeViewportId : null,
            rightOneUpViewportId: !isLeftClick ? activeViewportId : null,
          });
        } else if (leftCollapsed && !rightCollapsed) {
          // 状态2：左折叠+右展开
          if (isLeftClick) {
            // 点击左侧折叠视口 → 恢复完整2x4
            compareStore.reset();
            _restoreCompareLayout(viewportGridService, gridStateForViewports);
          } else {
            // 点击右侧视口 → 折叠右侧，两侧都1x1
            compareStore.setOneUpViewportIds(
              compareStore.leftOneUpViewportId,
              activeViewportId
            );
            compareStore.setCollapsed(true, true);
            _applyCompareLayout(viewportGridService, gridStateForViewports, {
              leftCollapsed: true,
              rightCollapsed: true,
              leftOneUpViewportId: compareStore.leftOneUpViewportId,
              rightOneUpViewportId: activeViewportId,
            });
          }
        } else if (!leftCollapsed && rightCollapsed) {
          // 状态3：左展开+右折叠
          if (!isLeftClick) {
            // 点击右侧折叠视口 → 恢复完整2x4
            compareStore.reset();
            _restoreCompareLayout(viewportGridService, gridStateForViewports);
          } else {
            // 点击左侧视口 → 折叠左侧，两侧都1x1
            compareStore.setOneUpViewportIds(
              activeViewportId,
              compareStore.rightOneUpViewportId
            );
            compareStore.setCollapsed(true, true);
            _applyCompareLayout(viewportGridService, gridStateForViewports, {
              leftCollapsed: true,
              rightCollapsed: true,
              leftOneUpViewportId: activeViewportId,
              rightOneUpViewportId: compareStore.rightOneUpViewportId,
            });
          }
        } else {
          // 状态4：两侧都折叠（1x2）
          if (isLeftClick) {
            // 恢复左侧2x2，右侧保持1x1
            compareStore.setCollapsed(false, true);
            _applyCompareLayout(viewportGridService, gridStateForViewports, {
              leftCollapsed: false,
              rightCollapsed: true,
              leftOneUpViewportId: null,
              rightOneUpViewportId: compareStore.rightOneUpViewportId,
            });
          } else {
            // 恢复右侧2x2，左侧保持1x1
            compareStore.setCollapsed(true, false);
            _applyCompareLayout(viewportGridService, gridStateForViewports, {
              leftCollapsed: true,
              rightCollapsed: false,
              leftOneUpViewportId: compareStore.leftOneUpViewportId,
              rightOneUpViewportId: null,
            });
          }
        }

        setTimeout(() => {
          commandsManager.runCommand('resetCrosshairs');
        }, 0);
        return;
      }

      // 原始 toggleOneUp 逻辑（非对比布局）
      // 清理可能残留的对比折叠状态
      useCompareToggleStore.getState().reset();

      if (layout.numCols === 1 && layout.numRows === 1) {
        // The viewer is in one-up. Check if there is a state to restore/toggle back to.
        const { toggleOneUpViewportGridStore } = useToggleOneUpViewportGridStore.getState();

        if (!toggleOneUpViewportGridStore) {
          return;
        }
        // There is a state to toggle back to. The viewport that was
        // originally toggled to one up was the former active viewport.
        const viewportIdToUpdate = toggleOneUpViewportGridStore.activeViewportId;
        _storeOneUpViewportPresentation(viewportIdToUpdate);

        // We are restoring the previous layout but taking into the account that
        // the current one up viewport might have a new displaySet dragged and dropped on it.
        // updatedViewportsViaHP below contains the viewports applicable to the HP that existed
        // prior to the toggle to one-up - including the updated viewports if a display
        // set swap were to have occurred.
        const updatedViewportsViaHP =
          displaySetInstanceUIDs.length > 1
            ? []
            : displaySetInstanceUIDs
                .map(displaySetInstanceUID =>
                  hangingProtocolService.getViewportsRequireUpdate(
                    viewportIdToUpdate,
                    displaySetInstanceUID,
                    isHangingProtocolLayout
                  )
                )
                .flat();

        // findOrCreateViewport returns either one of the updatedViewportsViaHP
        // returned from the HP service OR if there is not one from the HP service then
        // simply returns what was in the previous state for a given position in the layout.
        const findOrCreateViewport = (position: number, positionId: string) => {
          // Find the viewport for the given position prior to the toggle to one-up.
          const preOneUpViewport = Array.from(toggleOneUpViewportGridStore.viewports.values()).find(
            viewport => viewport.positionId === positionId
          );

          // Use the viewport id from before the toggle to one-up to find any updates to the viewport.
          const viewport = updatedViewportsViaHP.find(
            viewport => viewport.viewportId === preOneUpViewport.viewportId
          );

          return viewport
            ? // Use the applicable viewport from the HP updated viewports
              { viewportOptions, displaySetOptions, ...viewport }
            : // Use the previous viewport for the given position
              preOneUpViewport;
        };

        const layoutOptions = viewportGridService.getLayoutOptionsFromState(
          toggleOneUpViewportGridStore
        );

        // Restore the previous layout including the active viewport.
        viewportGridService.setLayout({
          numRows: toggleOneUpViewportGridStore.layout.numRows,
          numCols: toggleOneUpViewportGridStore.layout.numCols,
          activeViewportId: viewportIdToUpdate,
          layoutOptions,
          findOrCreateViewport,
          isHangingProtocolLayout: true,
        });
        _restoreAllSavedOneUpVOIs();
        _refreshOneUpViewportAnnotations(viewportIdToUpdate);

        // 2026-10-15 功能说明：普通单检查还原不重置十字线，避免跳回中心层导致矩形测量暂时不可见。
      } else {
        // We are not in one-up, so toggle to one up.

        // Store the current viewport grid state so we can toggle it back later.
        const { setToggleOneUpViewportGridStore } = useToggleOneUpViewportGridStore.getState();
        setToggleOneUpViewportGridStore(viewportGridState);

        // one being toggled to one up.
        const findOrCreateViewport = () => {
          return {
            displaySetInstanceUIDs,
            displaySetOptions,
            viewportOptions,
          };
        };

        // Set the layout to be 1x1/one-up.
        viewportGridService.setLayout({
          numRows: 1,
          numCols: 1,
          findOrCreateViewport,
          isHangingProtocolLayout: true,
        });
      }
    },

    /**
     * Exposes the browser history navigation used by OHIF. This command can be used to either replace or
     * push a new entry into the browser history. For example, the following will replace the current
     * browser history entry with the specified relative URL which changes the study displayed to the
     * study with study instance UID 1.2.3. Note that as a result of using `options.replace = true`, the
     * page prior to invoking this command cannot be returned to via the browser back button.
     *
     * navigateHistory({
     *   to: 'viewer?StudyInstanceUIDs=1.2.3',
     *   options: { replace: true },
     * });
     *
     * @param historyArgs - arguments for the history function;
     *                      the `to` property is the URL;
     *                      the `options.replace` is a boolean indicating if the current browser history entry
     *                      should be replaced or a new entry pushed onto the history (stack); the default value
     *                      for `replace` is false
     */
    navigateHistory(historyArgs: NavigateHistory) {
      history.navigate(historyArgs.to, historyArgs.options);
    },

    openDICOMTagViewer({ displaySetInstanceUID }: { displaySetInstanceUID?: string }) {
      const { activeViewportId, viewports } = viewportGridService.getState();
      const activeViewportSpecificData = viewports.get(activeViewportId);
      const { displaySetInstanceUIDs } = activeViewportSpecificData;

      const displaySets = displaySetService.activeDisplaySets;
      const { UIModalService } = servicesManager.services;

      const defaultDisplaySetInstanceUID =
        displaySetInstanceUID || displaySetInstanceUIDs[0] || displaySets[0]?.displaySetInstanceUID;

      // 2026-12-09 功能说明：读取活动视口当前帧号，打开图像信息时直接定位到当前加载的图像
      // （仅未显式指定 displaySetInstanceUID 且能取到合法帧号时生效，非堆栈视口取不到则回退第 1 张）
      let initialInstanceNumber;
      if (!displaySetInstanceUID) {
        try {
          const { cornerstoneViewportService } = servicesManager.services;
          const csViewport = cornerstoneViewportService?.getCornerstoneViewport?.(activeViewportId);
          const imageIdIndex = csViewport?.getCurrentImageIdIndex?.();
          if (typeof imageIdIndex === 'number' && imageIdIndex >= 0) {
            initialInstanceNumber = imageIdIndex + 1;
          }
        } catch (error) {
          console.warn(
            '[openDICOMTagViewer] 获取活动视口当前帧号失败，回退第 1 张：',
            error,
            `activeViewportId=${activeViewportId}`
          );
        }
      }

      UIModalService.show({
        content: DicomTagBrowser,
        contentProps: {
          displaySets,
          displaySetInstanceUID: defaultDisplaySetInstanceUID,
          initialInstanceNumber,
        },
        title: 'DICOM Tag Browser',
        containerClassName: 'max-w-3xl',
      });
    },

    /**
     * Toggle viewport overlay (the information panel shown on the four corners
     * of the viewport)
     * @see ViewportOverlay and CustomizableViewportOverlay components
     */
    toggleOverlays: () => {
      const overlays = document.getElementsByClassName('viewport-overlay');
      for (let i = 0; i < overlays.length; i++) {
        overlays.item(i).classList.toggle('hidden');
      }
    },

    scrollActiveThumbnailIntoView: () => {
      const { activeViewportId, viewports } = viewportGridService.getState();

      const activeViewport = viewports.get(activeViewportId);
      const activeDisplaySetInstanceUID = activeViewport?.displaySetInstanceUIDs?.[0];

      if (!activeDisplaySetInstanceUID) {
        return;
      }

      const thumbnailList = document.querySelector('#ohif-thumbnail-list');

      if (!thumbnailList) {
        return;
      }

      const thumbnail = document.querySelector(`#thumbnail-${activeDisplaySetInstanceUID}`);

      if (!thumbnail) {
        return;
      }

      thumbnail.scrollIntoView({ behavior: 'smooth' });
    },

    updateViewportDisplaySet: ({
      direction,
      excludeNonImageModalities,
    }: UpdateViewportDisplaySetParams) => {
      const nonImageModalities = ['SR', 'SEG', 'SM', 'RTSTRUCT', 'RTPLAN', 'RTDOSE'];

      const currentDisplaySets = [...displaySetService.activeDisplaySets];

      const { activeViewportId, viewports, isHangingProtocolLayout } =
        viewportGridService.getState();

      const { displaySetInstanceUIDs } = viewports.get(activeViewportId);

      const activeDisplaySetIndex = currentDisplaySets.findIndex(displaySet =>
        displaySetInstanceUIDs.includes(displaySet.displaySetInstanceUID)
      );

      let displaySetIndexToShow: number;

      for (
        displaySetIndexToShow = activeDisplaySetIndex + direction;
        displaySetIndexToShow > -1 && displaySetIndexToShow < currentDisplaySets.length;
        displaySetIndexToShow += direction
      ) {
        const nextDisplaySet = currentDisplaySets[displaySetIndexToShow];
        if (nextDisplaySet.madeInClient) {
          continue;
        }
        if (!excludeNonImageModalities || !nonImageModalities.includes(nextDisplaySet.Modality)) {
          break;
        }
      }

      if (displaySetIndexToShow < 0 || displaySetIndexToShow >= currentDisplaySets.length) {
        return;
      }

      const { displaySetInstanceUID } = currentDisplaySets[displaySetIndexToShow];

      let updatedViewports = [];

      try {
        updatedViewports = hangingProtocolService.getViewportsRequireUpdate(
          activeViewportId,
          displaySetInstanceUID,
          isHangingProtocolLayout
        );
      } catch (error) {
        console.warn(error);
        uiNotificationService.show({
          title: 'Navigate Viewport Display Set',
          message:
            'The requested display sets could not be added to the viewport due to a mismatch in the Hanging Protocol rules.',
          type: 'info',
          duration: 3000,
        });
      }

      commandsManager.run('setDisplaySetsForViewports', { viewportsToUpdate: updatedViewports });

      setTimeout(() => actions.scrollActiveThumbnailIntoView(), 0);
    },

    /**
     * Creates a store function based on the data source type.
     * @param dataSource - 'download', 'copyToClipboard', or a named data source
     * @param defaultFileName - Default filename for download/clipboard
     * @param defaultContentType - Default content type for clipboard
     * @returns A store function, or null if no valid store exists
     */
    createStoreFunction: ({ dataSource, defaultFileName, defaultContentType }) => {
      if (dataSource === 'download') {
        return async dicom => {
          const instances = Array.isArray(dicom) ? dicom : [dicom];
          DicomMetadataStore.addInstances(instances, true);
          if (instances.length !== 1) {
            throw new Error('Download only supports a single DICOM instance');
          }
          const reportBlob = dcmjs.data.datasetToBlob(instances[0]);
          downloadBlob(reportBlob, { filename: defaultFileName || 'dicom.dcm' });
        };
      }

      if (dataSource === 'copyToClipboard') {
        return async dicom => {
          const instances = Array.isArray(dicom) ? dicom : [dicom];
          DicomMetadataStore.addInstances(instances, true);
          if (instances.length !== 1) {
            throw new Error('Copy to clipboard only supports a single DICOM instance');
          }
          const reportBlob = dcmjs.data.datasetToBlob(instances[0]);
          const type = defaultContentType || 'application/dicom';
          await navigator.clipboard.write([
            new ClipboardItem({ [type]: new Blob([reportBlob], { type }) }),
          ]);
        };
      }

      // DICOM STOW path — resolve the named data source
      const dataSources = extensionManager.getDataSources(dataSource);
      const resolvedDataSource = dataSources?.[0];
      if (!resolvedDataSource?.store?.dicom) {
        return null;
      }

      return async (dicom, { dicomDict } = {}) => {
        const instances = Array.isArray(dicom) ? dicom : [dicom];
        const config = resolvedDataSource.getConfig?.();
        if (config?.wadoRoot) {
          instances.forEach(instance => {
            instance.wadoRoot = config.wadoRoot;
          });
        }
        DicomMetadataStore.addInstances(instances, true);
        for (const instance of instances) {
          await resolvedDataSource.store.dicom(instance, null, dicomDict);
        }
        const studyUIDs = new Set(instances.map(i => i.StudyInstanceUID).filter(Boolean));
        for (const uid of studyUIDs) {
          resolvedDataSource.deleteStudyMetadataPromise(uid);
        }
      };
    },
  };

  const definitions = {
    multimonitor: actions.multimonitor,
    promptSaveReport: actions.promptSaveReport,
    loadStudy: actions.loadStudy,
    showContextMenu: actions.showContextMenu,
    closeContextMenu: actions.closeContextMenu,
    clearMeasurements: actions.clearMeasurements,
    displayNotification: actions.displayNotification,
    setHangingProtocol: actions.setHangingProtocol,
    toggleHangingProtocol: actions.toggleHangingProtocol,
    navigateHistory: actions.navigateHistory,
    nextStage: {
      commandFn: actions.deltaStage,
      options: { direction: 1 },
    },
    previousStage: {
      commandFn: actions.deltaStage,
      options: { direction: -1 },
    },
    setViewportGridLayout: actions.setViewportGridLayout,
    toggleOneUp: actions.toggleOneUp,
    openDICOMTagViewer: actions.openDICOMTagViewer,
    updateViewportDisplaySet: actions.updateViewportDisplaySet,
    scrollActiveThumbnailIntoView: actions.scrollActiveThumbnailIntoView,
    addDisplaySetAsLayer: actions.addDisplaySetAsLayer,
    removeDisplaySetLayer: actions.removeDisplaySetLayer,
    createStoreFunction: actions.createStoreFunction,
  };

  return {
    actions,
    definitions,
    defaultContext: 'DEFAULT',
  };
};

export default commandsModule;
