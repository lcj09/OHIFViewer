import {
  ctAXIAL,
  ctCORONAL,
  ctSAGITTAL,
  fusionAXIAL,
  fusionCORONAL,
  fusionSAGITTAL,
  mipAXIAL, // [2026-05-11 新增] MIP轴位视图，用于轴位2x2布局
  mipCORONAL, // [2026-05-11 新增] MIP冠状位视图，用于冠状位2x2布局
  mipSAGITTAL,
  ptAXIAL,
  ptCORONAL,
  ptSAGITTAL,
  tmtvLoadingProgressMode,
} from './utils/hpViewports';
import buildCompareSyncGroups from './utils/comparisonSyncGroups';
import { COMPARISON_LAYOUTS, TMTV_COMPARE_PROTOCOL_ID } from './utils/comparisonLayouts';

const studyIndexMatchingRule = (studyInstanceUIDsIndex: number) => ({
  attribute: 'studyInstanceUIDsIndex',
  from: 'options',
  required: true,
  constraint: {
    equals: { value: studyInstanceUIDsIndex },
  },
});

const reconstructableModalityRule = (modality: 'CT' | 'PT') => ({
  attribute: 'Modality',
  required: true,
  constraint: {
    equals: {
      value: modality,
    },
  },
});

const reconstructableRule = {
  attribute: 'isReconstructable',
  required: true,
  constraint: {
    equals: {
      value: true,
    },
  },
};

const preferredUrlSeriesRule = {
  attribute: 'isDisplaySetFromUrl',
  weight: 20,
  constraint: {
    equals: true,
  },
};

const createStudyModalitySelector = (studyInstanceUIDsIndex: number, modality: 'CT' | 'PT') => ({
  studyMatchingRules: [studyIndexMatchingRule(studyInstanceUIDsIndex)],
  seriesMatchingRules: [
    reconstructableModalityRule(modality),
    reconstructableRule,
    preferredUrlSeriesRule,
  ],
});

/**
 * 2026-08-28 功能说明：创建对比模式体积视口，并按检查侧和模态绑定同步组。
 */
const createCompareVolumeViewport = ({
  viewportId,
  side,
  modality,
  orientation = 'axial',
  displaySets,
}) => ({
  viewportOptions: {
    viewportId,
    viewportType: 'volume',
    orientation,
    // [2026-08-28 功能] 新增 MIP 分支，toolGroupId=mipToolGroup，背景白色与原 mipSAGITTAL 一致
    toolGroupId:
      modality === 'CT'
        ? 'ctToolGroup'
        : modality === 'PT'
          ? 'ptToolGroup'
          : modality === 'MIP'
            ? 'mipToolGroup'
            : 'fusionToolGroup',
    ...(modality === 'PT' || modality === 'MIP' ? { background: [1, 1, 1] } : {}),
    initialImageOptions: {
      // 2026-08-31 功能说明：MIP 围绕体积中心旋转，不能像普通切片一样定位在首层。
      preset: modality === 'Fusion' || modality === 'MIP' ? 'middle' : 'first',
    },
    // [2026-08-28 修复] 补充 syncGroups，确保同侧 CT/PT/Fusion 缩放率一致
    syncGroups: buildCompareSyncGroups(side, modality),
    // [2026-08-28 功能] 标记对比视口归属，供覆盖层和后续工具作用对象隔离复用。
    customViewportProps: {
      tmtvComparisonSide: side,
      tmtvComparisonModality: modality,
      // 2026-11-26 功能说明：由基线 CT 视口挂载一条进度条，汇总两侧体数据。
      ...(side === 'Baseline' && modality === 'CT'
        ? { volumeLoadingProgressMode: tmtvLoadingProgressMode }
        : {}),
    },
  },
  displaySets,
});

const ptCompareDisplaySetOptions = {
  voi: {
    custom: 'getPTVOIRange',
  },
  voiInverted: true,
};

const getFusionComparePTDisplaySetOptions = (petSelector: string) => ({
  colormap: {
    custom: 'getTMTVFusionColormap',
    petSelector,
  },
  voi: {
    custom: 'getPTVOIRange',
    petSelector,
  },
});

// [2026-08-28 功能] MIP 视口 displaySet 选项，复用 PT 数据做最大密度投影（参照原 mipSAGITTAL）
const mipCompareDisplaySetOptions = {
  blendMode: 'MIP',
  slabThickness: 500,
  voi: {
    custom: 'getPTVOIRange',
  },
  voiInverted: true,
};

const baselineCTCompare = createCompareVolumeViewport({
  viewportId: 'baselineCTAxial',
  side: 'Baseline',
  modality: 'CT',
  displaySets: [{ id: 'baselineCTDisplaySet' }],
});

const followupCTCompare = createCompareVolumeViewport({
  viewportId: 'followupCTAxial',
  side: 'Follow-up',
  modality: 'CT',
  displaySets: [{ id: 'followupCTDisplaySet' }],
});

const baselinePTCompare = createCompareVolumeViewport({
  viewportId: 'baselinePTAxial',
  side: 'Baseline',
  modality: 'PT',
  displaySets: [{ id: 'baselinePTDisplaySet', options: ptCompareDisplaySetOptions }],
});

const followupPTCompare = createCompareVolumeViewport({
  viewportId: 'followupPTAxial',
  side: 'Follow-up',
  modality: 'PT',
  displaySets: [{ id: 'followupPTDisplaySet', options: ptCompareDisplaySetOptions }],
});

const baselineFusionCompare = createCompareVolumeViewport({
  viewportId: 'baselineFusionAxial',
  side: 'Baseline',
  modality: 'Fusion',
  displaySets: [
    { id: 'baselineCTDisplaySet' },
    {
      id: 'baselinePTDisplaySet',
      options: getFusionComparePTDisplaySetOptions('baselinePTDisplaySet'),
    },
  ],
});

const followupFusionCompare = createCompareVolumeViewport({
  viewportId: 'followupFusionAxial',
  side: 'Follow-up',
  modality: 'Fusion',
  displaySets: [
    { id: 'followupCTDisplaySet' },
    {
      id: 'followupPTDisplaySet',
      options: getFusionComparePTDisplaySetOptions('followupPTDisplaySet'),
    },
  ],
});

// [2026-08-28 功能] 对比模式 MIP 视口，复用各自 PT displaySet 做最大密度投影，方位 sagittal 与原 mipSAGITTAL 一致
const baselineMIPCompare = createCompareVolumeViewport({
  viewportId: 'baselineMIPSagittal',
  side: 'Baseline',
  modality: 'MIP',
  orientation: 'sagittal',
  displaySets: [{ id: 'baselinePTDisplaySet', options: mipCompareDisplaySetOptions }],
});

const followupMIPCompare = createCompareVolumeViewport({
  viewportId: 'followupMIPSagittal',
  side: 'Follow-up',
  modality: 'MIP',
  orientation: 'sagittal',
  displaySets: [{ id: 'followupPTDisplaySet', options: mipCompareDisplaySetOptions }],
});

/**
 * [2026-08-28 功能] TMTV 两次检查对比布局：左 Baseline 2x2，右 Follow-up 2x2。
 *
 * 布局结构：2行 × 4列（grid 按行填充）
 *   ┌──────────────┬──────────────┬──────────────┬──────────────┐
 *   │ Baseline CT  │ Baseline PT  │ Follow-up CT │ Follow-up PT │
 *   ├──────────────┼──────────────┼──────────────┼──────────────┤
 *   │ Baseline Fsn │ Baseline MIP │ Follow-up Fsn│ Follow-up MIP│
 *   └──────────────┴──────────────┴──────────────┴──────────────┘
 * 左两列=Baseline（CT/PT/Fusion/MIP），右两列=Follow-up（CT/PT/Fusion/MIP）。
 */
/** 2026-12-22 功能说明：切换对比布局时保留视口 ID 和检查侧绑定，MIP 保持矢状位。 */
const compareStages: AppTypes.HangingProtocol.ProtocolStage[] = COMPARISON_LAYOUTS.map(
  ({ id, title, orientation, rows, columns }) => {
    const viewports =
      columns === 2
        ? [
            baselineCTCompare,
            followupCTCompare,
            baselinePTCompare,
            followupPTCompare,
            baselineFusionCompare,
            followupFusionCompare,
            baselineMIPCompare,
            followupMIPCompare,
          ]
        : [
            baselineCTCompare,
            baselinePTCompare,
            followupCTCompare,
            followupPTCompare,
            baselineFusionCompare,
            baselineMIPCompare,
            followupFusionCompare,
            followupMIPCompare,
          ];
    return {
      id,
      name: title,
      stageActivation: { enabled: { minViewportsMatched: viewports.length } },
      viewportStructure: { layoutType: 'grid', properties: { rows, columns } },
      viewports: viewports.map(viewport => ({
        ...viewport,
        viewportOptions: {
          ...viewport.viewportOptions,
          orientation:
            viewport.viewportOptions.toolGroupId === 'mipToolGroup' ? 'sagittal' : orientation,
        },
      })),
    };
  }
);

/**
 * represents a 3x4 viewport layout configuration. The layout displays CT axial, sagittal, and coronal
 * images in the first row, PT axial, sagittal, and coronal images in the second row, and fusion axial,
 * sagittal, and coronal images in the third row. The fourth column is fully spanned by a MIP sagittal
 * image, covering all three rows. It has synchronizers for windowLevel for all CT and PT images, and
 * also camera synchronizer for each orientation
 */
const stage1: AppTypes.HangingProtocol.ProtocolStage = {
  name: 'default',
  id: 'default',
  viewportStructure: {
    layoutType: 'grid',
    properties: {
      rows: 3,
      columns: 4,
      layoutOptions: [
        {
          x: 0,
          y: 0,
          width: 1 / 4,
          height: 1 / 3,
        },
        {
          x: 1 / 4,
          y: 0,
          width: 1 / 4,
          height: 1 / 3,
        },
        {
          x: 2 / 4,
          y: 0,
          width: 1 / 4,
          height: 1 / 3,
        },
        {
          x: 0,
          y: 1 / 3,
          width: 1 / 4,
          height: 1 / 3,
        },
        {
          x: 1 / 4,
          y: 1 / 3,
          width: 1 / 4,
          height: 1 / 3,
        },
        {
          x: 2 / 4,
          y: 1 / 3,
          width: 1 / 4,
          height: 1 / 3,
        },
        {
          x: 0,
          y: 2 / 3,
          width: 1 / 4,
          height: 1 / 3,
        },
        {
          x: 1 / 4,
          y: 2 / 3,
          width: 1 / 4,
          height: 1 / 3,
        },
        {
          x: 2 / 4,
          y: 2 / 3,
          width: 1 / 4,
          height: 1 / 3,
        },
        {
          x: 3 / 4,
          y: 0,
          width: 1 / 4,
          height: 1,
        },
      ],
    },
  },
  viewports: [
    ctAXIAL,
    ctSAGITTAL,
    ctCORONAL,
    ptAXIAL,
    ptSAGITTAL,
    ptCORONAL,
    fusionAXIAL,
    fusionSAGITTAL,
    fusionCORONAL,
    mipSAGITTAL,
  ],
  createdDate: '2021-02-23T18:32:42.850Z',
};

/**
 * The layout displays CT axial image in the top-left viewport, fusion axial image
 * in the top-right viewport, PT axial image in the bottom-left viewport, and MIP
 * sagittal image in the bottom-right viewport. The layout follows a simple grid
 * pattern with 2 rows and 2 columns. It includes synchronizers as well.
 */
const stage2 = {
  name: 'Fusion 2x2',
  id: 'Fusion-2x2',
  viewportStructure: {
    layoutType: 'grid',
    properties: {
      rows: 2,
      columns: 2,
    },
  },
  viewports: [ctAXIAL, fusionAXIAL, ptAXIAL, mipSAGITTAL],
};

/**
 * [2026-05-11 修改] 轴位 2×2 布局
 *
 * 布局结构：2行 × 2列
 *   ┌─────────────┬─────────────┐
 *   │  CT 轴位    │  PET 轴位   │
 *   ├─────────────┼─────────────┤
 *   │ Fusion 轴位 │   MIP 图    │
 *   └─────────────┴─────────────┘
 *
 * 注意：此布局中每个 toolGroup 只有1个视口，
 * 十字线工具无法在不同方向之间画参考线（需要至少2个不同方向的视口）。
 * 但通过安全补丁，十字线工具不会崩溃。
 */
const stage3: AppTypes.HangingProtocol.ProtocolStage = {
  name: 'Axial',
  id: '2x3-layout',
  viewportStructure: {
    layoutType: 'grid',
    properties: {
      rows: 2,
      columns: 2,
    },
  },
  viewports: [ctAXIAL, ptAXIAL, fusionAXIAL, mipSAGITTAL],
};

/** 2026-11-25 功能说明：提供与默认横断面布局相同的 CT/PT/Fusion 视口，单独对照移除 MIP 的加载耗时。 */
const stageAxialNoMIP: AppTypes.HangingProtocol.ProtocolStage = {
  name: 'Axial (no MIP)',
  id: 'axial-no-mip-layout',
  viewportStructure: {
    layoutType: 'grid',
    properties: {
      rows: 2,
      columns: 2,
      layoutOptions: [
        { x: 0, y: 0, width: 1 / 2, height: 1 / 2 },
        { x: 1 / 2, y: 0, width: 1 / 2, height: 1 / 2 },
        { x: 0, y: 1 / 2, width: 1 / 2, height: 1 / 2 },
      ],
    },
  },
  viewports: [ctAXIAL, ptAXIAL, fusionAXIAL],
};

/** 2026-09-18 功能说明：通过 URL 参数隔离 CT、PET 和后续视口，定位 GPU 进程内存增量。 */
function getMemoryProbeStage(): AppTypes.HangingProtocol.ProtocolStage | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const probe = new URLSearchParams(window.location.search).get('tmtvMemoryProbe');
  let diagnosticViewports: typeof stage3.viewports | null = null;
  switch (probe) {
    case 'ct':
      diagnosticViewports = [ctAXIAL];
      break;
    case 'pt':
      diagnosticViewports = [ptAXIAL];
      break;
    case 'ctpt':
      diagnosticViewports = stage3.viewports.slice(0, 2);
      break;
    case 'fusion':
      diagnosticViewports = stage3.viewports.slice(0, 3);
      break;
  }
  if (!diagnosticViewports) {
    return null;
  }

  return {
    ...stage3,
    id: `tmtv-memory-probe-${probe}`,
    name: `Memory probe ${probe}`,
    viewports: diagnosticViewports,
  };
}

/**
 * [2026-05-11 修改] 矢状位 2×2 布局
 *
 * 布局结构：2行 × 2列
 *   ┌─────────────┬─────────────┐
 *   │ CT 矢状位   │ PET 矢状位  │
 *   ├─────────────┼─────────────┤
 *   │Fusion矢状位 │   MIP 图    │
 *   └─────────────┴─────────────┘
 */
const stage4: AppTypes.HangingProtocol.ProtocolStage = {
  name: 'Sagittal',
  id: '2x4-layout',
  viewportStructure: {
    layoutType: 'grid',
    properties: {
      rows: 2,
      columns: 2,
    },
  },
  viewports: [ctSAGITTAL, ptSAGITTAL, fusionSAGITTAL, mipSAGITTAL],
};

/**
 * [2026-05-11 新增] 冠状位 2×2 布局
 *
 * 布局结构：2行 × 2列
 *   ┌─────────────┬─────────────┐
 *   │ CT 冠状位   │ PET 冠状位  │
 *   ├─────────────┼─────────────┤
 *   │Fusion冠状位 │   MIP 图    │
 *   └─────────────┴─────────────┘
 */
const stage5: AppTypes.HangingProtocol.ProtocolStage = {
  name: 'Coronal',
  id: 'coronal-mip-layout',
  viewportStructure: {
    layoutType: 'grid',
    properties: {
      rows: 2,
      columns: 2,
    },
  },
  viewports: [ctCORONAL, ptCORONAL, fusionCORONAL, mipCORONAL],
};

/**
 * [2026-05-11 恢复] 原始 2×3 布局（CT + PT 三视图）
 *
 * 布局结构：2行 × 3列
 *   ┌─────────────┬─────────────┬─────────────┐
 *   │  CT 轴位    │ CT 矢状位   │ CT 冠状位   │
 *   ├─────────────┼─────────────┼─────────────┤
 *   │  PT 轴位    │ PT 矢状位   │ PT 冠状位   │
 *   └─────────────┴─────────────┴─────────────┘
 *
 * 十字线：✅ 正常工作（每个toolGroup有3个不同方向视口）
 */
const stage6: AppTypes.HangingProtocol.ProtocolStage = {
  name: '2x3',
  id: '2x3-original-layout',
  viewportStructure: {
    layoutType: 'grid',
    properties: {
      rows: 2,
      columns: 3,
    },
  },
  viewports: [ctAXIAL, ctSAGITTAL, ctCORONAL, ptAXIAL, ptSAGITTAL, ptCORONAL],
};

/**
 * [2026-05-11 恢复] 原始 2×4 布局（PT三视图 + MIP + Fusion三视图）
 *
 * 布局结构：2行 × 4列（MIP跨行）
 *   ┌─────────────┬─────────────┬─────────────┬─────────────┐
 *   │ PT 冠状位   │ PT 矢状位   │  PT 轴位    │             │
 *   ├─────────────┼─────────────┼─────────────┤   MIP 图    │
 *   │Fusion冠状位 │Fusion矢状位 │Fusion轴位   │             │
 *   └─────────────┴─────────────┴─────────────┴─────────────┘
 *
 * 十字线：✅ 正常工作（ptToolGroup和fusionToolGroup各有3个方向视口）
 */
const stage7: AppTypes.HangingProtocol.ProtocolStage = {
  name: '2x4',
  id: '2x4-original-layout',
  viewportStructure: {
    layoutType: 'grid',
    properties: {
      rows: 2,
      columns: 4,
      layoutOptions: [
        { x: 0, y: 0, width: 1 / 4, height: 1 / 2 },
        { x: 1 / 4, y: 0, width: 1 / 4, height: 1 / 2 },
        { x: 2 / 4, y: 0, width: 1 / 4, height: 1 / 2 },
        { x: 3 / 4, y: 0, width: 1 / 4, height: 1 },
        { x: 0, y: 1 / 2, width: 1 / 4, height: 1 / 2 },
        { x: 1 / 4, y: 1 / 2, width: 1 / 4, height: 1 / 2 },
        { x: 2 / 4, y: 1 / 2, width: 1 / 4, height: 1 / 2 },
      ],
    },
  },
  viewports: [
    ptCORONAL,
    ptSAGITTAL,
    ptAXIAL,
    mipSAGITTAL,
    fusionCORONAL,
    fusionSAGITTAL,
    fusionAXIAL,
  ],
};

/**
 * [2026-05-11 新增] TMTV 专用 MPR 布局（Fusion 三视图 + 十字线）
 *
 * 布局结构：1行 × 3列
 *   ┌─────────────┬─────────────┬─────────────┐
 *   │Fusion 轴位  │Fusion矢状位 │Fusion冠状位  │
 *   └─────────────┴─────────────┴─────────────┘
 *
 * 特点：
 *   - 所有视口使用 fusionToolGroup，加载 Fusion 融合图像
 *   - fusionToolGroup 有3个不同方向视口 → Crosshairs 正常工作 ✅
 *   - 无论选中 CT/PET/Fusion 视口，都显示 Fusion 图像
 */
const stage8: AppTypes.HangingProtocol.ProtocolStage = {
  name: 'MPR',
  id: 'tmtv-mpr-layout',
  viewportStructure: {
    layoutType: 'grid',
    properties: {
      rows: 1,
      columns: 3,
    },
  },
  viewports: [fusionAXIAL, fusionSAGITTAL, fusionCORONAL],
};

// const stage0: AppTypes.HangingProtocol.ProtocolStage = {
//   name: 'Fusion 1x3',
//   viewportStructure: {
//     layoutType: 'grid',
//     properties: {
//       rows: 1,
//       columns: 3,
//     },
//   },
//   viewports: [fusionAXIAL, fusionSAGITTAL, fusionCORONAL],
// };

const ptCT: AppTypes.HangingProtocol.Protocol = {
  id: '@ohif/extension-tmtv.hangingProtocolModule.ptCT',
  locked: true,
  name: 'Default',
  createdDate: '2021-02-23T19:22:08.894Z',
  modifiedDate: '2022-10-04T19:22:08.894Z',
  availableTo: {},
  editableBy: {},
  // [2026-05-11] 图像加载策略配置
  // 可选值: 'default' | 'interleaveTopToBottom' | 'interleaveCenter' | 'nth'
  // 注意：'nth' 策略可能导致布局切换时出现 VOI 同步错误
  imageLoadStrategy: 'interleaveTopToBottom',
  //匹配规则，必须包含 PT 和 CT
  protocolMatchingRules: [
    {
      attribute: 'ModalitiesInStudy',
      constraint: {
        contains: ['CT', 'PT'],
      },
    },
    {
      attribute: 'StudyDescription',
      constraint: {
        contains: 'PETCT',
      },
    },
    {
      attribute: 'StudyDescription',
      constraint: {
        contains: 'PET/CT',
      },
    },
  ],
  // DisplaySet 选择器
  displaySetSelectors: {
    ctDisplaySet: {
      seriesMatchingRules: [
        {
          attribute: 'Modality',
          constraint: {
            equals: {
              value: 'CT',
            },
          },
          required: true,
        },
        {
          attribute: 'isReconstructable',
          constraint: {
            equals: {
              value: true,
            },
          },
          required: true,
        },
        {
          attribute: 'SeriesDescription',
          constraint: {
            contains: 'CT',
          },
        },
        {
          attribute: 'SeriesDescription',
          constraint: {
            contains: 'CT WB',
          },
        },
      ],
    },
    ptDisplaySet: {
      seriesMatchingRules: [
        {
          attribute: 'Modality',
          constraint: {
            equals: 'PT',
          },
          required: true,
        },
        {
          attribute: 'isReconstructable',
          constraint: {
            equals: {
              value: true,
            },
          },
          required: true,
        },
        {
          attribute: 'SeriesDescription',
          constraint: {
            contains: 'Corrected',
          },
        },
        {
          weight: 2,
          attribute: 'SeriesDescription',
          constraint: {
            doesNotContain: {
              value: 'Uncorrected',
            },
          },
        },
      ],
    },
  },
  // [2026-05-11 修改] 扩展stages数组，新增冠状位2x2、原始2x3、原始2x4、TMTV MPR布局
  // 2026-11-25 功能说明：恢复原有含 MIP 的默认横断面布局，并保留无 MIP 对照布局。
  //可选的多种布局
  stages: [
    getMemoryProbeStage() || stage3,
    stageAxialNoMIP,
    stage1,
    stage2,
    stage4,
    stage5,
    stage6,
    stage7,
    stage8,
  ],
  numberOfPriorsReferenced: -1,
};

/**
 * [2026-08-28 功能] TMTV 两次检查对比协议，复用 basic hpCompare 的 studyInstanceUIDsIndex 分流思路。
 */
const ptCTCompare: AppTypes.HangingProtocol.Protocol = {
  id: TMTV_COMPARE_PROTOCOL_ID,
  locked: true,
  name: 'TMTV Compare',
  description: 'Compare two PET/CT studies in TMTV',
  createdDate: '2026-08-28T00:00:00.000Z',
  modifiedDate: '2026-08-28T00:00:00.000Z',
  availableTo: {},
  editableBy: {},
  imageLoadStrategy: 'interleaveTopToBottom',
  numberOfPriorsReferenced: 1,
  protocolMatchingRules: [
    {
      id: 'Two PET CT Studies',
      weight: 1000,
      attribute: 'StudyInstanceUID',
      from: 'prior',
      required: true,
      constraint: {
        notNull: true,
      },
    },
  ],
  // [2026-08-28 功能] 新增 mipToolGroup，供 MIP 视口使用
  toolGroupIds: ['ctToolGroup', 'ptToolGroup', 'fusionToolGroup', 'mipToolGroup'],
  displaySetSelectors: {
    baselineCTDisplaySet: createStudyModalitySelector(0, 'CT'),
    baselinePTDisplaySet: createStudyModalitySelector(0, 'PT'),
    followupCTDisplaySet: createStudyModalitySelector(1, 'CT'),
    followupPTDisplaySet: createStudyModalitySelector(1, 'PT'),
  },
  stages: compareStages,
};

function getHangingProtocolModule() {
  return [
    {
      name: ptCT.id,
      protocol: ptCT,
    },
    {
      name: ptCTCompare.id,
      protocol: ptCTCompare,
    },
  ];
}

export default getHangingProtocolModule;
