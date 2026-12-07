import { utils } from '@ohif/core';
import i18n from '@ohif/i18n';
const { formatDate } = utils;

export default {
  'studyBrowser.studyMenuItems': [],
  'studyBrowser.thumbnailMenuItems': [
    {
      id: 'tagBrowser',
      label: i18n.t('StudyBrowser:Tag Browser'),
      iconName: 'DicomTagBrowser',
      commands: 'openDICOMTagViewer',
    },
  ],
  'studyBrowser.sortFunctions': [
    {
      label: i18n.t('StudyBrowser:Series Number'),
      sortFunction: (a, b) => {
        return a?.SeriesNumber - b?.SeriesNumber;
      },
    },
    {
      label: i18n.t('StudyBrowser:Series Date'),
      sortFunction: (a, b) => {
        const dateA = new Date(formatDate(a?.SeriesDate));
        const dateB = new Date(formatDate(b?.SeriesDate));
        return dateB.getTime() - dateA.getTime();
      },
    },
  ],
  'studyBrowser.viewPresets': [
    {
      id: 'list',
      iconName: 'ListView',
      selected: false,
    },
    {
      id: 'thumbnails',
      iconName: 'ThumbnailView',
      selected: true,
    },
  ],
  'studyBrowser.studyMode': 'all',
  // 2026-12-04 功能说明：全局屏蔽缩略图面板检查过滤下拉中的“最近”tab（基础查看器与 tmtv
  // 共用此面板，均生效）。recent tab 的构建逻辑（createStudyBrowserTabs）保留未删除，
  // 需要恢复时移除本条默认注册即可。
  'studyBrowser.hideRecentTab': true,
  // 2026-12-07 功能说明：全局屏蔽缩略图行右下角的"图像信息"（三点菜单）图标（见
  // PanelStudyBrowser 中 ThumbnailMenuItems 的对应读取；基础查看器与 tmtv 共用，均生效）。
  // 图像信息入口改由各模式工具栏"图像信息"按钮提供（打开活动视口的 DICOM 标签浏览器），
  // 移除本条注册即可恢复缩略图上的图标。
  'studyBrowser.hideThumbnailMenu': true,
  // 2026-12-04 功能说明：全局屏蔽序列面板排序控件（“序列编号”下拉+方向按钮，见
  // StudyBrowserSort；排序 useEffect 照常执行，序列顺序不变）与视图切换按钮
  // （列表/缩略图，见 PanelStudyBrowserHeader）。基础查看器与 tmtv 共用此面板，均生效；
  // 控件实现保留，移除以下注册即可恢复。
  'studyBrowser.hideSort': true,
  'studyBrowser.hideViewPresets': true,
  // 2026-12-04 功能说明：全局屏蔽顶部导航栏右侧的“患者信息”按钮（HeaderPatientInfo，
  // 基础查看器与 tmtv 共用 ViewerLayout，均生效）。按钮及其展开的患者明细实现保留未删除，
  // 移除本条注册即可恢复。
  'viewerHeader.hidePatientInfo': true,
  'studyBrowser.thumbnailDoubleClickCallback': {
    callbacks: [
      ({ activeViewportId, servicesManager, commandsManager, isHangingProtocolLayout }) =>
        async displaySetInstanceUID => {
          const { hangingProtocolService, uiNotificationService } = servicesManager.services;
          let updatedViewports = [];
          const viewportId = activeViewportId;

          try {
            updatedViewports = hangingProtocolService.getViewportsRequireUpdate(
              viewportId,
              displaySetInstanceUID,
              isHangingProtocolLayout
            );
          } catch (error) {
            console.warn(error);
            uiNotificationService.show({
              title: i18n.t('StudyBrowser:Thumbnail Double Click'),
              message: i18n.t(
                'StudyBrowser:The selected display sets could not be added to the viewport.'
              ),
              type: 'error',
              duration: 3000,
            });
          }

          commandsManager.run('setDisplaySetsForViewports', {
            viewportsToUpdate: updatedViewports,
          });
        },
    ],
  },
};
