Page({
  data: { title: "宠物健康中心", status: "记录宠物健康，安排就诊，与医生沟通" },
  openAccount() { wx.navigateTo({ url: "/pages/account/account" }); },
  openPets() { wx.navigateTo({ url: "/pages/pets/list" }); },
  openAi() { wx.navigateTo({ url: "/pages/ai/list" }); },
  openBooking() { wx.navigateTo({ url: "/pages/appointments/create" }); },
  openAppointments() { wx.navigateTo({ url: "/pages/appointments/list" }); },
  openContent() { wx.navigateTo({ url: "/pages/health-content/index" }); },
  openNotices() { wx.navigateTo({ url: "/pages/notices/list" }); },
});
