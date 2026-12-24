import isDicomUid from './isDicomUid';

const COMPARE_PARAM = 'tmtvCompare';
const TMTV_COMPARE_PROTOCOL_ID = '@ohif/extension-tmtv.hangingProtocolModule.ptCTCompare';

type CompareStudy = {
  studyInstanceUid: string;
  ctSeriesUid?: string;
  ptSeriesUid?: string;
};

/** 2026-12-23 功能说明：校验短链接中的两个检查及其各自的 CT、PET 序列。 */
function parseComparison(value: string) {
  const studies = value.split('-').map(study => study.split('_'));
  const uids = studies.flat();
  if (
    studies.length !== 2 ||
    studies.some(study => study.length !== 3) ||
    uids.some(uid => uid !== uid.trim() || uid.length > 64 || !isDicomUid(uid)) ||
    new Set(uids).size !== 6
  ) {
    return null;
  }
  return studies;
}

/** 2026-12-23 功能说明：按基线、随访顺序生成短链接，每个 UID 只写一次。 */
export function createTmtvCompareQuery(
  baseline: CompareStudy,
  followup: CompareStudy
): URLSearchParams | null {
  const value = [baseline, followup]
    .map(({ studyInstanceUid, ctSeriesUid, ptSeriesUid }) =>
      [studyInstanceUid, ctSeriesUid, ptSeriesUid].join('_')
    )
    .join('-');
  return parseComparison(value) ? new URLSearchParams({ [COMPARE_PARAM]: value }) : null;
}

/** 2026-12-23 功能说明：短链接在内存中展开成原有参数；旧链接原样传递，无效短链接返回 null。 */
export function expandTmtvCompareQuery(
  query: URLSearchParams,
  search = query
): URLSearchParams | null {
  const values = search.getAll(COMPARE_PARAM);
  if (values.length === 0) return query;
  const studies = values.length === 1 ? parseComparison(values[0]) : null;
  if (!studies) return null;

  const [[baseline, ...baselineSeries], [followup, ...followupSeries]] = studies;
  const fields = {
    StudyInstanceUIDs: [baseline, followup].join(','),
    initialSeriesInstanceUID: [...baselineSeries, ...followupSeries].join(','),
    tmtvbaselinestudyinstanceuid: baseline,
    tmtvbaselineseriesinstanceuids: baselineSeries.join(','),
    tmtvfollowupstudyinstanceuid: followup,
    tmtvfollowupseriesinstanceuids: followupSeries.join(','),
    hangingProtocolId: TMTV_COMPARE_PROTOCOL_ID,
  };
  const replacedKeys = new Set(Object.keys(fields).map(key => key.toLowerCase()));
  const expanded = new URLSearchParams(query);
  expanded.delete(COMPARE_PARAM);
  for (const key of query.keys()) {
    if (replacedKeys.has(key.toLowerCase())) expanded.delete(key);
  }
  for (const [key, value] of Object.entries(fields)) expanded.set(key, value);
  return expanded;
}
