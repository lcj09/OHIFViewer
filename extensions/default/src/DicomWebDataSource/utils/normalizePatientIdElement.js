/** 2026-12-01 功能说明：兼容被误写成姓名类型的患者编号，按文本读取原编号。 */
export default function normalizePatientIdElement(element) {
  if (element?.vr !== 'PN') {
    return element;
  }

  const value = element.Value?.[0];
  const patientId = typeof value === 'string' ? value : value?.Alphabetic;
  return {
    ...element,
    vr: 'LO',
    Value: typeof patientId === 'string' ? [patientId] : undefined,
  };
}
