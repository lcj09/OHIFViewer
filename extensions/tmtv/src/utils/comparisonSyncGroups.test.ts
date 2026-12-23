import buildCompareSyncGroups from './comparisonSyncGroups';
import { TMTV_SAME_STUDY_CAMERA_TYPE } from './createTMTVSameStudyCameraSynchronizer';
import getHangingProtocolModule from '../getHangingProtocolModule';
import { COMPARISON_LAYOUTS, TMTV_COMPARE_PROTOCOL_ID } from './comparisonLayouts';
import { COMPARISON_VIEWPORT_IDS_BY_SIDE } from './comparisonViewportIds';

describe('comparison sync groups', () => {
  it.each(COMPARISON_LAYOUTS)('keeps both studies matched in $title', layout => {
    const protocol = getHangingProtocolModule().find(({ name }) => name === TMTV_COMPARE_PROTOCOL_ID)
      .protocol;
    const stage = protocol.stages.find(({ id }) => id === layout.id);
    expect(stage.viewportStructure.properties).toEqual({ rows: layout.rows, columns: layout.columns });
    expect(stage.stageActivation.enabled.minViewportsMatched).toBe(8);
    const ids = stage.viewports.map(({ viewportOptions }) => viewportOptions.viewportId);
    expect(ids.sort()).toEqual(Object.values(COMPARISON_VIEWPORT_IDS_BY_SIDE).flat().sort());
    for (const { viewportOptions, displaySets } of stage.viewports) {
      const { viewportId, toolGroupId, orientation } = viewportOptions;
      const side = COMPARISON_VIEWPORT_IDS_BY_SIDE.baseline.some(id => id === viewportId)
        ? 'baseline'
        : 'followup';
      expect(displaySets.every(({ id }) => id.startsWith(side))).toBe(true);
      expect(orientation).toBe(toolGroupId === 'mipToolGroup' ? 'sagittal' : layout.orientation);
    }
  });

  it('uses a same-study camera group that does not own zoom', () => {
    expect(buildCompareSyncGroups('Baseline', 'CT')).toContainEqual({
      type: TMTV_SAME_STUDY_CAMERA_TYPE,
      id: 'axialSyncBaseline',
      source: true,
      target: true,
    });
  });

  it.each([
    ['Baseline', 'Baseline'],
    ['Follow-up', 'Followup'],
  ])('links %s PET to its same-examination fusion viewport', (side, sideKey) => {
    const ptGroups = buildCompareSyncGroups(side, 'PT');
    const fusionGroups = buildCompareSyncGroups(side, 'Fusion');

    expect(ptGroups).toContainEqual({
      type: 'voi',
      id: `ptFusionWLSync${sideKey}`,
      source: true,
      target: false,
      options: { syncColormap: false, syncInvertState: false },
    });
    expect(fusionGroups).toContainEqual({
      type: 'voi',
      id: `ptFusionWLSync${sideKey}`,
      source: false,
      target: true,
      options: { syncColormap: false, syncInvertState: false },
    });
  });

  it('does not make MIP a source for fusion VOI', () => {
    const groups = buildCompareSyncGroups('Baseline', 'MIP');

    expect(groups.some(group => group.id === 'ptFusionWLSyncBaseline')).toBe(false);
  });
});
