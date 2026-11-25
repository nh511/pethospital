import { createOwnerMedicalModel, type OwnerMedicalState } from "../../platform/health-archive";
import type { FileView } from "../../generated/api-types";
import { applicationApi } from "../../platform/runtime";
import { shanghaiLabel } from "../../platform/datetime";
const fieldLabels: Record<string, string> = { chiefComplaint: "临床主诉", examination: "检查结果", diagnosis: "诊断", treatment: "治疗方案",
  medications: "用药", allergies: "过敏史", chronicConditions: "慢性病史", followupAdvice: "随访建议", followupAt: "随访时间", attachmentIds: "附件" };
Page({
  data: { busy: false, error: "", record: null, content: null, versions: [], page: 0, more: true, selectedVersionId: "", snapshotLabel: "",
    fields: [], medicines: [], attachments: [], history: [] } as OwnerMedicalState & {
      fields: Array<{ key: string; label: string; value: string }>;
      medicines: Array<{ key: string; text: string }>; attachments: Array<{ id: string; label: string }>;
      history: Array<{ id: string; revisionNo: number; doctorName: string; reason: string; time: string; changes: string }> },
  model: null as ReturnType<typeof createOwnerMedicalModel> | null,
  onLoad(query: Record<string, string | undefined>) {
    if (!query.petId || !/^[1-9][0-9]*$/.test(query.petId) || !query.recordId || !/^[1-9][0-9]*$/.test(query.recordId)) {
      this.setData({ error: "宠物或病历编号无效" }); return;
    }
    this.model = createOwnerMedicalModel(applicationApi(), query.petId, query.recordId, state => {
      const medical = state.content?.medicalRecord;
      const fields: Array<{ key: string; label: string; value: string }> = medical ? (["chiefComplaint", "examination", "diagnosis", "treatment", "followupAdvice"] as const)
        .map(key => ({ key, label: fieldLabels[key], value: medical[key] ?? "未记录" })) : [];
      if (medical) fields.push({ key: "allergies", label: "过敏史", value: medical.allergies.join("、") || "未记录，不代表无过敏" },
        { key: "chronicConditions", label: "慢性病史", value: medical.chronicConditions.join("、") || "未记录" },
        { key: "followupAt", label: "随访时间", value: medical.followupAt ? shanghaiLabel(medical.followupAt) : "未安排" });
      this.setData({ ...state, fields,
        medicines: medical?.medications.map((item, index) => ({ key: String(index), text: `${item.name} · ${item.dosage} · ${item.frequency} · ${item.duration}` })) ?? [],
        attachments: state.content?.attachmentIds.map((id, index) => ({ id, label: `检查附件 ${index + 1}` })) ?? [],
        history: state.versions.map(item => ({ ...item, changes: item.changedFields.map(field => fieldLabels[field] ?? field).join("、") })),
      });
    }, (file, url, stillCurrent) => this.openFile(file, url, stillCurrent));
  },
  onShow() { void this.model?.load(); },
  onHide() { this.model?.pause(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  reload() { void this.model?.load(); },
  more() { void this.model?.more(); },
  selectVersion(event: WechatMiniprogram.CustomEvent) { const id: unknown = event.currentTarget.dataset.id; if (typeof id === "string") this.model?.selectVersion(id); },
  preview(event: WechatMiniprogram.CustomEvent) { const id: unknown = event.currentTarget.dataset.id; if (typeof id === "string") void this.model?.preview(id); },
  openFile(file: FileView, url: string, stillCurrent: () => boolean) {
    const report = () => { if (stillCurrent()) this.setData({ error: "附件预览失败或签名已过期，请点击附件重新取票" }); };
    if (!stillCurrent()) return;
    if (file.mimeType.startsWith("image/")) { wx.previewImage({ current: url, urls: [url], fail: report }); return; }
    if (file.mimeType !== "application/pdf") { this.setData({ error: "暂只支持图片和PDF" }); return; }
    wx.downloadFile({ url, success: result => {
      if (!stillCurrent()) return;
      if (result.statusCode !== 200) { report(); return; }
      wx.openDocument({ filePath: result.tempFilePath, fileType: "pdf", showMenu: false, fail: report });
    }, fail: report });
  },
  account() { wx.navigateTo({ url: "/pages/account/account" }); },
});
