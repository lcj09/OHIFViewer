import { createTmtvCompareQuery, expandTmtvCompareQuery } from './tmtvCompareQuery';

const baseline = { studyInstanceUid: '2.1', ctSeriesUid: '2.2', ptSeriesUid: '2.3' };
const followup = { studyInstanceUid: '1.1', ctSeriesUid: '1.2', ptSeriesUid: '1.3' };

test('encodes each UID once and expands to the original study and series pairing', () => {
  const compact = createTmtvCompareQuery(baseline, followup);
  expect(compact.toString()).toBe('tmtvCompare=2.1_2.2_2.3-1.1_1.2_1.3');
  compact.set('stageId', 'tmtv-comparison-coronal');
  compact.set('configUrl', '/config.js');

  expect(Object.fromEntries(expandTmtvCompareQuery(compact))).toEqual({
    StudyInstanceUIDs: '2.1,1.1',
    initialSeriesInstanceUID: '2.2,2.3,1.2,1.3',
    tmtvbaselinestudyinstanceuid: '2.1',
    tmtvfollowupstudyinstanceuid: '1.1',
    tmtvbaselineseriesinstanceuids: '2.2,2.3',
    tmtvfollowupseriesinstanceuids: '1.2,1.3',
    hangingProtocolId: '@ohif/extension-tmtv.hangingProtocolModule.ptCTCompare',
    stageId: 'tmtv-comparison-coronal',
    configUrl: '/config.js',
  });
  expect(compact.has('StudyInstanceUIDs')).toBe(false);
});

test('leaves an old comparison link untouched', () => {
  const legacy = new URLSearchParams('StudyInstanceUIDs=2.1,1.1&stageId=tmtv-comparison-2x4');
  expect(expandTmtvCompareQuery(legacy)).toBe(legacy);
});

test('uses the search pair as a unit when other query or hash fields conflict', () => {
  const search = createTmtvCompareQuery(baseline, followup);
  const merged = new URLSearchParams(
    'tmtvCompare=3.1_3.2_3.3-4.1_4.2_4.3&studyinstanceuids=9.1,9.2&hangingprotocolid=only3D'
  );
  const expanded = expandTmtvCompareQuery(merged, search);
  expect(expanded.get('StudyInstanceUIDs')).toBe('2.1,1.1');
  expect(expanded.get('tmtvfollowupseriesinstanceuids')).toBe('1.2,1.3');
  expect(expanded.has('studyinstanceuids')).toBe(false);
  expect(expanded.has('hangingprotocolid')).toBe(false);
  expect(expanded.has('tmtvCompare')).toBe(false);
});

test.each([
  '',
  '2.1_2.2_2.3',
  '2.1_2.2_2.3-2.1_1.2_1.3',
  '2.1_2.2_2.3-1.1_2.2_1.3',
  '2.1_2.2_2.3-1.1_bad_1.3',
])('rejects a malformed or ambiguous short link (%s)', value => {
  const query = new URLSearchParams({ tmtvCompare: value, StudyInstanceUIDs: '9.1' });
  expect(expandTmtvCompareQuery(query)).toBeNull();
});

test('rejects repeated compare parameters', () => {
  const query = createTmtvCompareQuery(baseline, followup);
  query.append('tmtvCompare', query.get('tmtvCompare'));
  expect(expandTmtvCompareQuery(query)).toBeNull();
});
