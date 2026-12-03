import { Types } from '@ohif/core';
import { HYDRATE_SEG_SYNC_GROUP } from './hpMNGrid';
import { studyWithImages } from './utils/studySelectors';
import { seriesWithImages } from './utils/seriesSelectors';
import { viewportOptions } from './utils/viewportOptions';

/**
 * 2026-12-03 功能说明：基础查看器（longitudinal 模式）默认挂片协议——固定 2x2 网格。
 * 前 4 个含图像的 display set 依次放入四个视口；不足 4 个序列时其余视口为空（allowUnmatchedView）。
 * 仅被基础查看器引用（modes/longitudinal 的 hangingProtocol: 'basicViewer2x2'），
 * 不影响 'default' 协议及其他模式（tmtv 使用自己的 MPR 协议）。
 */
export const hpBasicViewer2x2: Types.HangingProtocol.Protocol = {
  id: 'basicViewer2x2',
  name: 'BasicViewer2x2',
  description: 'Basic viewer default 2x2 grid layout',
  protocolMatchingRules: studyWithImages,
  toolGroupIds: ['default'],
  displaySetSelectors: {
    defaultDisplaySetId: {
      allowUnmatchedView: true,
      seriesMatchingRules: seriesWithImages,
    },
  },
  defaultViewport: {
    viewportOptions: {
      viewportType: 'stack',
      toolGroupId: 'default',
      syncGroups: [HYDRATE_SEG_SYNC_GROUP],
    },
    displaySets: [
      {
        id: 'defaultDisplaySetId',
        matchedDisplaySetsIndex: -1,
      },
    ],
  },
  stages: [
    {
      id: '2x2',
      name: '2x2',
      viewportStructure: {
        layoutType: 'grid',
        properties: {
          rows: 2,
          columns: 2,
        },
      },
      viewports: [
        {
          viewportOptions,
          displaySets: [
            {
              id: 'defaultDisplaySetId',
            },
          ],
        },
        {
          viewportOptions,
          displaySets: [
            {
              id: 'defaultDisplaySetId',
              matchedDisplaySetsIndex: 1,
            },
          ],
        },
        {
          viewportOptions,
          displaySets: [
            {
              id: 'defaultDisplaySetId',
              matchedDisplaySetsIndex: 2,
            },
          ],
        },
        {
          viewportOptions,
          displaySets: [
            {
              id: 'defaultDisplaySetId',
              matchedDisplaySetsIndex: 3,
            },
          ],
        },
      ],
    },
  ],
  numberOfPriorsReferenced: -1,
};

export default hpBasicViewer2x2;
