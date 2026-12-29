const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MARGIN = 10 * 60 * 1000;
const AIR_LEAD = 8 * HOUR;
const ARRIVAL_GAP = 2 * DAY;

const pad = n => String(n).padStart(2, "0");
const dayText = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());

function earliestDeparture(transport, now) {
    const lead = transport === "air" ? AIR_LEAD : 0;
    return new Date(now.getTime() + lead + MARGIN);
}

function latestArrival(now) {
    const limit = new Date(now.getTime());
    limit.setMonth(limit.getMonth() + 6);
    return new Date(limit.getTime() - MARGIN);
}

function shippingWindow(transport, now) {
    now = now || new Date();
    const first = earliestDeparture(transport, now);
    const last = new Date(latestArrival(now).getTime() - ARRIVAL_GAP - DAY);
    return { min: dayText(first), max: dayText(last) };
}

function shippingProblem(text, transport, now) {
    if (!text) return "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(text))) return "تاريخ الشحن مكتوب غلط";
    const window = shippingWindow(transport, now);
    if (text < window.min) return "تاريخ الشحن (" + text + ") قبل أقل تاريخ مسموح " + window.min + (transport === "air" ? " (الجوي لازم بعد 8 ساعات من دلوقتي)" : "");
    if (text > window.max) return "تاريخ الشحن (" + text + ") بعد أقصى تاريخ مسموح " + window.max + " (الوصول لازم في خلال 6 شهور)";
    return "";
}

function shippingTimes(text, transport, now) {
    now = now || new Date();
    const first = earliestDeparture(transport, now);
    const [year, month, day] = String(text).split("-").map(Number);
    let departure = new Date(year, month - 1, day, 12, 0, 0);
    if (departure < first) departure = first;
    return { departure, arrival: new Date(departure.getTime() + ARRIVAL_GAP) };
}

module.exports = { shippingWindow, shippingProblem, shippingTimes };
