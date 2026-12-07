import i18n from 'i18next';
import { id } from './id';
import { initToolGroups, toolbarButtons, cornerstone,
  ohif,
  dicomsr,
  dicomvideo,
  basicLayout,
  basicRoute,
  extensionDependencies as basicDependencies,
  mode as basicMode,
  modeInstance as basicModeInstance,
 } from '@ohif/mode-basic';

export const tracked = {
  measurements: '@ohif/extension-measurement-tracking.panelModule.trackedMeasurements',
  thumbnailList: '@ohif/extension-measurement-tracking.panelModule.seriesList',
  viewport: '@ohif/extension-measurement-tracking.viewportModule.cornerstone-tracked',
};

export const extensionDependencies = {
  // Can derive the versions at least process.env.from npm_package_version
  ...basicDependencies,
  '@ohif/extension-measurement-tracking': '^3.0.0',
};

export const longitudinalInstance = {
  ...basicLayout,
  id: ohif.layout,
  props: {
    ...basicLayout.props,
    leftPanels: [tracked.thumbnailList],
    // 2026-12-03 功能说明：基础查看器屏蔽右侧面板（分割/测量面板图标条）——置空 rightPanels，
    // panelService 不注册右侧面板，布局的 hasRightPanels 为 false，右侧竖条完全不渲染；
    // basicLayout 原始定义保留未删除，后续要恢复改回即可。
    rightPanels: [],
    viewports: [
      {
        namespace: tracked.viewport,
        // Re-use the display sets from basic
        displaySetsToDisplay: basicLayout.props.viewports[0].displaySetsToDisplay,
      },
      ...basicLayout.props.viewports,
      ],
    }
  };


export const longitudinalRoute =
    {
      ...basicRoute,
      path: 'longitudinal',
        /*init: ({ servicesManager, extensionManager }) => {
          //defaultViewerRouteInit
        },*/
      layoutInstance: longitudinalInstance,
    };

export const modeInstance = {
    ...basicModeInstance,
    // TODO: We're using this as a route segment
    // We should not be.
    id,
    routeName: 'viewer',
    displayName: i18n.t('Modes:Basic Viewer'),
    // 2026-12-03 功能说明：基础查看器默认使用 2x2 网格挂片协议（basicViewer2x2，前 4 个
    // 含图像序列依次入四象限），替代原 'default' 1x1 协议；仅本模式引用，不影响 tmtv（MPR 协议）。
    hangingProtocol: 'basicViewer2x2',
    // 2026-12-02 功能说明：基础查看器创建普通测量时不发起序列追踪。
    // 2026-12-03 功能说明：屏蔽基础查看器布局下拉菜单中的“高级”分区（多平面重建/三维布局等），
    // 仅在本模式下生效（Mode 作用域，切换模式自动清除），不影响 tmtv 等其他模式。
    onModeEnter(props: withAppTypes) {
      props.servicesManager.services.customizationService.setCustomizations({
        'measurement.disableTrackingOnMeasure': { $set: true },
        'layoutSelector.advancedPresetGenerator': () => [],
        // 2026-12-04 功能说明：基础查看器隐藏头部返回按钮（Mode 作用域，切换模式自动清除；
        // tmtv 未设置该项，返回按钮不受影响）。
        // 注：“最近”tab 已在 extension-default 的 studyBrowserCustomization 中全局屏蔽，
        // 此处无需再设置 studyBrowser.hideRecentTab。
        'viewerHeader.hideReturnButton': { $set: true },
        // 2026-12-04 功能说明：基础查看器左侧面板标题“检查”改为“缩略图”并左对齐（Mode 作用域，
        // 切换模式自动清除；tmtv 未设置，标题“检查”与居中样式均不受影响）。
        'sidePanel.leftPanelTitle': '缩略图',
        'sidePanel.leftPanelTitleAlignLeft': { $set: true },
        // 2026-12-04 功能说明：基础查看器左侧面板收起按钮图标换为 IconCollapsePanel
        // （桌面 收起面板.svg）；右侧面板本模式已置空（rightPanels: []），无需设置。
        'sidePanel.leftCloseIconName': 'IconCollapsePanel',
        // 2026-12-04 功能说明：屏蔽折叠态竖条上的缩略图面板 tab 图标（折叠后只留
        // 展开/收起按钮），移除本行注册即可恢复图标。
        'sidePanel.hideCollapsedTabIcons': { $set: true },
        // 2026-12-04 功能说明：基础查看器缩略图面板头部 settings 滑条图标隐藏，其位置直接
        // 渲染“全部”检查下拉框（StudyBrowserViewOptions，无需点击图标即可切换检查）。
        // Mode 作用域，tmtv 未设置：tmtv 的 settings 图标及点击展开下拉的原有行为保持不变。
        'studyBrowser.hideSettingsIcon': { $set: true },
        // 2026-12-03 功能说明：基础查看器视口叠加层上移，消除四角信息上方的空行
        // （默认 .overlay-top 有 2.15rem 顶部留白），与 tmtv 的处理一致。
        'viewportOverlay.topOffset': '0',
        // 2026-12-03 功能说明：基础查看器视口右上角叠加患者信息（姓名 / 性别年龄 / 登记号），
        // 与 tmtv 模式右上角保持一致；左上（检查日期+序列描述）、左下（窗宽窗位）、
        // 右下（实例号 I: xxx (x/x)）沿用默认定制，无需覆盖。
        'viewportOverlay.topRight': [
          {
            id: 'BasicViewerPatientName',
            inheritsFrom: 'ohif.overlayItem',
            title: 'Patient Name',
            condition: ({ referenceInstance }) => referenceInstance?.PatientName,
            // PatientName 为 DICOM PN 类型（对象 {Alphabetic}），必须用 formatPN 转字符串，
            // 直接返回对象会导致 React 渲染报错
            contentF: ({ referenceInstance, formatters: { formatPN } }) =>
              formatPN(referenceInstance.PatientName),
          },
          {
            id: 'BasicViewerPatientSexAge',
            inheritsFrom: 'ohif.overlayItem',
            title: 'Sex Age',
            condition: ({ referenceInstance }) =>
              referenceInstance && (referenceInstance.PatientSex || referenceInstance.PatientAge),
            contentF: ({ referenceInstance }) =>
              [referenceInstance.PatientSex, referenceInstance.PatientAge]
                .filter(Boolean)
                .join(' '),
          },
          {
            id: 'BasicViewerPatientID',
            inheritsFrom: 'ohif.overlayItem',
            title: 'Patient ID',
            condition: ({ referenceInstance }) => referenceInstance?.PatientID,
            contentF: ({ referenceInstance }) => referenceInstance.PatientID,
          },
        ],
      });
      basicModeInstance.onModeEnter.call(this, props);
    },
    toolbarButtons: [
      // 2026-12-03 功能说明：布局按钮增加“布局”文字标签，与 TMTV 模式的布局按钮外观保持一致（仅基础查看器生效，不影响其他模式）。
      ...basicModeInstance.toolbarButtons.map(button => {
        if (button.id === 'Layout') {
          return { ...button, props: { ...button.props, label: '布局' } };
        }
        // 2026-12-03 功能说明：基础查看器将切片滚动按钮及提示显示为“堆栈”。
        if (button.id === 'StackScroll') {
          const label = i18n.t('Buttons:Stack');
          return { ...button, props: { ...button.props, label, tooltip: label } };
        }
        // 2026-12-03 功能说明：图像切片同步按钮图标改为与 TMTV 同步按钮一致的 icon-sync，
        // 标签由“图像切片同步”改为“同步”。
        if (button.id === 'ImageSliceSync') {
          return {
            ...button,
            props: { ...button.props, icon: 'icon-sync', label: '同步' },
          };
        }
        // 2026-12-03 功能说明：灰度反转按钮标签改为“反色”，图标换为新加的 icon-invert-color
        // （半填充圆形，取自桌面 反色.svg）。
        if (button.id === 'invert') {
          return {
            ...button,
            props: { ...button.props, icon: 'icon-invert-color', label: '反色' },
          };
        }
        // 2026-12-07 功能说明：DICOM 标签浏览器按钮（原"标签浏览器"）标签改为"图像信息"——
        // 缩略图上的"图像信息"图标已屏蔽（studyBrowser.hideThumbnailMenu），此按钮成为
        // 唯一入口，点击打开活动视口图像的 DICOM 标签浏览器（openDICOMTagViewer 不传
        // displaySetInstanceUID 时默认取活动视口的 displaySet）。
        if (button.id === 'TagBrowser') {
          return {
            ...button,
            props: { ...button.props, label: '图像信息', tooltip: '图像信息' },
          };
        }
        return button;
      }),
      // 2026-12-04 功能说明：删除按钮改为删除当前活动视口的全部测量（无需先选中测量标注）。
      // 命令 clearActiveViewportMeasurements 为新增命令，原 deleteActiveAnnotation（删选中）保留未动。
      {
        id: 'DeleteSelectedMeasurement',
        uiType: 'ohif.toolButton',
        props: {
          icon: 'Delete',
          label: i18n.t('MeasurementTable:Delete'),
          tooltip: i18n.t('ContextMenu:Delete measurement'),
          commands: {
            commandName: 'clearActiveViewportMeasurements',
            context: 'CORNERSTONE',
          },
        },
      },
    ],
    toolbarSections: {
      ...basicModeInstance.toolbarSections,
      // 2026-12-02 功能说明：在基础查看器的主工具栏屏蔽图像捕获入口，保留功能实现。
      // 2026-12-03 功能说明：MoreTools 下拉改为平铺——图像切片同步/参考线/堆栈/灰度反转/
      // 探针等按钮直接显示在主工具栏，移除下拉入口本身。
      // 2026-12-07 功能说明：重置视图/顺时针旋转/水平翻转三个按钮移到工具栏最前
      // （测量按钮之前）；仅调整 primary 顺序，tmtv 模式的工具栏不受影响。
      primary: [
        'Reset',
        // 2026-12-07 功能说明：图像信息按钮放在重置视图按钮后面（缩略图三点图标已屏蔽，
        // 此为唯一入口；label 已在上方 map 中覆盖为"图像信息"）。
        'TagBrowser',
        'rotate-right',
        'flipHorizontal',
        ...basicModeInstance.toolbarSections.primary.filter(
          toolId => toolId !== 'Capture' && toolId !== 'MoreTools'
        ),
        'ImageSliceSync',
        'ReferenceLines',
        'StackScroll',
        'invert',
        'Probe',
      ],
      // 2026-12-03 功能说明：MoreTools 下拉中未圈选的工具（图像叠加/动态播放/角度/Cobb 角/
      // 放大/定标/DICOM 标签浏览器等）暂时屏蔽：该分区置空，按钮定义在 mode-basic 中原样保留。
      MoreTools: [],
      // 2026-12-03 功能说明：测量菜单末尾提供删除入口，继续屏蔽样条 ROI 和智能边缘工具。
      MeasurementTools: [
        ...basicModeInstance.toolbarSections.MeasurementTools.filter(
          toolId => toolId !== 'SplineROI' && toolId !== 'LivewireContour'
        ),
        'DeleteSelectedMeasurement',
      ],
      // 2026-12-03 功能说明：视口左上角置空——数据叠加(dataOverlayMenu)暂时屏蔽（按钮定义保留），
      // 方位切换(orientationMenu)移到左下角、置于窗位前面，与 tmtv 模式布局一致。
      'viewportActionMenu.topLeft': [],
      'viewportActionMenu.bottomLeft': ['orientationMenu', 'windowLevelMenu'],
    },
    routes: [
      longitudinalRoute
    ],
    extensions: extensionDependencies,
  };

const mode = {
  ...basicMode,
  id,
  modeInstance,
  extensionDependencies,
};

export default mode;
export { initToolGroups, toolbarButtons };
