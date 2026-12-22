import { utils } from '@ohif/core';

let activeOperation: AbortController | undefined;

/** 2026-12-14 功能说明：一次只发送一张打印图像，避免连点重复提交。 */
export async function runTMTVPrintOperation(action: (signal: AbortSignal) => Promise<void>) {
  if (activeOperation) return;

  const controller = new AbortController();
  activeOperation = controller;
  try {
    await action(controller.signal);
  } finally {
    if (activeOperation === controller) activeOperation = undefined;
  }
}

/** 2026-12-14 功能说明：退出模式时取消截图后续处理和正在进行的上传。 */
export function cancelTMTVPrintOperation() {
  activeOperation?.abort();
  activeOperation = undefined;
}

/** 2026-12-21 功能说明：识别回环地址和私有 IPv4，匹配浏览器访问范围。 */
function getReportAddressSpace(host: string): 'loopback' | 'local' {
  if (host === '127.0.0.1') return 'loopback';
  const octets = typeof host === 'string' ? host.split('.').map(Number) : [];
  const [first, second] = octets;
  if (
    octets.length === 4 &&
    octets.join('.') === host &&
    octets.every(octet => Number.isInteger(octet) && octet >= 0 && octet <= 255) &&
    (first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168))
  ) {
    return 'local';
  }
  throw new Error('发送报告地址无效，请填写 127.0.0.1 或接收电脑的局域网 IPv4 地址。');
}

/** 2026-12-21 功能说明：通过配置的 HTTP 地址发送 JPG，并在局域网页面生成打印编号。 */
export async function sendTMTVPrintImage(
  image: Blob,
  { patientId, accessionNumber }: { patientId: string; accessionNumber: string },
  signal: AbortSignal,
  { host = '127.0.0.1', port = 8029 }: { host?: string; port?: number } = {}
) {
  if (!image.size || image.type !== 'image/jpeg') {
    throw new Error('未生成有效的 JPG 截图。');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('发送报告端口配置无效，请设置 1 到 65535 的整数。');
  }
  const targetAddressSpace = getReportAddressSpace(host);

  signal.throwIfAborted();
  const request = new AbortController();
  const cancel = () => request.abort();
  signal.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(cancel, 15_000);
  try {
    const options: RequestInit & { targetAddressSpace: 'loopback' | 'local' } = {
      method: 'PUT',
      headers: {
        'Content-Type': 'image/jpeg',
        'X-Patient-ID': encodeURIComponent(patientId),
        ...(accessionNumber ? { 'X-Accession-Number': encodeURIComponent(accessionNumber) } : {}),
      },
      targetAddressSpace,
      credentials: 'omit',
      redirect: 'error',
      body: image,
      signal: request.signal,
    };
    const response = await fetch(
      `http://${host}:${port}/api/pet/prints/${utils.uuidv4()}`,
      options
    );
    if (response.status === 400) {
      throw new Error('工作站拒绝了发送请求，请检查登记号、检查号和 JPG 图像。');
    }
    if (response.status !== 200 && response.status !== 201) {
      throw new Error(`工作站保存失败（HTTP ${response.status}）。`);
    }
  } catch (error) {
    if (signal.aborted) throw error;
    if (request.signal.aborted) throw new Error('工作站响应超时，请先确认图像是否已保存。');
    if (error instanceof TypeError) {
      throw new Error(`无法连接报告工作站 ${host}:${port}，请检查接收程序和浏览器权限。`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
}
