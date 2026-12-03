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
    rightPanels: [cornerstone.segmentation, tracked.measurements],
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
    // 2026-12-02 功能说明：基础查看器创建普通测量时不发起序列追踪。
    onModeEnter(props: withAppTypes) {
      props.servicesManager.services.customizationService.setCustomizations({
        'measurement.disableTrackingOnMeasure': { $set: true },
      });
      basicModeInstance.onModeEnter.call(this, props);
    },
    toolbarButtons: [
      ...basicModeInstance.toolbarButtons,
      // 2026-12-03 功能说明：复用已有描边图标和删除命令，移除基础查看器中选中的测量标注。
      {
        id: 'DeleteSelectedMeasurement',
        uiType: 'ohif.toolButton',
        props: {
          icon: 'Delete',
          label: i18n.t('MeasurementTable:Delete'),
          tooltip: i18n.t('ContextMenu:Delete measurement'),
          commands: {
            commandName: 'deleteActiveAnnotation',
            context: 'CORNERSTONE',
          },
        },
      },
    ],
    toolbarSections: {
      ...basicModeInstance.toolbarSections,
      // 2026-12-02 功能说明：在基础查看器的主工具栏屏蔽图像捕获入口，保留功能实现。
      primary: basicModeInstance.toolbarSections.primary.filter(toolId => toolId !== 'Capture'),
      // 2026-12-03 功能说明：测量菜单末尾提供删除入口，继续屏蔽样条 ROI 和智能边缘工具。
      MeasurementTools: [
        ...basicModeInstance.toolbarSections.MeasurementTools.filter(
          toolId => toolId !== 'SplineROI' && toolId !== 'LivewireContour'
        ),
        'DeleteSelectedMeasurement',
      ],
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
