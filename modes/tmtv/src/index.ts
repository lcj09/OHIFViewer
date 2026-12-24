import { classes, DicomMetadataStore } from '@ohif/core';
import { utilities as csUtils } from '@cornerstonejs/core';
import toolbarButtons from './toolbarButtons';
import { id } from './id.js';
import initToolGroups, { toolGroupIds } from './initToolGroups.js';
import setCrosshairsConfiguration from './utils/setCrosshairsConfiguration.js';
import setFusionActiveVolume from './utils/setFusionActiveVolume.js';
import getHistoricalStudyInteraction from './utils/getHistoricalStudyInteraction';
import i18n from 'i18next';
import tmtvLesionService from '../../../extensions/tmtv/src/services/TMTVLesionService';
import tmtvLesionHighlightService from '../../../extensions/tmtv/src/services/TMTVLesionHighlightService';
import tmtvSegmentMaskStorageService from '../../../extensions/tmtv/src/services/TMTVSegmentMaskStorageService';
import tmtvCrosshairService from '../../../extensions/tmtv/src/services/TMTVCrosshairService';
import ensureMIPWheelBinding from '../../../extensions/tmtv/src/utils/ensureMIPWheelBinding';
import { installComparisonMeasurementIsolation } from '../../../extensions/tmtv/src/utils/comparisonMeasurements';
import installGpuUploadProbe from '../../../extensions/tmtv/src/utils/installGpuUploadProbe';
import installTMTVLoadTiming from '../../../extensions/tmtv/src/utils/installTMTVLoadTiming';
import crosshairDisplayService from '../../../extensions/tmtv/src/services/CrosshairDisplayService';
import tmtvComparisonService from '../../../extensions/tmtv/src/services/TMTVComparisonService';
import tmtvSessionService from '../../../extensions/tmtv/src/services/TMTVSessionService';
import tmtvLesionComparisonService from '../../../extensions/tmtv/src/services/TMTVLesionComparisonService';
import ComparisonSideSelector from '../../../extensions/tmtv/src/Panels/ComparisonSideSelector';
import { useCompareToggleStore } from '../../../extensions/default/src/stores/useCompareToggleStore';
import {
  drainLifecycleSubscriptions,
  runLifecycleCleanups,
} from '../../../extensions/tmtv/src/utils/runLifecycleCleanups';
import installTMTVSegmentationRenderGuard from '../../../extensions/tmtv/src/utils/installTMTVSegmentationRenderGuard';
import installDeferredMIPSagittal from '../../../extensions/tmtv/src/utils/installDeferredMIPSagittal';
import installStreamingSliceScroll from '../../../extensions/tmtv/src/utils/installStreamingSliceScroll';
import { getDefaultPetSuvVoiRange } from '../../../extensions/tmtv/src/utils/defaultPetVoiRange';
import getDefaultFusionColormap from '../../../extensions/tmtv/src/utils/getDefaultFusionColormap';
import installPetDisplayDefaultsOnLoad from '../../../extensions/tmtv/src/utils/installPetDisplayDefaultsOnLoad';
import { cancelTMTVPrintOperation } from '../../../extensions/tmtv/src/utils/tmtvPrintOperation';

const { MetadataProvider } = classes;

const ohif = {
  layout: '@ohif/extension-default.layoutTemplateModule.viewerLayout',
  sopClassHandler: '@ohif/extension-default.sopClassHandlerModule.stack',
  thumbnailList: '@ohif/extension-default.panelModule.seriesList',
};

const cs3d = {
  viewport: '@ohif/extension-cornerstone.viewportModule.cornerstone',
  segPanel: '@ohif/extension-cornerstone.panelModule.panelSegmentationNoHeader',
  measurements: '@ohif/extension-cornerstone.panelModule.measurements',
};

const tmtv = {
  hangingProtocol: '@ohif/extension-tmtv.hangingProtocolModule.ptCT',
  petSUV: '@ohif/extension-tmtv.panelModule.petSUV',
  tmtv: '@ohif/extension-tmtv.panelModule.tmtv',
};

const extensionDependencies = {
  // Can derive the versions at least process.env.from npm_package_version
  '@ohif/extension-default': '^3.0.0',
  '@ohif/extension-cornerstone': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-seg': '^3.0.0',
  '@ohif/extension-tmtv': '^3.0.0',
};

const unsubscriptions = [];
// Timer for delayed DicomMetadataStore.clear() on mode exit.
// In-flight image load requests (wadors/wadouri) have cancelFn=undefined and cannot
// be cancelled. They call createImage -> getImageFrame -> metaData.get('imagePixelModule'),
// which requires DicomMetadataStore to still have the metadata. Clearing immediately
// causes "Cannot read properties of undefined (reading 'samplesPerPixel')" errors.
// Delay the clear so in-flight requests can complete. Cancelled in onModeEnter.
let metadataClearTimer: ReturnType<typeof setTimeout> | null = null;
// [内存排查] 跟踪 PROTOCOL_CHANGED 回调中的 resize setTimeout。
// 原代码未跟踪此 timer，mode exit 后 200ms 内回调可能在已销毁的 service 上执行。
let resizeTimer: ReturnType<typeof setTimeout> | null = null;
let gpuUploadProbeCleanup: (() => void) | null = null;
let segmentationRenderGuardCleanup: (() => void) | null = null;
let deferredMIPCleanup: (() => void) | null = null;

function modeFactory({ modeConfiguration }) {
  return {
    // TODO: We're using this as a route segment
    // We should not be.
    id,
    routeName: 'tmtv',
    displayName: i18n.t('Modes:Total Metabolic Tumor Volume'),
    /**
     * Lifecycle hooks
     */
    //点击按钮，启动TMTV模式
    onModeEnter: ({ servicesManager, extensionManager, commandsManager }: withAppTypes) => {
      // 2026-09-18 功能说明：仅诊断 URL 启用 GPU 上传统计，避免影响正常 TMTV 阅片。
      gpuUploadProbeCleanup?.();
      gpuUploadProbeCleanup = installGpuUploadProbe();
      deferredMIPCleanup?.();
      deferredMIPCleanup = null;
      // 2026-09-04 功能说明：异常退出后再次进入时先清除遗留订阅，避免事件监听随进入次数累积。
      drainLifecycleSubscriptions(unsubscriptions);
      // Cancel any pending delayed metadata clear from a previous mode exit.
      // This prevents wiping the new study's metadata if the user re-enters quickly.
      if (metadataClearTimer) {
        clearTimeout(metadataClearTimer);
        metadataClearTimer = null;
      }
      // [内存排查] 取消上一次 mode exit 前可能 pending 的 resize timer
      if (resizeTimer) {
        clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      segmentationRenderGuardCleanup?.();
      segmentationRenderGuardCleanup = null;

      const {
        toolbarService,
        toolGroupService,
        customizationService,
        hangingProtocolService,
        displaySetService,
        viewportGridService,
        cornerstoneViewportService,
      } = servicesManager.services;

      const stopLoadTiming = installTMTVLoadTiming(cornerstoneViewportService);
      if (stopLoadTiming) unsubscriptions.push(stopLoadTiming);

      // 2026-11-25 功能说明：延后默认 MIP 投影到 PT 体数据加载完成后，降低流式加载期间的渲染竞争。
      deferredMIPCleanup = installDeferredMIPSagittal({
        cornerstoneViewportService,
        viewportGridService,
      }).dispose;

      // 2026-09-24 功能说明：仅在 TMTV 生命周期内保护布局还原时的 Labelmap 缓存竞态。
      segmentationRenderGuardCleanup = installTMTVSegmentationRenderGuard(servicesManager).dispose;

      const utilityModule = extensionManager.getModuleEntry(
        '@ohif/extension-cornerstone.utilityModule.tools'
      );

      const { toolNames, Enums } = utilityModule.exports;

      // 2026-08-31 功能说明：初始化两次检查对比上下文，供工具栏识别当前操作侧
      tmtvComparisonService.init(servicesManager);
      // 2026-09-02 功能说明：创建不介入影像加载链路的轻量分割 Session，不复制 Volume/labelmap。
      tmtvSessionService.init(servicesManager);
      // 2026-09-03 功能说明：监听双 Session 的 confirmed lesion，生成轻量自动候选匹配。
      tmtvLesionComparisonService.init({
        lesionService: tmtvLesionService,
        sessionService: tmtvSessionService,
      });

      // Init Default and SR ToolGroups  1初始化工作组（PT  CT FUSION MIP）
      unsubscriptions.push(...initToolGroups(toolNames, Enums, toolGroupService, commandsManager));
      const sliceScroll = installStreamingSliceScroll(
        cornerstoneViewportService,
        [toolGroupIds.CT, toolGroupIds.PT, toolGroupIds.Fusion]
          .map(groupId => {
            const group = toolGroupService.getToolGroup(groupId);
            return group && group.getToolInstance(toolNames.StackScroll);
          })
          .filter(Boolean)
      );
      unsubscriptions.push(sliceScroll.dispose);
      const scrollLayoutEvent = viewportGridService.EVENTS.LAYOUT_CHANGED;
      if (scrollLayoutEvent) {
        unsubscriptions.push(
          viewportGridService.subscribe(scrollLayoutEvent, sliceScroll.cancel).unsubscribe
        );
      }
      unsubscriptions.push(
        cornerstoneViewportService.subscribe(
          cornerstoneViewportService.EVENTS.VIEWPORT_VOLUMES_CHANGED,
          sliceScroll.cancel
        ).unsubscribe
      );
      unsubscriptions.push(
        installPetDisplayDefaultsOnLoad({ cornerstoneViewportService, displaySetService }, MetadataProvider)
      );
      ensureMIPWheelBinding(toolGroupService, toolNames, Enums);
      // 2026-09-02 功能说明：工具栏切换后重新收口 MIP 滚轮，避免 Zoom/Pan/翻页覆盖旋转绑定。
      const { unsubscribe: mipToolUnsubscribe } = toolGroupService.subscribe(
        toolGroupService.EVENTS.TOOL_ACTIVATED,
        ({ toolGroupId }) => {
          if (toolGroupId === 'mipToolGroup') {
            ensureMIPWheelBinding(toolGroupService, toolNames, Enums);
          }
        }
      );
      unsubscriptions.push(mipToolUnsubscribe);
      const measurementIsolation = installComparisonMeasurementIsolation(servicesManager);
      unsubscriptions.push(measurementIsolation.dispose);
      //监听视口添加事件，2设置十字线配置和Fusion视口的活动体积
      const { unsubscribe } = toolGroupService.subscribe(
        toolGroupService.EVENTS.VIEWPORT_ADDED,
        () => {
          // 2026-08-31 功能说明：布局重建后恢复 MIP 滚轮旋转，沿用现有订阅及退出清理。
          ensureMIPWheelBinding(toolGroupService, toolNames, Enums);
          measurementIsolation.refresh();
          // For fusion toolGroup we need to add the volumeIds for the crosshairs
          // since in the fusion viewport we don't want both PT and CT to render MIP
          // when slabThickness is modified
          const { displaySetMatchDetails } = hangingProtocolService.getMatchDetails();
          //配置十字线工具（仅对CT体积生效）
          setCrosshairsConfiguration(
            displaySetMatchDetails,
            toolNames,
            toolGroupService,
            displaySetService
          );
          //配置融合活动体积（窗宽窗位控制CT，椭圆ROI控制PT）
          setFusionActiveVolume(
            displaySetMatchDetails,
            toolNames,
            toolGroupService,
            displaySetService
          );
        }
      );

      unsubscriptions.push(unsubscribe);

      // 2026-09-24 功能说明：布局与视口就绪事件共用可取消 resize，修复双击 1x1 还原后的 PET 比例变形。
      const scheduleViewportResize = (delay = 200, immediate = false) => {
        if (immediate) {
          try {
            cornerstoneViewportService.resize(true);
          } catch (error) {
            console.warn('[tmtv-mode] Immediate viewport resize failed', error);
          }
        }

        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          resizeTimer = null;
          try {
            cornerstoneViewportService.resize();
          } catch (error) {
            console.warn('[tmtv-mode] Deferred viewport resize failed', error);
          }
        }, delay);
      };

      const { unsubscribe: protocolUnsubscribe } = hangingProtocolService.subscribe(
        hangingProtocolService.EVENTS.PROTOCOL_CHANGED,
        () => scheduleViewportResize()
      );
      unsubscriptions.push(protocolUnsubscribe);

      const layoutChangedEvent = viewportGridService.EVENTS.LAYOUT_CHANGED;
      if (layoutChangedEvent) {
        const { unsubscribe: layoutChangedUnsubscribe } = viewportGridService.subscribe(
          layoutChangedEvent,
          () => scheduleViewportResize(200, true)
        );
        unsubscriptions.push(layoutChangedUnsubscribe);
      }

      const viewportsReadyEvent = viewportGridService.EVENTS.VIEWPORTS_READY;
      if (viewportsReadyEvent) {
        const { unsubscribe: viewportsReadyUnsubscribe } = viewportGridService.subscribe(
          viewportsReadyEvent,
          () => scheduleViewportResize(50, true)
        );
        unsubscriptions.push(viewportsReadyUnsubscribe);
      }

      // 2026-08-31 功能说明：跟随 active viewport 和布局变化维护 Baseline/Follow-up 当前操作侧
      const syncComparisonState = ({ viewportId }: { viewportId?: string } = {}) => {
        measurementIsolation.syncSelection();
        if (viewportId) {
          tmtvComparisonService.syncFromViewport(viewportId, servicesManager);
          return;
        }
        tmtvComparisonService.syncFromActiveViewport(servicesManager);
      };

      const { unsubscribe: comparisonViewportUnsubscribe } = viewportGridService.subscribe(
        viewportGridService.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED,
        syncComparisonState
      );
      unsubscriptions.push(comparisonViewportUnsubscribe);

      const { unsubscribe: comparisonGridUnsubscribe } = viewportGridService.subscribe(
        viewportGridService.EVENTS.GRID_STATE_CHANGED,
        () => syncComparisonState()
      );
      unsubscriptions.push(comparisonGridUnsubscribe);

      const { unsubscribe: comparisonProtocolUnsubscribe } = hangingProtocolService.subscribe(
        hangingProtocolService.EVENTS.PROTOCOL_CHANGED,
        () => syncComparisonState()
      );
      unsubscriptions.push(comparisonProtocolUnsubscribe);

      // 3. 注册工具栏按钮
      toolbarService.register(toolbarButtons);

      // [2026-04-29] TMTV模式主工具栏布局配置
      //
      // 工具栏section: primary (主工具栏 - 顶部水平排列)
      // 布局顺序 (从左到右):
      //   1. MeasurementTools - 测量工具下拉菜单 (长度/椭圆/多边形等)
      //   2. Zoom - 缩放工具
      //   3. Pan - 平移工具
      //   4. WindowLevel - 窗宽窗位调节工具
      //   5. Crosshairs - 十字线定位工具
      //   6. TmtvLayout - TMTV专用布局选择器 (2x1/1x2/MPR等)
      //   7. Probe - [2026-04-29 新增] 探针功能按钮 (独立显示)
      //
      // 设计说明:
      //   Probe按钮放在主工具栏而非MeasurementTools下拉菜单中，
      //   原因: 探针是高频使用功能，需要快速访问，不应隐藏在菜单里
      //
      toolbarService.updateSection(toolbarService.sections.primary, [
        'ResetTMTV', // [2026-05-08 新增] 完全重置按钮 (最前面)
        'TagBrowser', // [2026-12-07 新增] 图像信息按钮（替代被屏蔽的缩略图三点图标，打开活动视口DICOM标签浏览器；放在重置按钮后面）
        'Rotate90', // [2026-08-17 新增] 顺时针旋转90°
        'FlipHorizontal', // [2026-08-18 修改] 水平翻转（原系统的Flip Horizontal功能，替代180°旋转）
        'Save', // 保存下拉菜单（图像/序列）
        'Print',
        'MeasurementTools', // 测量工具组 (下拉菜单)
        'Zoom', // 缩放工具
        'Pan', // 平移工具
        'WindowLevel', // 窗宽窗位调节
        'MIPJumpToClickTool', // 2026-12-23 功能说明：恢复 MIP 左键点击定位
        'Crosshairs', // 十字线定位
        'SingleSliceLine', // [2026-05-19 新增] 单切线旋转（仅影响一条参考线对应视口）
        'FusionAdjust', // [2026-05-22 新增] 手动微调菜单（融合图像位置调整）
        'Overlay', // [2026-07-01 新增] 覆盖层菜单（十字线/患者信息显示切换）
        'Colormap', // [2026-07-06 新增] 伪彩色菜单（切换PT伪彩色映射）
        'SuvThreshold', // [2026-07-08 新增] SUV阈值菜单（设置PET窗位）
        'TrackballRotate', // [2026-05-11 新增] 3D旋转（仅MIP视口可用）
        'TmtvLayout', // [2026-04-28] TMTV布局选择器 (2x1/1x2/MPR等)
        'SyncMenu', // [2026-08-06 新增] 同步设置菜单（控制方位切换是否同步到其他视口）
        'Probe', // [2026-04-29] 探针功能 (独立于测量区域)
      ]);

      toolbarService.updateSection(toolbarService.sections.viewportActionMenu.topLeft, [
        // [2026-08-20 修改] 方位切换与数据叠加已移至左下角（bottomLeft），左上角置空
      ]);

      toolbarService.updateSection(toolbarService.sections.viewportActionMenu.bottomMiddle, [
        'AdvancedRenderingControls',
      ]);

      toolbarService.updateSection('AdvancedRenderingControls', [
        'windowLevelMenuEmbedded',
        'voiManualControlMenu',
        'Colorbar',
        'opacityMenu',
        'thresholdMenu',
      ]);

      toolbarService.updateSection(toolbarService.sections.viewportActionMenu.topRight, [
        'modalityLoadBadge',
        'trackingStatus',
        'navigationComponent',
      ]);

      toolbarService.updateSection(toolbarService.sections.viewportActionMenu.bottomLeft, [
        // [2026-08-20 修改] 左下角按钮顺序：方位切换 → 窗位 → 数据叠加(仍屏蔽)
        'orientationMenu', // 方位切换（放在窗位前面）
        'windowLevelMenu', // 窗位
        // 'dataOverlayMenu', // [2026-07-06] 数据叠加（放在窗位后面，仍屏蔽）
      ]);

      // [2026-08-17 修改] 更新MeasurementTools部分，添加矩形测量工具
      // 矩形测量（RectangleROI）已在TMTV工具组中注册，这里仅补充工具栏下拉入口
      toolbarService.updateSection('MeasurementTools', [
        'Length',
        'Bidirectional',
        'ArrowAnnotate',
        'EllipticalROI',
        'RectangleROI', // [2026-08-17 新增] 矩形测量工具 - 用于规则矩形ROI测量
        'PlanarFreehandROI',
        'CircleROI',
        'SphereROI', // [2026-06-26 新增] 球体测量工具 - SUV Max/Min/Mean + 面积 + 体积
        'Angle', // [2026-05-15 新增] 角度测量工具 - 通过三点绘制角度
        'CobbAngle', // [2026-05-15 新增] Cobb角测量工具 - 通过四点绘制Cobb角，用于脊柱侧弯测量
        'ClearMeasurements',
      ]);

      toolbarService.updateSection('ROIThresholdToolbox', ['SegmentationTools']);
      toolbarService.updateSection('SegmentationTools', [
        'RectangleROIStartEndThreshold',
        'RegionSegmentPlus', // [2026-06-08 新增] 打点分割（一键点击分割）
        'BrushTools',
      ]);

      toolbarService.updateSection('BrushTools', ['Brush', 'Eraser', 'Threshold']);

      customizationService.setCustomizations({
        'studyBrowser.getHistoricalStudyInteraction': { $set: getHistoricalStudyInteraction },
        // 2026-12-04 功能说明：TMTV 左侧面板标题“检查”改为“缩略图”并左对齐（Mode 作用域，
        // 与基础查看器 longitudinal 的注册保持一致；实现见 SidePanelWithServices / SidePanel，
        // 切换模式自动清除）。
        'sidePanel.leftPanelTitle': '缩略图',
        'sidePanel.leftPanelTitleAlignLeft': { $set: true },
        // 2026-12-04 功能说明：TMTV 左、右两侧面板收起按钮图标均换为 IconCollapsePanel
        // （桌面 收起面板.svg）；基础查看器仅注册左侧（见 longitudinal 模式）。
        'sidePanel.leftCloseIconName': 'IconCollapsePanel',
        'sidePanel.rightCloseIconName': 'IconCollapsePanel',
        // 2026-12-04 功能说明：屏蔽折叠态竖条上的缩略图面板 tab 图标（仅左侧生效，
        // 右侧面板 tab 图标不受影响），移除本行注册即可恢复。
        'sidePanel.hideCollapsedTabIcons': { $set: true },
        // 2026-12-04 功能说明：TMTV 缩略图面板头部 settings 滑条图标隐藏，其位置直接渲染
        // “全部”检查下拉框（StudyBrowserViewOptions，无需点击图标即可切换检查），与基础
        // 查看器行为保持一致。实现见 PanelStudyBrowser / PanelStudyBrowserHeader，原图标渲染
        // 实现保留，移除本注册即可恢复。
        'studyBrowser.hideSettingsIcon': { $set: true },
        // 2026-11-26 功能说明：TMTV 仅在 MIP 工具组显示方向字母，避免与阅片视口的四角信息重叠。
        'viewportOverlay.orientationMarkersToolGroup': 'mipToolGroup',
        'panelSegmentation.tableMode': {
          $set: 'expanded',
        },
        'panelSegmentation.onSegmentationAdd': {
          $set: () => {
            commandsManager.run('createNewLabelmapFromPT');
          },
        },
        'tmtv.imageUpload': {
          // 从 default.js 配置文件读取上传地址，部署时只需修改配置文件
          apiUrl:
            (window.config?.customizationService?.['tmtv.imageUpload'] as { apiUrl?: string })
              ?.apiUrl || 'http://localhost:8028/api/fileUpload',
        },
        // [2026-07-06] TMTV模式下屏蔽 orientationMenu 下拉框中的 Reformat 选项
        orientationMenu: {
          hideReformat: true,
        },
        // [2026-08-20 新增] TMTV模式四角标注缩小字号（16px → 12px）
        // 独立键 'viewportOverlay.fontSize'，与 OverlayMenu 使用的 'viewportOverlay'(hideAll) 互不冲突
        'viewportOverlay.fontSize': 'text-xs leading-4',
        // [2026-08-20 新增] TMTV模式顶部叠加层上移，消除顶部留白（默认 .overlay-top 为 2.15rem）
        'viewportOverlay.topOffset': '0',
        // 2026-12-18 功能说明：TMTV 视口有图像数据时显示左下角缩放值。
        'viewportOverlay.bottomLeft': {
          $filter: {
            match: { id: 'ZoomLevel' },
            $merge: {
              condition: ({ viewportData }) => Boolean(viewportData?.data?.length),
            },
          },
        },
        // 2026-08-31 功能说明：将对比模式当前检查切换注入顶部患者信息栏，避免挤占主工具栏和右侧分割面板。
        'tmtv.comparisonSideSelector': {
          $set: ComparisonSideSelector,
        },
        'viewportOverlay.topLeft': [
          {
            id: 'TMTVComparisonRole',
            inheritsFrom: 'ohif.overlayItem',
            title: 'TMTV comparison role',
            condition: ({ viewportId }) =>
              viewportId?.startsWith('baseline') || viewportId?.startsWith('followup'),
            // [2026-08-28 功能] 对比布局左上角显示 Baseline/Follow-up 和 CT/PT/Fusion 标签。
            contentF: ({ viewportData }) => {
              const props = viewportData?.viewportOptions?.customViewportProps;
              return [props?.tmtvComparisonSide, props?.tmtvComparisonModality]
                .filter(Boolean)
                .join(' ');
            },
          },
          {
            id: 'StudyDate',
            inheritsFrom: 'ohif.overlayItem',
            title: 'Study date',
            condition: ({ referenceInstance }) => referenceInstance?.StudyDate,
            contentF: ({ referenceInstance, formatters: { formatDate } }) =>
              formatDate(referenceInstance.StudyDate),
          },
          {
            id: 'SeriesDescription',
            inheritsFrom: 'ohif.overlayItem',
            title: 'Series description',
            condition: ({ referenceInstance }) => referenceInstance?.SeriesDescription,
            contentF: ({ referenceInstance }) => referenceInstance.SeriesDescription,
          },
        ],
        // [2026-08-20 新增] TMTV模式右上角叠加患者信息
        // 模式级定制覆盖默认的 viewportOverlay.topRight（默认为空数组），
        // 显示：姓名、性别-年龄、登记号
        'viewportOverlay.topRight': [
          {
            id: 'TMTVPatientName',
            inheritsFrom: 'ohif.overlayItem',
            // [2026-08-20 修改] 不显示"姓名"标签，仅显示值
            title: 'Patient Name',
            condition: ({ referenceInstance }) => referenceInstance?.PatientName,
            // [2026-08-20 修复] PatientName 为 DICOM PN 类型（对象 {Alphabetic}），
            // 必须用 formatPN 转字符串，直接返回对象会导致 React 渲染报错
            contentF: ({ referenceInstance, formatters: { formatPN } }) =>
              formatPN(referenceInstance.PatientName),
          },
          {
            id: 'TMTVPatientSexAge',
            inheritsFrom: 'ohif.overlayItem',
            // [2026-08-20 修改] 不显示"性别"标签，仅显示值
            title: 'Sex Age',
            condition: ({ referenceInstance }) =>
              referenceInstance && (referenceInstance.PatientSex || referenceInstance.PatientAge),
            contentF: ({ referenceInstance }) =>
              [referenceInstance.PatientSex, referenceInstance.PatientAge]
                .filter(Boolean)
                .join(' '),
          },
          {
            id: 'TMTVPatientID',
            inheritsFrom: 'ohif.overlayItem',
            // [2026-08-20 修改] 不显示"登记号"标签，仅显示值
            title: 'Patient ID',
            condition: ({ referenceInstance }) => referenceInstance?.PatientID,
            contentF: ({ referenceInstance }) => referenceInstance.PatientID,
          },
          // 2026-09-17 功能说明：MIP 额外显示检查号，缺失时不占位。
          {
            id: 'TMTVMIPAccessionNumber',
            inheritsFrom: 'ohif.overlayItem',
            title: 'Accession Number',
            label: '检查号:',
            condition: ({ viewportId, referenceInstance }) =>
              viewportId?.toLowerCase().includes('mip') && referenceInstance?.AccessionNumber,
            contentF: ({ referenceInstance }) => referenceInstance.AccessionNumber,
          },
        ],
      });

      /** 2026-12-10 功能说明：替换 CT 时，用对应的 PET 匹配项计算融合色表和 SUV 窗值。 */
      const getMatchedPET = (displaySets: unknown, petSelector?: string) => {
        const petDisplaySet = Array.isArray(displaySets)
          ? displaySets.find(displaySet => displaySet?.Modality === 'PT')
          : undefined;
        if (petDisplaySet || !petSelector) return petDisplaySet;

        const match = hangingProtocolService.getMatchDetails().displaySetMatchDetails.get(petSelector);
        return match && displaySetService.getDisplaySetByUID(match.displaySetInstanceUID);
      };
      hangingProtocolService.addCustomAttribute(
        'getTMTVFusionColormap',
        'Select the fusion palette for the matched PET series',
        function (this: { petSelector?: string }, displaySets) {
          return getDefaultFusionColormap(getMatchedPET(displaySets, this?.petSelector));
        }
      );
      hangingProtocolService.addCustomAttribute(
        //PT voi 范围自定义属性，窗宽窗位计算
        'getPTVOIRange',
        'get PT VOI based on corrected or not',
        function (this: { petSelector?: string }, displaySets) {
          const series = getMatchedPET(displaySets, this?.petSelector);
          const imageId = series?.images?.[0]?.imageId;
          const suvbw = imageId && MetadataProvider.get('scalingModule', imageId)?.suvbw;
          const range = getDefaultPetSuvVoiRange(series, suvbw);
          if (range) return csUtils.windowLevel.toWindowLevel(range.lower, range.upper);
        }
      );
    },
    onModeExit: ({ servicesManager, extensionManager }: withAppTypes) => {
      cancelTMTVPrintOperation();
      gpuUploadProbeCleanup?.();
      gpuUploadProbeCleanup = null;
      deferredMIPCleanup?.();
      deferredMIPCleanup = null;
      segmentationRenderGuardCleanup?.();
      segmentationRenderGuardCleanup = null;
      // 2026-10-12 清理对比布局折叠状态
      useCompareToggleStore.getState().reset();
      const {
        toolGroupService,
        syncGroupService,
        segmentationService,
        uiDialogService,
        uiModalService,
      } = servicesManager.services;

      // 2026-09-04 功能说明：先停止订阅和延迟 resize，防止销毁过程中有新事件访问旧视口。
      drainLifecycleSubscriptions(unsubscriptions);
      if (resizeTimer) {
        clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      runLifecycleCleanups([
        { label: 'dialog service', cleanup: () => uiDialogService.hideAll() },
        { label: 'modal service', cleanup: () => uiModalService.hide() },
      ]);

      // CRITICAL: Manually clean up tool instances BEFORE toolGroupService.destroy().
      // OrientationMarkerTool creates ResizeObservers and event listeners that are NOT
      // cleaned up by toolGroupService.destroy() or cornerstoneTools.destroy().
      // If we don't disconnect them here, the tool instances become orphaned (toolGroups=0)
      // but stay alive via ResizeObserver callbacks and event listener closures, preventing GC.
      // This MUST run while toolGroups still exist. Access toolGroups via toolGroupService
      // (NOT direct import of @cornerstonejs/tools, which may resolve to a different module instance).
      try {
        const toolGroupIds = toolGroupService.getToolGroupIds();
        toolGroupIds.forEach(tgId => {
          const tg = toolGroupService.getToolGroup(tgId);
          if (!tg) return;
          const toolInstances = (tg as any)._toolInstances || {};
          const toolNames = Object.keys(toolInstances);
          toolNames.forEach(name => {
            const tool = toolInstances[name];
            // Disconnect all ResizeObservers (OrientationMarkerTool creates one per viewport)
            if (tool._resizeObservers && tool._resizeObservers.size > 0) {
              tool._resizeObservers.forEach((ro: any) => {
                try {
                  ro.disconnect();
                } catch {}
              });
              tool._resizeObservers.clear();
            }
            // Clean up orientation marker widgets (VTK actors/widgets)
            if (tool.orientationMarkers) {
              const markerIds = Object.keys(tool.orientationMarkers);
              markerIds.forEach(vid => {
                const om = tool.orientationMarkers[vid];
                try {
                  om?.orientationWidget?.setEnabled(false);
                  om?.orientationWidget?.delete?.();
                  om?.actor?.delete?.();
                } catch {}
              });
              tool.orientationMarkers = {};
            }
            if (tool.updatingOrientationMarker) {
              tool.updatingOrientationMarker = {};
            }
            // Call the tool's own cleanup method if available
            try {
              tool.cleanUpData?.();
            } catch {}
          });
          // CRITICAL: Clear _toolInstances and toolOptions AFTER cleanup.
          // toolGroupService.destroy() only removes toolGroups from state.toolGroups
          // array (sets it to []); it does NOT clear _toolInstances. Without this,
          // the extension's onModeExit (which runs AFTER mode's onModeExit) tries to
          // iterate state.toolGroups to clear _toolInstances, but finds an empty array,
          // leaving tool instance references stuck in memory.
          (tg as any)._toolInstances = {};
          (tg as any).toolOptions = {};
        });
      } catch (e) {
        console.warn('[tmtv-mode] Tool instance cleanup failed', e);
      }

      // 2026-09-04 功能说明：每个单例独立清理，一个服务异常时仍继续释放其他大对象和监听器。
      runLifecycleCleanups([
        {
          label: 'lesion comparison service',
          cleanup: () => tmtvLesionComparisonService.destroy(),
        },
        { label: 'lesion highlight service', cleanup: () => tmtvLesionHighlightService.reset() },
        { label: 'lesion service', cleanup: () => tmtvLesionService.destroy() },
        {
          label: 'segment mask storage service',
          cleanup: () => tmtvSegmentMaskStorageService.reset(),
        },
        { label: 'crosshair service', cleanup: () => tmtvCrosshairService.reset() },
        { label: 'crosshair display service', cleanup: () => crosshairDisplayService.reset() },
        { label: 'session service', cleanup: () => tmtvSessionService.reset() },
        { label: 'comparison service', cleanup: () => tmtvComparisonService.reset() },
      ]);

      // 2026-09-04 功能说明：OHIF 服务逐项销毁，确保部分初始化或单项异常不会阻断后续释放。
      runLifecycleCleanups([
        { label: 'tool group service', cleanup: () => toolGroupService.destroy() },
        { label: 'sync group service', cleanup: () => syncGroupService.destroy() },
        { label: 'segmentation service', cleanup: () => segmentationService.destroy() },
      ]);
      // 2026-09-04 功能说明：渲染引擎由 Cornerstone 扩展的 onModeExit 统一销毁；
      // 此处提前销毁会与仍在卸载的 useViewportRendering 竞争，导致访问已删除的 imageData。
      // Delay DicomMetadataStore.clear() to allow in-flight image load requests to complete.
      // wadors/wadouri loaders have cancelFn=undefined, so HTTP requests already sent cannot
      // be cancelled. They need metadata available when createImage calls getImageFrame.
      // 10s is enough for most in-flight requests; cancelled in onModeEnter if user re-enters.
      if (metadataClearTimer) clearTimeout(metadataClearTimer);
      metadataClearTimer = setTimeout(() => {
        try {
          DicomMetadataStore.clear();
        } catch {}
        // Also clear the StudyMetaDataPromises cache in the DicomWebDataSource.
        // This Map caches retrieval Promises whose resolved results (DICOM tag
        // data: {Value, vr} objects, ~89,000+ per study) are retained via
        // Promise.reactions_or_result and never GC'd. Without this, switching
        // studies or exiting the viewer leaves DICOM metadata stuck in memory.
        try {
          // getActiveDataSource() returns an array of data sources
          const dataSources = extensionManager?.getActiveDataSource?.() || [];
          dataSources.forEach(ds => {
            try {
              ds?.clearStudyMetadataPromises?.();
            } catch {}
          });
        } catch {}
        metadataClearTimer = null;
      }, 10000);
    },
    validationTags: {
      study: [],
      series: [],
    },
    isValidMode: ({ modalities, study }) => {
      const modalities_list = modalities.split('\\');
      const invalidModalities = ['SM'];

      const isValid =
        modalities_list.includes('CT') &&
        study.mrn !== 'M1' &&
        modalities_list.includes('PT') &&
        !invalidModalities.some(modality => modalities_list.includes(modality)) &&
        // This is study is a 4D study with PT and CT and not a 3D study for the tmtv
        // mode, until we have a better way to identify 4D studies we will use the
        // StudyInstanceUID to identify the study
        // Todo: when we add the 4D mode which comes with a mechanism to identify
        // 4D studies we can use that
        study.studyInstanceUid !== '1.3.6.1.4.1.12842.1.1.14.3.20220915.105557.468.2963630849';

      // there should be both CT and PT modalities and the modality should not be SM
      return {
        valid: isValid,
        description: 'The mode requires both PT and CT series in the study',
      };
    },
    routes: [
      {
        path: 'tmtv',
        /*init: ({ servicesManager, extensionManager }) => {
          //defaultViewerRouteInit
        },*/
        layoutTemplate: ({ studyInstanceUIDs }) => {
          // 2026-09-22 功能说明：单次检查使用窄审核栏；双检查保留审核与对比并列所需宽度。
          const isComparisonStudy =
            Array.isArray(studyInstanceUIDs) && studyInstanceUIDs.length > 1;
          return {
            id: ohif.layout,
            props: {
              leftPanels: [ohif.thumbnailList],
              leftPanelResizable: true,
              leftPanelClosed: true,
              rightPanels: [tmtv.tmtv, tmtv.petSUV],
              rightPanelResizable: true,
              rightPanelInitialExpandedWidth: isComparisonStudy ? 420 : 300,
              rightPanelMinimumExpandedWidth: isComparisonStudy ? 400 : 280,
              // [2026-08-21 修改] 右侧面板默认展开
              rightPanelClosed: false,
              // [2026-09-04 新增] 屏蔽右侧面板顶部两个 tab 切换按钮（仅隐藏，不删除）
              rightPanelHideTabs: true,
              viewports: [
                {
                  namespace: cs3d.viewport,
                  displaySetsToDisplay: [ohif.sopClassHandler],
                },
              ],
            },
          };
        },
      },
    ],
    extensions: extensionDependencies,
    hangingProtocol: tmtv.hangingProtocol,
    sopClassHandlers: [ohif.sopClassHandler],
    ...modeConfiguration,
  };
}

const mode = {
  id,
  modeFactory,
  extensionDependencies,
};

export default mode;
