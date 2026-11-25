import { createHealthLogEditorModel, emptyLogForm, type HealthLogEditorState } from "../../platform/health-logs";
import { applicationApi } from "../../platform/runtime";
import type { FileView } from "../../generated/api-types";

Page({
  data: { busy: false, error: "", message: "", stale: true, archived: true, petName: "", log: null,
    form: emptyLogForm(), attachments: [], filePending: false, uploadProgress: null } as HealthLogEditorState,
  model: null as ReturnType<typeof createHealthLogEditorModel> | null,
  onLoad(query: Record<string, string | undefined>) {
    if (!query.petId || !/^[1-9][0-9]*$/.test(query.petId)
      || query.create !== "1" && (!query.logId || !/^[1-9][0-9]*$/.test(query.logId))) {
      this.setData({ error: "宠物或日志编号无效" }); return;
    }
    this.model = createHealthLogEditorModel(applicationApi(), query.petId, query.create === "1" ? undefined : query.logId,
      state => this.setData({ ...state }), (file, url) => this.openFile(file, url));
    void this.model.load();
  },
  onUnload() { this.model?.dispose(); this.model = null; },
  reload() { void this.model?.load(); },
  input(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const field: unknown = event.currentTarget.dataset.field;
    if (field === "date" || field === "time" || field === "weight" || field === "dietNote" || field === "stoolNote" || field === "activityNote" || field === "symptomNote") this.model?.edit({ [field]: event.detail.value });
  },
  chooseImage() {
    if (this.data.busy || this.data.stale || this.data.archived) return;
    wx.chooseMedia({ count: 1, mediaType: ["image"], sourceType: ["album", "camera"],
      success: result => { const path = result.tempFiles[0]?.tempFilePath; if (path) void this.model?.upload(path); },
      fail: error => { if (this.model && !error.errMsg.includes("cancel")) this.setData({ error: "无法选择图片，请重试" }); },
    });
  },
  chooseFile() {
    if (this.data.busy || this.data.stale || this.data.archived) return;
    wx.chooseMessageFile({ count: 1, type: "file", extension: ["pdf", "png", "jpg", "jpeg"],
      success: result => { const path = result.tempFiles[0]?.path; if (path) void this.model?.upload(path); },
      fail: error => { if (this.model && !error.errMsg.includes("cancel")) this.setData({ error: "无法选择文件，请重试" }); },
    });
  },
  discardPending() { this.model?.discardPendingFile(); },
  remove(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id; if (typeof id === "string") this.model?.removeAttachment(id);
  },
  preview(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id; if (typeof id === "string") void this.model?.preview(id);
  },
  openFile(file: FileView, url: string) {
    const report = () => { if (this.model) this.setData({ error: "附件预览失败，请重新获取" }); };
    if (file.mimeType.startsWith("image/")) { wx.previewImage({ current: url, urls: [url], fail: report }); return; }
    if (file.mimeType !== "application/pdf") { this.setData({ error: "暂只支持图片和 PDF 预览" }); return; }
    wx.downloadFile({ url, success: result => {
      if (!this.model) return;
      if (result.statusCode !== 200) { report(); return; }
      wx.openDocument({ filePath: result.tempFilePath, fileType: "pdf", showMenu: false, fail: report });
    }, fail: report });
  },
  save() { void this.model?.save(); },
});
