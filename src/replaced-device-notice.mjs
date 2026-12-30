// Director, 30 Dec 2026: a login stays signed in on one computer and one mobile. The device that was signed out
// reads why on the sign-in page. value is "computer~<ISO time>" or "mobile~<ISO time>"; anything else gives "".
export function replacedDeviceNotice(value, {timeZone = "Asia/Kolkata"} = {}) {
  const match = /^(computer|mobile)~(.*)$/.exec(String(value || ""));
  if (!match) return "";
  const at = new Date(match[2]);
  const when = Number.isFinite(at.getTime())
    ? " at " + new Intl.DateTimeFormat("en-IN", {timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true}).format(at)
    : "";
  return `This login was signed in on another ${match[1]}${when}, so it was signed out here. One computer and one mobile can stay signed in at a time.`;
}
