import { createPetEditorModel, type PetEditorState } from "../../platform/pets";
import type { PetMedicationSummary } from "../../generated/api-types";
import { applicationApi } from "../../platform/runtime";

const species = ["CAT", "DOG", "OTHER"] as const;
const sexes = ["UNKNOWN", "MALE", "FEMALE"] as const;
const neutered = ["UNKNOWN", "YES", "NO"] as const;
Page({
  data: { busy: false, error: "", message: "", stale: false, pet: null,
    form: { name: "", speciesCode: "CAT", breed: "", sex: "UNKNOWN", birthDate: "", neutered: "UNKNOWN", ownerHealthNotes: "", avatarFileId: "" },
    avatarPending: false, uploadProgress: null, speciesLabels: ["猫", "犬", "其他物种"], sexLabels: ["未知", "雄性", "雌性"], neuteredLabels: ["未知", "已绝育", "未绝育"],
    speciesIndex: 0, sexIndex: 0, neuteredIndex: 0,
    allergies: [], chronicConditions: [], medications: [],
  } as PetEditorState & { speciesLabels: string[]; sexLabels: string[]; neuteredLabels: string[]; speciesIndex: number; sexIndex: number; neuteredIndex: number;
    allergies: Array<{ key: string; text: string }>; chronicConditions: Array<{ key: string; text: string }>; medications: Array<PetMedicationSummary & { key: string }> },
  model: null as ReturnType<typeof createPetEditorModel> | null,
  onLoad(query: Record<string, string | undefined>) {
    if (query.create !== "1" && (!query.petId || !/^[1-9][0-9]*$/.test(query.petId))) {
      this.setData({ error: "宠物编号无效", stale: true }); return;
    }
    this.model = createPetEditorModel(applicationApi(), query.create === "1" ? undefined : query.petId, state => this.setData({ ...state,
      speciesIndex: species.indexOf(state.form.speciesCode), sexIndex: sexes.indexOf(state.form.sex), neuteredIndex: neutered.indexOf(state.form.neutered),
      allergies: state.pet?.clinicalSummary.submittedHistory?.allergies.map((text, index) => ({ key: String(index), text })) ?? [],
      chronicConditions: state.pet?.clinicalSummary.submittedHistory?.chronicConditions.map((text, index) => ({ key: String(index), text })) ?? [],
      medications: state.pet?.clinicalSummary.submittedHistory?.medications.map((item, index) => ({ ...item, key: String(index) })) ?? [],
    }),
      url => wx.previewImage({ current: url, urls: [url], fail: () => { if (this.model) this.setData({ error: "图片预览失败，请重新获取" }); } }));
    void this.model.load();
  },
  onUnload() { this.model?.dispose(); this.model = null; },
  reload() { void this.model?.load(); },
  input(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const field: unknown = event.currentTarget.dataset.field;
    if (field === "name" || field === "breed" || field === "ownerHealthNotes" || field === "birthDate") this.model?.edit({ [field]: event.detail.value });
  },
  select(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const index = Number(event.detail.value);
    if (!Number.isInteger(index) || index < 0 || index > 2) return;
    const field: unknown = event.currentTarget.dataset.field;
    if (field === "speciesCode") this.model?.edit({ speciesCode: species[index] });
    else if (field === "sex") this.model?.edit({ sex: sexes[index] });
    else if (field === "neutered") this.model?.edit({ neutered: neutered[index] });
  },
  clearBirthday() { this.model?.edit({ birthDate: "" }); },
  choosePhoto() {
    if (this.data.busy || this.data.stale) return;
    wx.chooseMedia({ count: 1, mediaType: ["image"], sourceType: ["album", "camera"],
      success: result => { const path = result.tempFiles[0]?.tempFilePath; if (path) void this.model?.uploadPhoto(path); },
      fail: error => { if (this.model && !error.errMsg.includes("cancel")) this.setData({ error: "无法选择图片，请重试" }); },
    });
  },
  resetPhoto() { this.model?.resetPhoto(); },
  removePhoto() { this.model?.removePhoto(); },
  previewPhoto() { void this.model?.previewPhoto(); },
  save() { void this.model?.save(); },
  archive() {
    if (this.data.busy || !this.data.pet || this.data.stale) return;
    wx.showModal({ title: "归档宠物", content: "归档后资料只读，历史病历和健康记录仍保留。有待办预约或生成中问诊时不能归档。",
      success: result => { if (result.confirm) void this.model?.archive(""); } });
  },
  login() { wx.navigateTo({ url: "/pages/account/account" }); },
  openLogs() { if (this.data.pet) wx.navigateTo({ url: "/pages/health-logs/list?petId=" + this.data.pet.id }); },
  openArchive() { if (this.data.pet) wx.navigateTo({ url: "/pages/health-archive/index?petId=" + this.data.pet.id }); },
});
