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

/** 2026-12-14 功能说明：向配置的本机端口发送 JPG 和检查标识。 */
export async function sendTMTVPrintImage(
  image: Blob,
  { patientId, accessionNumber }: { patientId: string; accessionNumber: string },
  signal: AbortSignal,
  port = 8029
) {
  if (!image.size || image.type !== 'image/jpeg') {
    throw new Error('未生成有效的 JPG 截图。');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('发送报告端口配置无效，请设置 1 到 65535 的整数。');
  }

  signal.throwIfAborted();
  const request = new AbortController();
  const cancel = () => request.abort();
  signal.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(cancel, 15_000);
  try {
    const options: RequestInit & { targetAddressSpace: 'loopback' } = {
      method: 'PUT',
      headers: {
        'Content-Type': 'image/jpeg',
        'X-Patient-ID': encodeURIComponent(patientId),
        ...(accessionNumber ? { 'X-Accession-Number': encodeURIComponent(accessionNumber) } : {}),
      },
      targetAddressSpace: 'loopback',
      credentials: 'omit',
      redirect: 'error',
      body: image,
      signal: request.signal,
    };
    const response = await fetch(
      `http://127.0.0.1:${port}/api/pet/prints/${crypto.randomUUID()}`,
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
      throw new Error('无法连接本机报告工作站，请检查接收程序和浏览器权限。');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
}
