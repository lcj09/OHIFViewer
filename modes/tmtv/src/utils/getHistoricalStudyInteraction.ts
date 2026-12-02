import i18n from 'i18next';

/** 2026-12-02 功能说明：结合检查模态和描述识别历史 PET/CT，兼容模态仅返回 CT 的情况。 */
export default function getHistoricalStudyInteraction({
  studyInstanceUid,
  modalities,
  description,
}: {
  studyInstanceUid: string;
  modalities: string;
  description?: string;
}) {
  if (!studyInstanceUid) {
    return;
  }

  const modalitySet = new Set(
    (typeof modalities === 'string' ? modalities.toUpperCase() : '')
      .split(/[\\,\s]+/)
      .filter(Boolean)
  );
  const descriptionTokens =
    typeof description === 'string' ? description.toUpperCase().split(/[^A-Z0-9]+/) : [];
  const hasPetCtDescription = descriptionTokens.some(token =>
    ['PETCT', 'PTCT', 'CTPET', 'CTPT'].includes(token)
  );
  const hasCT = modalitySet.has('CT') || descriptionTokens.includes('CT');
  const hasPET = ['PT', 'PET'].some(
    modality => modalitySet.has(modality) || descriptionTokens.includes(modality)
  );

  if (hasPetCtDescription || (hasCT && hasPET)) {
    return {
      label: i18n.t('StudyBrowser:Open historical PET/CT from the study list or use Compare'),
    };
  }

  if (hasPET || modalitySet.size !== 1 || (!modalitySet.has('CT') && !modalitySet.has('MR'))) {
    return;
  }

  const url = new URL(window.location.href);
  const viewerPath = url.pathname.replace(/\/tmtv(?=(?:\/[^/]+)?\/?$)/, '/viewer');
  if (viewerPath === url.pathname) {
    return;
  }

  const configUrl = url.searchParams.get('configUrl');
  url.pathname = viewerPath;
  url.search = '';
  url.hash = '';
  url.searchParams.set('StudyInstanceUIDs', studyInstanceUid);
  if (configUrl) {
    url.searchParams.set('configUrl', configUrl);
  }

  return {
    label: i18n.t('StudyBrowser:Open in new tab'),
    href: url.href,
  };
}
