import type { FileDownloadTicketInput } from "../generated/api-types";
import type { MiniClient } from "./account";
import { MiniApiError } from "./client";

export async function freshFilePreview(api: MiniClient, fileId: string,
  context: FileDownloadTicketInput = {}) {
  const request = async () => api.write("POST", "/files/{fileId}/download-ticket", context,
    { pathParams: { fileId }, operation: await api.createWriteOperation() });
  let result = await request();
  if (Date.parse(result.expiresAt) <= Date.now()) result = await request();
  if (!Number.isFinite(Date.parse(result.expiresAt)) || Date.parse(result.expiresAt) <= Date.now()
    || !/^https?:\/\/[^\s\\]+$/.test(result.url)) {
    throw new MiniApiError(0, "INVALID_FILE_TICKET", "图片预览地址已失效，请重新获取");
  }
  return result.url;
}
