import { bookingSlotLabel, createAppointmentBookingModel, type BookingState } from "../../platform/appointment-booking";
import { applicationApi } from "../../platform/runtime";
import { shanghaiFields, shanghaiLabel } from "../../platform/datetime";

Page({
  data: { busy: false, error: "", petId: "", petName: "", archived: true, aiSessionId: "", aiTitle: "", ready: false,
    submitting: false, unconfirmed: false, result: null, notice: "", submittedFor: "", pets: [], petPage: 0, morePets: true,
    doctors: [], doctorPage: 0, moreDoctors: true, doctorsBusy: false, specialty: "", doctor: null, doctorId: "", slots: [], slotsBusy: false,
    slotId: "", date: shanghaiFields().date, chiefComplaint: "", aiSessions: [], aiPage: 0, moreAi: true, aiBusy: false, aiError: "",
    petIndex: 0, aiIndex: 0, aiOptions: [{ id: "", title: "普通就诊（不关联 AI）" }], slotCards: [], receiptTime: "", receiptDeadline: "",
  } as BookingState & { petIndex: number; aiIndex: number; aiOptions: Array<{ id: string; title: string }>;
    slotCards: Array<{ id: string; label: string; count: number; disabled: boolean }>; receiptTime: string; receiptDeadline: string },
  model: null as ReturnType<typeof createAppointmentBookingModel> | null,
  onLoad(query: Record<string, string | undefined>) {
    if (query.petId && !/^[1-9][0-9]*$/.test(query.petId) || query.aiSessionId && (!query.petId || !/^[1-9][0-9]*$/.test(query.aiSessionId))) {
      this.setData({ error: "预约宠物或问诊来源编号无效" }); return;
    }
    this.model = createAppointmentBookingModel(applicationApi(), query.petId, query.aiSessionId, state => {
      const aiOptions = [{ id: "", title: "普通就诊（不关联 AI）" }, ...state.aiSessions.map(ai => ({ id: ai.sessionId, title: ai.title || (ai.sessionId === state.aiSessionId ? state.aiTitle : "问诊会话") }))];
      if (state.aiSessionId && !aiOptions.some(ai => ai.id === state.aiSessionId)) aiOptions.push({ id: state.aiSessionId, title: state.aiTitle || "当前问诊来源" });
      this.setData({ ...state, aiOptions, aiIndex: Math.max(0, aiOptions.findIndex(ai => ai.id === state.aiSessionId)),
        petIndex: Math.max(0, state.pets.findIndex(pet => pet.id === state.petId)),
        slotCards: state.slots.map(slot => ({ id: slot.id, label: bookingSlotLabel(slot), count: slot.availableCount, disabled: slot.availableCount <= 0 || slot.status !== "OPEN" })),
        receiptTime: state.result ? `${shanghaiLabel(state.result.scheduledStartAt)} — ${shanghaiLabel(state.result.scheduledEndAt)}` : "",
        receiptDeadline: state.result ? shanghaiLabel(state.result.confirmDeadlineAt) : "",
      });
    });
  },
  onShow() { void this.model?.load(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  reload() { void this.model?.load(); },
  account() { wx.navigateTo({ url: "/pages/account/account" }); },
  back() { wx.navigateBack(); },
  pets() { wx.navigateTo({ url: "/pages/pets/list" }); },
  selectPet(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const pet = this.data.pets[Number(event.detail.value)]; if (pet) void this.model?.selectPet(pet.id);
  },
  selectAi(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const ai = this.data.aiOptions[Number(event.detail.value)]; if (ai) void this.model?.selectAi(ai.id);
  },
  morePets() { void this.model?.morePets(); },
  moreAi() { void this.model?.moreAi(); },
  searchDoctors(event: WechatMiniprogram.CustomEvent<{ value: { specialty?: string } }>) { void this.model?.searchDoctors(event.detail.value.specialty ?? ""); },
  moreDoctors() { void this.model?.moreDoctors(); },
  selectDoctor(event: WechatMiniprogram.CustomEvent) { const id: unknown = event.currentTarget.dataset.id; if (typeof id === "string") void this.model?.selectDoctor(id); },
  selectSlot(event: WechatMiniprogram.CustomEvent) { const id: unknown = event.currentTarget.dataset.id; if (typeof id === "string") this.model?.selectSlot(id); },
  dateChanged(event: WechatMiniprogram.CustomEvent<{ value: string }>) { void this.model?.setDate(event.detail.value); },
  complaint(event: WechatMiniprogram.CustomEvent<{ value: string }>) { this.model?.editComplaint(event.detail.value); },
  refreshSlots() { void this.model?.refreshSlots(); },
  submit() { void this.model?.submit(); },
  confirmSubmission() { void this.model?.confirmSubmission(); },
  appointments() { wx.navigateTo({ url: "/pages/appointments/list" }); },
  receipt() { if (this.data.result) wx.navigateTo({ url: `/pages/appointments/detail?appointmentId=${this.data.result.id}` }); },
});
