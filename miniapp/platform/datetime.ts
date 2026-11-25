const offset = 8 * 3600_000;
export function shanghaiFields(instant = new Date().toISOString()) {
  const value = new Date(Date.parse(instant) + offset);
  if (!Number.isFinite(value.getTime())) throw new Error("无效的观察时间");
  const iso = value.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}
export function shanghaiInstant(date: string, time: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw new Error("请选择完整日期与时间");
  const result = new Date(`${date}T${time}:00+08:00`);
  if (!Number.isFinite(result.getTime())) throw new Error("观察时间无效");
  const actual = shanghaiFields(result.toISOString());
  if (actual.date !== date || actual.time !== time) throw new Error("观察时间无效");
  return result.toISOString();
}
export function shanghaiLabel(instant: string) {
  const value = shanghaiFields(instant);
  return `${value.date} ${value.time}`;
}
